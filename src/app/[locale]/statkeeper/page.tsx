import Link from 'next/link';
import {redirect} from 'next/navigation';
import {getTranslations} from 'next-intl/server';
import {listStatkeeperLeagues, loadStatkeeperWorkbench} from '@/courtside/adapters/postgres/statkeeper-workbench-store';
import {PostgresStatkeeperGameQueueStore} from '@/courtside/adapters/postgres/statkeeper-game-queue-store';
import {createStatkeeperGameQueueReader} from '@/courtside/services/read-statkeeper-game-queue';
import {statkeeperActor} from './session';
import {StatkeeperWorkbenchScreen} from './workbench';
import './workbench.css';

export const dynamic = 'force-dynamic';
export default async function StatkeeperPage({params, searchParams}: {params: Promise<{locale: string}>; searchParams: Promise<{league?: string; game?: string}>}) {
  const [{locale}, query, t, {pool, account}] = await Promise.all([params, searchParams, getTranslations('Statkeeper'), statkeeperActor()]);
  if (!account) redirect(`/${locale}/sign-in`);
  const leagues = await listStatkeeperLeagues(pool, account.id);
  const league = leagues.find((l) => l.id === query.league) ?? leagues[0];
  const queue = league ? await createStatkeeperGameQueueReader(new PostgresStatkeeperGameQueueStore(pool))({leagueId: league.id, actorAccountId: account.id}) : null;
  const selected = queue?.games.find((g) => g.gameId === query.game);
  const data = selected ? await loadStatkeeperWorkbench(pool, account.id, selected.gameId) : null;
  return <main className="dashboard-shell statkeeper-workbench">
    <header className="topbar"><Link className="wordmark" href={`/${locale}`}>COURTSIDE</Link><nav><Link href={`/${locale}/players`}>{t('account')}</Link>{' · '}<Link href={`/${locale === 'fr' ? 'en' : 'fr'}/statkeeper?${new URLSearchParams({...(league ? {league: league.id} : {}), ...(selected ? {game: selected.gameId} : {})})}`}>{locale === 'fr' ? 'English' : 'Français'}</Link></nav></header>
    <h1>{t('title')}</h1><p>{t('plain')}</p>
    {!league || !queue?.hasAccess ? <p role="alert">{t('noAccess')}</p> : <>
      <form method="get" data-statkeeper-navigation className="sk-row"><label>{t('league')}<select name="league" defaultValue={league.id}>{leagues.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label><button>{t('chooseLeague')}</button></form>
      <details open={!data}><summary>{t('games')}</summary><ul>{queue.games.map((g) => <li key={g.gameId}><Link href={`/${locale}/statkeeper?league=${league.id}&game=${g.gameId}`}>
        {g.homeTeamName} {g.homeScore}–{g.awayScore} {g.awayTeamName} · {g.seasonName} · {t(g.session?.status ?? 'not_started')}
      </Link></li>)}</ul>{queue.games.length === 0 ? <p>{t('noGames')}</p> : null}</details>
      {data ? <StatkeeperWorkbenchScreen key={data.game.id} initial={data} locale={locale === 'fr' ? 'fr' : 'en'}/> : null}
    </>}
  </main>;
}
