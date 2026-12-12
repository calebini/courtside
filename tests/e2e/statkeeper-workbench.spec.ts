import {randomUUID} from 'node:crypto';
import {expect, test, type Page} from '@playwright/test';
import {Pool} from 'pg';
import {PostgresFinalizeGameStore} from '@/courtside/adapters/postgres/finalize-game-store';
import {PostgresStatkeeperPreflightStore} from '@/courtside/adapters/postgres/statkeeper-preflight-store';
import {createFinalizeGameService} from '@/courtside/services/finalize-game';
import {createStatkeeperProfileActivationService} from '@/courtside/services/activate-statkeeper-profile';
import {projectionBasis} from '../fixtures/statkeeper-projection';

const database = process.env.TEST_DATABASE_URL;
const leagueId = '40000000-0000-4000-8000-000000000010';
const adminId = '40000000-0000-4000-8000-000000000011';
const homeId = '40000000-0000-4000-8000-000000000040';
const awayId = '40000000-0000-4000-8000-000000000041';
let pool: Pool;
let gameId: string;
let caseyId: string;
let caseyName: string;
let dnpName: string;
let videoId: string;

async function mockVideo(page: Page) {
  await page.route('https://www.youtube.com/iframe_api', (route) => route.fulfill({contentType: 'text/javascript', body: `
    window.YT = {Player: class {
      constructor(element, options) {
        this.element = element; element.textContent = 'YouTube player test double';
        element.style.minHeight = '320px'; element.style.background = '#ddd';
        window.__videoSeconds = options.playerVars.start || 0;
        window.__videoError = () => options.events.onError();
        setTimeout(() => options.events.onReady(), 0);
      }
      getCurrentTime() { return window.__videoSeconds; }
      seekTo(seconds) { window.__videoSeconds = seconds; }
      playVideo() {} pauseVideo() {} destroy() { this.element.remove(); }
    }};
    window.onYouTubeIframeAPIReady();
  `}));
}
async function at(page: Page, seconds: number) { await page.evaluate((value) => { (window as unknown as {__videoSeconds: number}).__videoSeconds = value; }, seconds); }
async function saved(page: Page) { await expect(page.locator('.sk-feedback').getByText('Saved.', {exact: true})).toBeVisible(); }
async function signIn(page: Page) {
  await page.goto('/en/sign-in'); await page.getByLabel('Email').fill('admin@courtside.local');
  await page.getByLabel('Password').fill('courtside-local-admin'); await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  await expect(page).toHaveURL(/\/en\/admin/);
}

async function checkMemberEvidence(page: Page, sessionId: string) {
  await page.goto(`/fr/stats?game=${gameId}`);
  const scoringPlayer = page.locator('.member-box-score').getByRole('row').filter({hasText: dnpName});
  await expect(scoringPlayer).toContainText('4 · Partiel');
  await scoringPlayer.getByRole('link', {name:dnpName, exact:true}).click();
  await expect(page.locator('.member-player-summary')).toContainText('4 · Partiel');
  await expect(page.locator('.member-leaderboard')).not.toContainText(dnpName);
  await expect(page.locator('main')).not.toContainText('Vidéo incomplète');
  const plays = page.locator('#plays');
  await scoringPlayer.getByRole('link', {name:/Points 4/}).click();
  await expect(plays.getByRole('heading')).toContainText(dnpName);
  await expect(plays).toContainText('Tir à deux points · Réussi (+2)');
  await expect(plays).toContainText('8:48 au chronomètre (estimation)');
  await expect(plays.getByRole('listitem')).toHaveCount(2);
  await page.setViewportSize({width:390, height:844});
  const bounds = await plays.boundingBox();
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  const tables = page.locator('#box-score .table-wrap, #game-log .table-wrap');
  await expect(tables).toHaveCount(3);
  expect(await tables.evaluateAll(elements => elements.every(e => e.scrollWidth <= e.clientWidth))).toBe(true);
  await page.setViewportSize({width:1280, height:800});
  await expect(plays.getByRole('link', {name:'Ouvrir sur YouTube'}).first()).toHaveAttribute('href',
    `https://www.youtube.com/watch?v=${videoId}&t=42s`);
  await expect(plays.locator('.member-evidence-video')).toBeHidden();
  await plays.getByRole('button', {name:'Voir à 0:42.125'}).click();
  const seconds = () => page.evaluate(() => (window as unknown as {__videoSeconds: number}).__videoSeconds);
  await expect.poll(seconds).toBe(42.125);
  await plays.getByRole('button', {name:'Voir à 1:15.625'}).click();
  await expect.poll(seconds).toBe(75.625);
  await page.evaluate(() => (window as unknown as {__videoError: () => void}).__videoError());
  await expect(plays.getByRole('status')).toContainText('Vidéo indisponible');
  await expect(plays.getByRole('link', {name:'Ouvrir sur YouTube'})).toHaveCount(0);
  await expect(plays).toContainText('1:15.625');
  await expect(plays).toContainText('Points 4');
  await plays.getByRole('button', {name:'Réessayer la vidéo'}).click();
  await expect(plays.locator('[data-status="ready"]')).toBeVisible();
  await expect.poll(seconds).toBe(75.625);
  const stale = new URL(page.url());
  stale.searchParams.set('publication', randomUUID());
  await page.goto(stale.toString());
  await expect(plays).toContainText('Les statistiques du match ont changé');
  await expect(plays.locator('.member-evidence-player')).toHaveCount(0);
  await plays.getByRole('link', {name:'Actualiser les statistiques'}).click();
  await expect(plays).toHaveCount(0);

  const playerSummary = page.locator('.member-player-summary');
  await playerSummary.getByRole('link', {name:/Passes décisives 0/}).first().click();
  await expect(plays).toContainText('Aucune action');
  await expect(plays.locator('.member-evidence-player')).toHaveCount(0);
  await page.goto(`/en/stats?game=${gameId}&player=${caseyId}`);
  await playerSummary.getByRole('link', {name:/Assists 1/}).click();
  await expect(plays.getByRole('heading')).toContainText(`${caseyName} · Assists 1`);
  await expect(plays).toContainText('Assist · Credited (+1)');
  await expect(plays.getByRole('button', {name:'Watch at 0:42.125'})).toBeVisible();
  const evidenceUrl = page.url();
  expect(evidenceUrl).toContain('logValue=');
  await page.goto(`/en/statkeeper?league=${leagueId}&game=${gameId}`);
  await expect(page.getByText('Revision published. These statistics are read-only.')).toBeVisible();
  await page.goto('/en/players');
  await page.getByRole('button', {name:'Sign out'}).click();
  await expect(page).toHaveURL(/\/en\/sign-in/);
  await page.goto(evidenceUrl);
  await expect(page).toHaveURL(/\/en\/sign-in/);
  await page.getByLabel('Email').fill('member@courtside.local');
  await page.getByLabel('Password').fill('courtside-local-member');
  await page.getByRole('button', {name:'Sign in',exact:true}).click();
  await expect(page).toHaveURL(/\/en\/stats/);
  await page.goto(evidenceUrl);
  await expect(plays).toContainText('Assist · Credited (+1)');
  const html = await page.content();
  for (const secret of ['Private operator note','Private clock annotation','Vidéo incomplète',sessionId]) {
    expect(html).not.toContain(secret);
  }
  await page.goto(`/en/statkeeper?league=${leagueId}&game=${gameId}`);
  await expect(page.getByText('League Statkeeper or Administrator access is required.')).toBeVisible();
}

async function checkRepublication(operator: Page, member: Page, originalPublicationId: string) {
  await member.goto(`/en/stats?game=${gameId}`);
  const scorer = member.locator('#box-score').getByRole('row').filter({hasText: dnpName});
  await scorer.getByRole('link', {name: /Points 4/}).click();
  const plays = member.locator('#plays');
  await expect(plays.getByRole('listitem')).toHaveCount(2);
  const oldLink = member.url();
  expect(oldLink).toContain(originalPublicationId);

  await mockVideo(operator);
  await signIn(operator);
  await operator.goto(`/fr/statkeeper?league=${leagueId}&game=${gameId}`);
  const row = operator.getByRole('row').filter({hasText: '1:15.625'});
  await operator.getByLabel('Motif de la correction (facultatif)').fill('Vérifier le dernier panier');
  await operator.getByRole('button', {name: 'Commencer une correction'}).click();
  await expect(operator.getByText(/Correction en cours/)).toBeVisible();
  await row.getByRole('button', {name: 'Annuler', exact: true}).click();
  await operator.getByLabel('Motif de l’annulation').fill('Panier en double');
  await operator.getByRole('button', {name: 'Confirmer l’annulation'}).click();
  await expect(row).toContainText('Annulée');
  operator.once('dialog', dialog => dialog.accept());
  await operator.getByRole('button', {name: 'Abandonner la correction'}).click();
  await expect(operator.getByRole('button', {name: 'Commencer une correction'})).toBeEnabled();
  await expect(row).toContainText('Active');
  await operator.getByRole('link', {name: 'English', exact: true}).click();
  await operator.getByRole('button', {name: 'Begin correction'}).click();
  await expect(operator.getByText(/Correction in progress/)).toBeVisible();
  const verify = operator.getByRole('button', {name: 'Verify revision'});
  await expect(verify).toBeDisabled();
  await row.getByRole('button', {name: 'Void', exact: true}).click();
  const confirm = operator.getByRole('button', {name: 'Confirm void'});
  await expect(confirm).toBeDisabled();
  await operator.getByLabel('Reason for voiding').fill('Duplicate basket');
  await confirm.click();
  await expect(row).toContainText('Void · Revision 3');
  await operator.getByRole('button', {name: 'Save coverage'}).click();
  await verify.click();
  const publish = operator.getByRole('button', {name: 'Publish correction'});
  await expect(publish).toBeDisabled();
  await member.reload();
  await expect(plays.getByRole('listitem')).toHaveCount(2);
  await expect(plays.getByRole('heading')).toContainText('Points 4');

  await operator.getByLabel(/I accept the score difference/).check();
  await operator.getByLabel('Reason for the score difference').fill('Missing video');
  let loseResponse = true;
  await operator.route('**/en/statkeeper?**', async route => {
    if (loseResponse && route.request().postData()?.includes('publish_statkeeper_revision')) {
      loseResponse = false;
      await route.fetch();
      await route.abort('failed');
    } else await route.continue();
  });
  await publish.click();
  await operator.getByRole('button', {name: 'Check publication'}).click();
  await expect(operator.getByRole('button', {name: 'Begin correction'})).toBeEnabled();
  // Reload the actual bookmarked selection. Navigating to the same #plays fragment
  // would only scroll the document, without requesting a new membership snapshot.
  expect(member.url()).toBe(oldLink);
  await member.reload();
  await expect(plays).toContainText('statistics have changed');
  await scorer.getByRole('link', {name: /Points 2/}).click();
  await expect(plays.getByRole('listitem')).toHaveCount(1);
  await expect(plays.getByRole('button', {name: 'Watch at 0:42.125'})).toBeVisible();
  await expect(member.locator('.official-score')).toContainText('80–70');
  expect(await member.content()).not.toContain('Duplicate basket');
  expect((await pool.query(`select previous_publication_id from statkeeper_publications
    where previous_publication_id = $1`, [originalPublicationId])).rows).toEqual([{previous_publication_id: originalPublicationId}]);
}

test.describe('Statkeeper functional workbench', () => {
  test.skip(!database, 'Requires the disposable seeded local database');
  test.beforeAll(async () => {
    pool = new Pool({connectionString: database});
    gameId = randomUUID(); videoId = `e2e_${randomUUID().replaceAll('-', '')}`; caseyId = randomUUID();
    const dnpId = randomUUID();
    caseyName = `Casey ${caseyId.slice(0,8)}`;
    dnpName = `Taylor ${dnpId.slice(0,8)}`;
    await pool.query('insert into players (id, league_id, display_name) values ($1,$3,$4),($2,$3,$5)', [caseyId,dnpId,leagueId,caseyName,dnpName]);
    for (const player of [caseyId,dnpId]) await pool.query(`insert into roster_memberships (id,player_id,season_id,season_team_id,effective_from)
      values ($1,$2,'40000000-0000-4000-8000-000000000020',$3,'2026-06-01')`, [randomUUID(),player,homeId]);
    const active = (await pool.query('select active_statkeeping_profile_version_id from leagues where id = $1', [leagueId])).rows[0];
    if (!active.active_statkeeping_profile_version_id) {
      const profile = projectionBasis().profile.definition;
      await createStatkeeperProfileActivationService(new PostgresStatkeeperPreflightStore(pool))({
        type: 'activate_statkeeper_profile', commandId: randomUUID(), actorAccountId: adminId, leagueId, expectedCurrentProfileVersionId: null,
        definition: {...profile, captureActions: profile.captureActions.map((a) => ({...a, possessionEffect: a.actionKey === 'missed_two' ? 'prompt' : 'switch'}))}
      });
    }
    await pool.query(`insert into games (id,season_id,phase,status,home_season_team_id,away_season_team_id,scheduled_at,started_at,competition_eligibility_at)
      values ($1,'40000000-0000-4000-8000-000000000020','regular','in_progress',$2,$3,'2026-08-08T18:00Z','2026-08-08T18:01Z','2026-08-08T18:01Z')`, [gameId,homeId,awayId]);
    await createFinalizeGameService(new PostgresFinalizeGameStore(pool))({gameId, commandId: randomUUID(), actorAccountId: adminId, homeScore: 80, awayScore: 70});
  });
  test.afterAll(async () => { await pool?.end(); });

  test('captures compound events, retries lost acknowledgements, corrects, resumes and recovers publication in both locales', async ({page}) => {
    test.setTimeout(90000);
    await mockVideo(page); await signIn(page);
    await page.goto(`/en/statkeeper?league=${leagueId}&game=${gameId}`);
    await page.getByLabel('YouTube video URL').fill(`https://www.youtube.com/watch?v=${videoId}`);
    await page.getByLabel(`${dnpName} — Did not play`, {exact: true}).check();
    await page.getByLabel(/I confirm this game/).check(); await page.getByRole('button', {name: 'Start capture', exact: true}).click();
    await expect(page.getByRole('button', {name: 'Play', exact: true})).toBeEnabled();
    await expect(page.getByRole('button', {name: dnpName, exact: true})).toHaveCount(0);
    await page.getByText('Correct participation', {exact:true}).click();
    await page.getByLabel(`${dnpName} — Did not play`, {exact:true}).uncheck();
    await page.getByRole('button', {name:'Save participation'}).click(); await saved(page);
    await expect(page.getByRole('button', {name:dnpName, exact:true})).toBeVisible();
    await page.getByLabel('Game clock (m:ss)', {exact: true}).fill('9:18');
    await page.getByRole('button', {name: 'Possession: Harbour Hawks', exact: true}).click(); await saved(page);
    await at(page,42.125); await page.getByRole('button', {name: dnpName, exact: true}).click();
    // Distinguish actions by stable identity even when League labels are identical.
    await page.locator('button[data-action-key="assisted_two"]').click();
    await page.getByLabel('Assister', {exact: true}).selectOption(caseyId);
    await page.getByLabel('Note', {exact:true}).fill('Private operator note');
    await page.getByRole('button', {name: 'Record occurrence', exact: true}).click(); await saved(page);
    const history = page.getByRole('heading', {name: 'Captured occurrences', exact: true}).locator('..');
    await expect(history.getByRole('row').filter({hasText:'0:42.125'})).toContainText(`${dnpName}, ${caseyName}`);
    await expect(page.getByRole('heading', {name: 'Possession: Northside Comets', exact: true})).toBeVisible();
    const sessionId = (await pool.query('select id from statkeeper_capture_sessions where game_id = $1',[gameId])).rows[0].id;
    expect((await pool.query('select count(*)::int as count from statkeeper_statistical_events where capture_session_id = $1',[sessionId])).rows[0].count).toBe(2);

    await page.getByRole('button', {name:'Undo last possession change'}).click(); await saved(page);
    let loseResponse = true;
    await page.route('**/en/statkeeper?**', async (route) => {
      if (loseResponse && route.request().method() === 'POST' && route.request().postData()?.includes('record_statkeeper_occurrence')) {
        loseResponse = false; await route.fetch(); await route.abort('failed');
      } else await route.continue();
    });
    await at(page,48.5); await page.getByRole('button', {name:'Avery Chen', exact:true}).click();
    await page.getByRole('button', {name:'Made two', exact:true}).first().click();
    await expect(page.getByRole('button', {name:'Retry same request'})).toBeVisible();
    await page.getByRole('link', {name:'Français', exact:true}).click();
    await expect(page).toHaveURL(/\/en\/statkeeper/);
    await at(page,66); await page.getByRole('button', {name:'Retry same request'}).click(); await saved(page);
    const rows = (await pool.query('select canonical_payload from statkeeper_occurrence_revisions where capture_session_id = $1 order by accepted_ledger_version',[sessionId])).rows;
    expect(rows).toHaveLength(2); expect(JSON.parse(rows[1].canonical_payload).evidence_timestamp_ms).toBe(48500);
    await page.getByRole('button', {name:'Undo last possession change'}).click(); await saved(page);
    await history.getByRole('row').filter({hasText:'0:48.500'}).getByRole('button', {name:'Edit', exact:true}).click();
    await page.getByLabel('Shooter', {exact:true}).selectOption(caseyId);
    await page.getByRole('button', {name:'Save correction'}).click(); await saved(page);
    await expect(history.getByRole('row').filter({hasText:'0:48.500'})).toContainText('Revision 2');
    page.once('dialog', (dialog) => dialog.accept());
    await history.getByRole('row').filter({hasText:'0:48.500'}).getByRole('button', {name:'Void', exact:true}).click();
    await expect(page.getByText('Possession conflicts with this entry or later history. Correct possession explicitly before retrying.')).toBeVisible();
    await page.getByRole('button', {name:'Undo last possession change'}).click(); await saved(page);
    page.once('dialog', (dialog) => dialog.accept());
    await history.getByRole('row').filter({hasText:'0:48.500'}).getByRole('button', {name:'Void', exact:true}).click(); await saved(page);
    await expect(history.getByRole('row').filter({hasText:'0:48.500'})).toContainText('Revision 3');

    // A second basket gives the member two distinct seeks. The void above must stay out.
    await at(page,70);
    const homePossession = page.getByRole('button', {name:'Possession: Harbour Hawks', exact:true});
    if (await homePossession.isEnabled()) { await homePossession.click(); await saved(page); }
    await page.getByLabel('Clock accuracy').selectOption('estimated');
    await page.getByLabel('Clock reason').fill('Private clock annotation');
    await page.getByLabel('Game clock (m:ss)', {exact:true}).fill('8:48');
    await at(page,75.625);
    await page.getByRole('button', {name:dnpName, exact:true}).click();
    await page.locator('button[data-action-key="made_two"]').click(); await saved(page);
    await page.getByLabel('Clock accuracy').selectOption('exact');

    await at(page,90.25); await page.getByLabel('Game clock (m:ss)', {exact:true}).fill('8:00');
    await page.getByRole('button', {name:'Save resume position'}).click(); await saved(page);
    await page.reload(); await expect(page.getByRole('button', {name:'Play', exact:true})).toBeEnabled();
    await expect(page.getByLabel('Video time', {exact:true})).toHaveText('1:30.250');
    await expect(page.getByLabel('Game clock (m:ss)', {exact:true})).toHaveValue('8:00');
    await history.getByRole('row').filter({hasText:'0:42.125'}).getByRole('button', {name:'0:42.125',exact:true}).click();
    await expect(page.getByLabel('Video time', {exact:true})).toHaveText('0:42.125');
    await page.getByRole('button', {name:'Submit for review'}).click(); await saved(page);
    await page.getByLabel('Scoring', {exact:true}).selectOption('complete'); await page.getByLabel('Assists', {exact:true}).selectOption('complete');
    await page.getByRole('button', {name:'Save coverage'}).click(); await saved(page);
    await expect(page.getByText('Recorded points differ from the official score.').first()).toBeVisible();
    await expect(page.getByRole('button', {name:'Verify revision'})).toBeEnabled();
    await page.getByLabel('Assists', {exact:true}).selectOption('not_reviewed');
    await expect(page.getByRole('button', {name:'Verify revision'})).toBeDisabled();
    await page.getByLabel('Assists', {exact:true}).selectOption('complete');
    const scoringRow = page.getByRole('row').filter({has: page.getByRole('rowheader', {name:dnpName,exact:true})});
    await expect(scoringRow).toContainText('4');
    await page.getByText('Correct participation', {exact:true}).click();
    await page.getByLabel(`${dnpName} — Did not play`, {exact:true}).check();
    await page.getByRole('button', {name:'Save participation'}).click();
    await expect(page.locator('.sk-feedback')).toContainText(`${dnpName} is credited in the occurrence at 0:42.125`);
    await page.screenshot({path:'test-results/statkeeper-workbench-en.png',fullPage:true});
    await page.getByRole('link', {name:'Français', exact:true}).click();
    await expect(page.getByRole('heading', {name:'Atelier de statistiques'})).toBeVisible();
    await page.getByText('Corriger la participation', {exact:true}).click();
    await page.getByLabel('Avery Chen — N’a pas joué', {exact:true}).check();
    await page.getByRole('button', {name:'Enregistrer la participation'}).click();
    await expect(page.getByRole('button', {name:'Avery Chen',exact:true})).toHaveCount(0);
    const verify = page.getByRole('button', {name:'Vérifier la révision'});
    await expect(verify).toBeDisabled();
    await expect(page.getByRole('alert').filter({hasText: 'La couverture est périmée'})).toBeVisible();
    await page.getByRole('button', {name:'Enregistrer la couverture'}).click();
    await verify.click();
    await expect(page.getByText('Révision vérifiée. Les statistiques sont en attente de publication.')).toBeVisible();
    await page.reload();
    await expect(page.getByText('Révision vérifiée. Les statistiques sont en attente de publication.')).toBeVisible();
    await expect(page.getByRole('heading', {name:'Actions saisies'})).toBeVisible();
    await expect(page.getByRole('columnheader', {name:'PDS', exact:true})).toBeVisible();
    await expect(page.getByRole('button', {name:'Lecture', exact:true})).toBeEnabled();
    await page.evaluate(() => (window as unknown as {__videoError: () => void}).__videoError());
    await expect(page.getByText(/Vidéo en chargement ou indisponible/)).toBeVisible();
    await expect(page.getByRole('button', {name:'Lecture', exact:true})).toBeDisabled();
    expect((await pool.query('select count(*)::int as count from statkeeper_occurrence_revisions where capture_session_id = $1',[sessionId])).rows[0].count).toBe(5);
    expect((await pool.query('select count(*)::int as count from player_stat_lines where game_id = $1',[gameId])).rows[0].count).toBe(0);

    const publish = page.getByRole('button', {name:'Publier la révision'});
    await expect(publish).toBeDisabled();
    await page.getByLabel(/J’accepte l’écart/).check();
    await expect(publish).toBeDisabled();
    await page.getByLabel('Motif de l’écart de pointage').fill('Vidéo incomplète');
    let losePublication = true;
    const commands: string[] = [];
    await page.route('**/fr/statkeeper?**', async route => {
      const body = route.request().postData();
      if (body?.includes('publish_statkeeper_revision')) {
        commands.push(body);
        if (losePublication) {
          losePublication = false;
          await route.fetch();
          await route.abort('failed');
          return;
        }
      }
      await route.continue();
    });
    await publish.click();
    const reconcile = page.getByRole('button', {name:'Vérifier la publication'});
    await expect(reconcile).toBeVisible();
    await expect(publish).toBeDisabled();
    const publication = (await pool.query('select command_id, publication_id from statkeeper_publications where capture_session_id = $1',
      [sessionId])).rows[0];
    expect(publication).toBeDefined();
    page.once('dialog', dialog => dialog.accept());
    await page.reload();
    await expect(reconcile).toBeVisible();
    await reconcile.click();
    await expect(reconcile).toHaveCount(0);
    await expect(page.getByText('Révision publiée. Ces statistiques sont en lecture seule.')).toBeVisible();
    await expect(publish).toHaveCount(0);
    expect(commands).toHaveLength(2);
    for (const body of commands) expect(body).toContain(publication.command_id);
    expect((await pool.query('select command_id, publication_id from statkeeper_publications where capture_session_id = $1',
      [sessionId])).rows).toEqual([publication]);
    expect((await pool.query('select count(*)::int as total from statkeeper_published_contributions m join player_stat_values v on v.id = m.player_stat_value_id where v.publication_id = $1',
      [publication.publication_id])).rows[0].total).toBe(3);
    // Keep the workbench open while its post-publication refresh finishes.
    const stats = await page.context().newPage();
    await test.step('Follow published plays from both member views', async () => {
      await mockVideo(stats);
      await checkMemberEvidence(stats, sessionId);
    });
    await test.step('Discard a correction and recover a replacement while a member watches', async () => {
      const operator = await page.context().browser()!.newPage({baseURL: new URL(stats.url()).origin});
      try { await checkRepublication(operator, stats, publication.publication_id); }
      finally { await operator.close(); }
    });
  });

  test('does not disclose a game to an ordinary member or anonymous visitor', async ({page}) => {
    await page.goto(`/en/statkeeper?league=${leagueId}&game=${gameId}`); await expect(page).toHaveURL(/\/en\/sign-in/);
    await page.getByLabel('Email').fill('member@courtside.local'); await page.getByLabel('Password').fill('courtside-local-member');
    await page.getByRole('button', {name:'Sign in',exact:true}).click(); await expect(page).toHaveURL(/\/en\/stats/);
    await page.goto(`/en/statkeeper?league=${leagueId}&game=${gameId}`);
    await expect(page.getByText('League Statkeeper or Administrator access is required.')).toBeVisible();
    await expect(page.getByText('Avery Chen')).toHaveCount(0);
  });
});
