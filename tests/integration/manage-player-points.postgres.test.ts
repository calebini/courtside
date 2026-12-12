import {readFile} from 'node:fs/promises';
import type {Pool} from 'pg';
import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {createStatkeeperPublicationService} from '@/courtside/services/publish-statkeeper-revision';
import {PostgresStatkeeperPublicationStore} from '@/courtside/adapters/postgres/statkeeper-publication-store';
import {loadStatkeeperWorkbench} from '@/courtside/adapters/postgres/statkeeper-workbench-store';
import {PostgresStatkeeperPreflightStore} from '@/courtside/adapters/postgres/statkeeper-preflight-store';
import {PostgresStatkeeperOccurrenceStore} from '@/courtside/adapters/postgres/statkeeper-occurrence-store';
import {PostgresStatkeeperReviewStore} from '@/courtside/adapters/postgres/statkeeper-review-store';
import {createStatkeeperProfileActivationService} from '@/courtside/services/activate-statkeeper-profile';
import {createStatkeeperSessionStartService} from '@/courtside/services/start-statkeeper-session';
import {createStatkeeperOccurrenceRecordService} from '@/courtside/services/record-statkeeper-occurrence';
import {createStatkeeperReviewService} from '@/courtside/services/review-statkeeper-session';
import {projectionBasis} from '../fixtures/statkeeper-projection';
import {PostgresMemberStatisticsStore} from '@/courtside/adapters/postgres/member-statistics-store';
import {createPostgresPool} from '@/courtside/adapters/postgres/pool';
import {PostgresPlayerPointsStore} from '@/courtside/adapters/postgres/player-points-store';
import {
  createPlayerPointsService,
  PlayerPointsRejected
} from '@/courtside/services/manage-player-points';

const connectionString = process.env.TEST_DATABASE_URL;
const describeWithDatabase = connectionString ? describe : describe.skip;

const ids = {
  league: 'a1000000-0000-4000-8000-000000000001',
  admin: 'a1000000-0000-4000-8000-000000000002',
  outsider: 'a1000000-0000-4000-8000-000000000003',
  assignment: 'a1000000-0000-4000-8000-000000000004',
  season: 'a1000000-0000-4000-8000-000000000005',
  teamA: 'a1000000-0000-4000-8000-000000000006',
  teamB: 'a1000000-0000-4000-8000-000000000007',
  seasonTeamA: 'a1000000-0000-4000-8000-000000000008',
  seasonTeamB: 'a1000000-0000-4000-8000-000000000009',
  playerA: 'a1000000-0000-4000-8000-000000000010',
  playerB: 'a1000000-0000-4000-8000-000000000011',
  membershipA: 'a1000000-0000-4000-8000-000000000012',
  membershipB: 'a1000000-0000-4000-8000-000000000013',
  configurationVersion: 'a1000000-0000-4000-8000-000000000014',
  game: 'a1000000-0000-4000-8000-000000000015'
};

const resultConfiguration = {
  standings: {
    points: {win: 2, loss: 0},
    ranking: ['league_points', 'point_differential', 'points_scored', 'random_draw'],
    eligible_phases: ['regular'],
    eligible_statuses: ['final', 'forfeit'],
    adjustments_enabled: false,
    forfeit_treatment: 'explicit_score'
  },
  playoffs: {rounds: []}
};

describeWithDatabase('PostgreSQL points-first Player Stat Lines', () => {
  let pool: Pool;
  let generatedIndex = 0;

  beforeAll(() => {
    pool = createPostgresPool(connectionString!);
  });

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    generatedIndex = 0;
    await pool.query(`
      truncate table
        player_stat_lines,
        roster_memberships,
        players,
        command_receipts,
        audit_records,
        games,
        venues,
        season_configuration_versions,
        season_teams,
        teams,
        league_admin_assignments,
        user_accounts,
        seasons,
        leagues
      restart identity cascade
    `);
    await pool.query(
      `insert into leagues (id, name, timezone, default_language)
       values ($1, 'Courtside', 'Europe/Paris', 'en')`,
      [ids.league]
    );
    await pool.query(
      `insert into user_accounts (id, display_name)
       values ($1, 'League Admin'), ($2, 'Outsider')`,
      [ids.admin, ids.outsider]
    );
    await pool.query(
      `insert into league_admin_assignments (id, league_id, user_account_id)
       values ($1, $2, $3)`,
      [ids.assignment, ids.league, ids.admin]
    );
    await pool.query(
      `insert into seasons (id, league_id, name, result_configuration)
       values ($1, $2, '2026', $3::jsonb)`,
      [ids.season, ids.league, JSON.stringify(resultConfiguration)]
    );
    await pool.query(
      `insert into teams (id, league_id, name)
       values ($1, $3, 'AA'), ($2, $3, 'BB')`,
      [ids.teamA, ids.teamB, ids.league]
    );
    await pool.query(
      `insert into season_teams (id, season_id, team_id)
       values ($1, $3, $4), ($2, $3, $5)`,
      [ids.seasonTeamA, ids.seasonTeamB, ids.season, ids.teamA, ids.teamB]
    );
    await pool.query(
      `insert into players (id, league_id, display_name)
       values ($1, $3, 'Avery Chen'), ($2, $3, 'Jordan Lee')`,
      [ids.playerA, ids.playerB, ids.league]
    );
    await pool.query(
      `insert into roster_memberships
        (id, player_id, season_id, season_team_id, effective_from)
       values ($1, $3, $5, $6, '2026-06-01T00:00:00Z'),
              ($2, $4, $5, $7, '2026-06-01T00:00:00Z')`,
      [
        ids.membershipA,
        ids.membershipB,
        ids.playerA,
        ids.playerB,
        ids.season,
        ids.seasonTeamA,
        ids.seasonTeamB
      ]
    );
    await pool.query(
      `insert into season_configuration_versions
        (id, season_id, version_number, configuration, basis_hash, frozen_at)
       values ($1, $2, 1, $3::jsonb, repeat('a', 64), '2026-08-01T00:00:00Z')`,
      [ids.configurationVersion, ids.season, JSON.stringify(resultConfiguration)]
    );
    await pool.query(
      'update seasons set frozen_configuration_version_id = $2 where id = $1',
      [ids.season, ids.configurationVersion]
    );
    await pool.query(
      `insert into games
        (id, season_id, phase, status, home_season_team_id, away_season_team_id,
         scheduled_at, started_at, competition_eligibility_at, finalized_at,
         home_score, away_score, winning_season_team_id, configuration_version_id)
       values ($1, $2, 'regular', 'final', $3, $4,
               '2026-08-10T18:00:00Z', '2026-08-10T18:05:00Z',
               '2026-08-10T18:05:00Z', '2026-08-10T20:00:00Z',
               80, 70, $3, $5)`,
      [ids.game, ids.season, ids.seasonTeamA, ids.seasonTeamB, ids.configurationVersion]
    );
  });

  function nextId() {
    generatedIndex += 1;
    return `a2000000-0000-4000-8000-${String(generatedIndex).padStart(12, '0')}`;
  }

  function service() {
    return createPlayerPointsService(new PostgresPlayerPointsStore(pool), {
      now: () => new Date('2026-08-11T12:00:00Z'),
      newId: nextId
    });
  }

  it('migrates manual points and cleared lines in place, preserving history, reads and receipt replay', async () => {
    const record = service();
    const initial = {
      type: 'record_player_points' as const, commandId: nextId(), actorAccountId: ids.admin, gameId: ids.game,
      verificationStatus: 'confirmed' as const, reason: null,
      entries: [{rosterMembershipId: ids.membershipA, points: 0}, {rosterMembershipId: ids.membershipB, points: 14}]
    };
    const accepted = await record(initial);
    await record({...initial, commandId: nextId(), verificationStatus: 'provisional',
      entries: [{rosterMembershipId: ids.membershipB, points: null}]});
    const migration = await readFile(new URL('../../supabase/migrations/20261212120000_player_stat_values.sql', import.meta.url), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('begin');
      // Reconstruct the points-only schema within this transaction, retaining the actual lines and audits.
      await client.query(`
        drop trigger player_stat_lines_value_set on player_stat_lines;
        drop function enforce_player_stat_line_values();
        drop table statkeeper_published_contributions;
        drop view statkeeper_current_occurrences, statkeeper_published_occurrences;
        alter table statkeeper_capture_sessions drop column latest_publication_id, drop column latest_published_revision_id;
        drop table statkeeper_correction_discards, statkeeper_correction_revisions, statkeeper_publications;
        drop table player_stat_values;
        drop function enforce_player_stat_value_basis();
        alter table player_stat_lines drop column source_kind, drop column publication_id,
          drop constraint player_stat_lines_completeness_status_check,
          add check (completeness_status = 'partial');
        drop table statkeeper_publication_sources;
        alter table statkeeper_capture_sessions drop constraint statkeeper_session_game_profile_unique`);
      const before = (await client.query('select * from player_stat_lines order by id')).rows;
      const audits = (await client.query('select * from audit_records order by id')).rows;
      expect(audits).toHaveLength(3);
      await client.query('savepoint before_migration');
      await client.query(migration);
      expect((await client.query('select * from player_stat_lines order by id')).rows).toEqual(
        before.map((line) => ({...line, source_kind: 'manual_points', publication_id: null})));
      expect((await client.query('select * from audit_records order by id')).rows).toEqual(audits);
      expect((await client.query(`select
        (select count(*) from player_stat_values) + (select count(*) from statkeeper_publication_sources)
        + (select count(*) from statkeeper_capture_sessions) + (select count(*) from league_statkeeping_profile_versions)
        as artifacts`)).rows[0].artifacts).toBe('0');
      await client.query('rollback to before_migration');
      expect((await client.query('select * from player_stat_lines order by id')).rows).toEqual(before);
    } finally {
      await client.query('rollback');
      client.release();
    }

    expect(await record(initial)).toEqual({...accepted, receiptReused: true});
    const season = (await new PostgresMemberStatisticsStore(pool).load(ids.admin, ids.season)).selectedSeason!;
    expect(season.leaderboard).toMatchObject([{playerId: ids.playerA, confirmedTotalPoints: 0, confirmedRecordedPointsGames: 1}]);
    expect(season.completedGames[0]!.awayPlayers).toMatchObject([{points: null, verificationStatus: 'provisional'}]);
    const edit = await record({...initial, commandId: nextId(), entries: [{rosterMembershipId: ids.membershipB, points: 7}]});
    expect(edit.lines).toMatchObject([{id: accepted.lines[1]!.id, points: 7, version: 2}]);
  });

  async function verifiedSession(definition = projectionBasis().profile.definition) {
    const preflight = new PostgresStatkeeperPreflightStore(pool);
    await createStatkeeperProfileActivationService(preflight)({
      type: 'activate_statkeeper_profile', commandId: nextId(), actorAccountId: ids.admin,
      leagueId: ids.league, expectedCurrentProfileVersionId: null,
      definition: {...definition, captureActions: definition.captureActions.map((action) => ({
        ...action, availability: 'either', participantSlots: action.participantSlots.map((slot) => ({...slot, teamRelationship: 'either'}))
      }))}
    });
    const session = await createStatkeeperSessionStartService(preflight)({
      type: 'start_statkeeper_session', commandId: nextId(), actorAccountId: ids.admin, gameId: ids.game,
      youtubeMedia: {kind: 'provider_asset_id', value: 'values_test'}, didNotPlayRosterMembershipIds: [ids.membershipB]
    });
    const target = {actorAccountId: ids.admin, captureSessionId: session.captureSessionId};
    await createStatkeeperOccurrenceRecordService(new PostgresStatkeeperOccurrenceStore(pool))({
      ...target, type: 'record_statkeeper_occurrence', commandId: nextId(), expectedLedgerVersion: 1,
      occurrenceId: nextId(), actionKey: 'made_two', evidenceTimestampMs: 12000, evidenceWindow: null,
      period: {kind: 'regulation', ordinal: 1}, clock: {state: 'exact', remainingMs: 588000},
      participantSelections: [{roleKey: 'shooter', playerId: ids.playerA}], operatorNote: null
    });
    const review = createStatkeeperReviewService(new PostgresStatkeeperReviewStore(pool));
    await review({...target, type: 'submit_statkeeper_for_review', commandId: nextId(), expectedLedgerVersion: 2});
    await review({...target, type: 'replace_statkeeper_coverage', commandId: nextId(), expectedLedgerVersion: 3,
      declarations: definition.coverageGroups.map(({coverageGroupKey}) => ({coverageGroupKey, status: 'complete', gaps: []}))});
    const result = await review({...target, type: 'verify_statkeeper_revision', commandId: nextId(),
      gameId: ids.game, expectedLedgerVersion: 4});
    return {...session, verifiedVersion: result.ledgerVersion};
  }

  it.each([[true, false], [false, true], [false, false]])(
    'reads a custom player_points key only on enabled surfaces (box %s, log %s)', async (showOnBoxScore, showOnMemberGameLog) => {
      const definition = projectionBasis().profile.definition;
      await verifiedSession({...definition,
        projectedStatistics: definition.projectedStatistics.map(s => s.semanticRole === 'player_points'
          ? {...s, statKey: 'marques', showOnBoxScore, showOnMemberGameLog} : s),
        statisticalEvents: definition.statisticalEvents.map(e => ({...e, outcomes: e.outcomes.map(o => ({...o,
          contributions: o.contributions.map(c => c.statKey === 'points' ? {...c, statKey: 'marques'} : c)
        }))}))
      });
      const {session} = await loadStatkeeperWorkbench(pool, ids.admin, ids.game);
      const {publicationId} = await createStatkeeperPublicationService(new PostgresStatkeeperPublicationStore(pool))({
        type: 'publish_statkeeper_revision', commandId: nextId(), gameId: ids.game, actorAccountId: ids.admin,
        captureSessionId: session!.id, expectedLedgerVersion: session!.ledgerVersion,
        expectedLedgerBasisHash: session!.verification!.ledgerBasisHash, expectedProjectionHash: session!.verification!.projectionHash,
        acceptDiscrepancy: true, reason: 'Missing video'
      });
      const store = new PostgresMemberStatisticsStore(pool);
      const season = (await store.load(ids.admin, ids.season)).selectedSeason!;
      const box = season.completedGames[0]!.homePlayers[0]!;
      const log = season.players.find(player => player.id === ids.playerA)!.gameLog[0]!;
      expect(box.points).toBe(showOnBoxScore ? 2 : null);
      expect(log.points).toBe(showOnMemberGameLog ? 2 : null);
      expect(Boolean(box.partialPoints)).toBe(showOnBoxScore);
      expect(Boolean(log.partialPoints)).toBe(showOnMemberGameLog);

      const {id: playerStatLineId} = (await pool.query<{id: string}>(
        'select id from player_stat_lines where player_id = $1 and game_id = $2', [ids.playerA, ids.game])).rows[0]!;
      const selection = {playerId: ids.playerA, gameId: ids.game, playerStatLineId, statKey: 'marques'};
      for (const [surface, visible] of [['box', showOnBoxScore], ['log', showOnMemberGameLog]] as const) {
        for (const expectedPublicationId of [null, publicationId]) {
          const {evidence} = await store.load(ids.admin, ids.season, {...selection, surface, expectedPublicationId});
          if (visible) expect(evidence).toMatchObject({status: 'published', ...selection, publicationId, recordedValue: 2,
            coverageStatus: 'partial', contributions: [{increment: 2, timestampMs: 12000}]});
          else expect(evidence).toEqual({status: 'inaccessible'});
        }
        // A stale association cannot reveal whether an off-surface key exists.
        expect((await store.load(ids.admin, ids.season, {...selection, surface, expectedPublicationId: nextId()})).evidence)
          .toEqual({status: visible ? 'stale' : 'inaccessible'});
        expect((await store.load(ids.admin, ids.season, {...selection, surface, statKey: 'points',
          expectedPublicationId: null})).evidence).toEqual({status: 'inaccessible'});
        expect((await store.load(ids.admin, ids.season, {...selection, surface, statKey: 'assists',
          expectedPublicationId: publicationId})).evidence).toMatchObject({status: 'published', statKey: 'assists',
          recordedValue: 0, coverageStatus: 'complete', shortLabel: {en: 'AST', fr: 'PDS'}, contributions: []});
      }
    });

  it('stores the pinned profile values on the original line and protects the whole Game after ownership changes', async () => {
    const record = service();
    const command = {
      type: 'record_player_points' as const, commandId: nextId(), actorAccountId: ids.admin, gameId: ids.game,
      verificationStatus: 'confirmed' as const, reason: null, entries: [{rosterMembershipId: ids.membershipA, points: 2}]
    };
    const accepted = await record(command);
    const lineId = accepted.lines[0]!.id;
    const session = await verifiedSession();
    const publicationId = nextId();
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query(`insert into statkeeper_publication_sources
        (publication_id, capture_session_id, game_id, profile_version_id, verified_ledger_version)
        values ($1,$2,$3,$4,$5)`, [publicationId, session.captureSessionId, ids.game, session.profileVersionId, session.verifiedVersion]);
      await client.query(`update player_stat_lines set source_kind = 'statkeeper', points = null,
        publication_id = $2, version = version + 1 where id = $1`, [lineId, publicationId]);
      await client.query(`insert into player_stat_values
        (id, player_stat_line_id, publication_id, profile_version_id, stat_key, recorded_value, coverage_status)
        values ($1,$3,$4,$5,'points',2,'partial'), ($2,$3,$4,$5,'assists',0,'complete')`,
      [nextId(), nextId(), lineId, publicationId, session.profileVersionId]);
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally { client.release(); }

    expect((await pool.query(`select l.id, l.points, l.version, v.stat_key, v.recorded_value, v.coverage_status
      from player_stat_lines l join player_stat_values v on v.player_stat_line_id = l.id and v.publication_id = l.publication_id
      order by v.stat_key`)).rows).toEqual([
      {id: lineId, points: null, version: 1, stat_key: 'assists', recorded_value: '0', coverage_status: 'complete'},
      {id: lineId, points: null, version: 1, stat_key: 'points', recorded_value: '2', coverage_status: 'partial'}
    ]);
    await expect(record(command)).resolves.toEqual({...accepted, receiptReused: true});
    for (const rosterMembershipId of [ids.membershipA, ids.membershipB]) {
      await expect(record({...command, commandId: nextId(), entries: [{rosterMembershipId, points: 5}]}))
        .rejects.toMatchObject({report: {violatedRule: 'player_stat_line.statkeeper_controlled'}});
    }
    await expect(pool.query('delete from player_stat_values')).rejects.toThrow(/append-only/);
    await expect(pool.query('update statkeeper_publication_sources set publication_id = $1', [nextId()])).rejects.toThrow(/append-only/);
  });

  it('enforces value shape, source, participation, profile and completeness at the database boundary', async () => {
    const session = await verifiedSession();
    const publicationId = nextId();
    const lineId = nextId();
    const client = await pool.connect();
    async function insertLine(player: 'A' | 'B', completeness = 'partial') {
      await client.query(`insert into player_stat_lines
        (id, game_id, player_id, roster_membership_id, season_id, season_team_id, created_at, updated_at,
         source_kind, publication_id, verification_status, completeness_status)
        values ($1,$2,$3,$4,$5,$6,now(),now(),'statkeeper',$7,'confirmed',$8)`,
      [lineId, ids.game, ids[`player${player}`], ids[`membership${player}`], ids.season, ids[`seasonTeam${player}`], publicationId, completeness]);
    }
    async function insertValue(key: string, value: number | null, coverage: string, profile = session.profileVersionId) {
      await client.query(`insert into player_stat_values
        (id, player_stat_line_id, publication_id, profile_version_id, stat_key, recorded_value, coverage_status)
        values ($1,$2,$3,$4,$5,$6,$7)`, [nextId(), lineId, publicationId, profile, key, value, coverage]);
    }
    async function rejected(write: () => Promise<unknown>, code: string) {
      await client.query('savepoint invalid_write');
      await expect((async () => {
        await write();
        await client.query('set constraints all immediate');
      })()).rejects.toMatchObject({code});
      await client.query('rollback to invalid_write');
    }
    try {
      await client.query('begin');
      const source = `insert into statkeeper_publication_sources
        (publication_id, capture_session_id, game_id, profile_version_id, verified_ledger_version)
        values ($1,$2,$3,$4,$5)`;
      const binding = [publicationId, session.captureSessionId, ids.game, session.profileVersionId];
      await rejected(() => client.query(source, [...binding, session.verifiedVersion - 1]), '23503');
      await rejected(() => client.query(source, [publicationId, session.captureSessionId, nextId(), session.profileVersionId, session.verifiedVersion]), '23503');
      await client.query(source, [...binding, session.verifiedVersion]);
      await rejected(() => insertLine('A'), 'P0001');
      await client.query('savepoint complete_line');
      await insertLine('A', 'complete');
      await insertValue('points', 2, 'complete');
      await insertValue('assists', 0, 'complete');
      await client.query('set constraints all immediate');
      await client.query('rollback to complete_line');
      await rejected(async () => {
        await insertLine('B', 'complete');
        await insertValue('points', 0, 'complete');
        await insertValue('assists', 0, 'complete');
      }, 'P0001');
      await rejected(async () => {
        await insertLine('A', 'complete');
        await insertValue('points', 2, 'partial');
        await insertValue('assists', 0, 'complete');
      }, 'P0001');
      await insertLine('A');
      await rejected(() => client.query('update player_stat_lines set points = 2, version = version + 1'), '23514');
      await rejected(() => insertValue('other', 1, 'complete'), 'P0001');
      await rejected(() => insertValue('points', 2, 'complete', nextId()), 'P0001');
      await rejected(() => insertValue('points', -1, 'partial'), '23514');
      await rejected(() => insertValue('points', Number.MAX_SAFE_INTEGER + 1, 'complete'), '23514');
      await rejected(() => insertValue('points', null, 'complete'), '23514');
      await rejected(() => insertValue('points', null, 'partial'), '23514');
      await rejected(() => insertValue('points', 0, 'not_recorded'), '23514');
      await insertValue('points', Number.MAX_SAFE_INTEGER, 'partial');
      await rejected(() => insertValue('points', 0, 'partial'), '23505');
      await insertValue('assists', null, 'not_recorded');
      await client.query('set constraints all immediate');
      expect((await client.query('select recorded_value from player_stat_values order by stat_key')).rows)
        .toEqual([{recorded_value: null}, {recorded_value: String(Number.MAX_SAFE_INTEGER)}]);
    } finally { await client.query('rollback'); client.release(); }

    const access = await pool.query(`select relrowsecurity as rls, has_table_privilege('anon',oid,'SELECT,INSERT,UPDATE,DELETE') as anon,
      has_table_privilege('authenticated',oid,'SELECT,INSERT,UPDATE,DELETE') as member
      from pg_class where relname in ('player_stat_values','statkeeper_publication_sources')`);
    expect(access.rows).toEqual(Array(2).fill({rls: true, anon: false, member: false}));
    expect((await pool.query('select id from player_stat_lines')).rows).toEqual([]);
    // Rolling back the source leaves a verified Game open to manual entry.
    await expect(service()({
      type: 'record_player_points', commandId: nextId(), actorAccountId: ids.admin, gameId: ids.game,
      verificationStatus: 'confirmed', entries: [{rosterMembershipId: ids.membershipA, points: 2}], reason: null
    })).resolves.toMatchObject({changedLineCount: 1});
  });

  it('records zero separately from unknown, confirms partial lines, audits, and reuses a receipt', async () => {
    const recordPoints = service();
    const command = {
      type: 'record_player_points' as const,
      commandId: 'a3000000-0000-4000-8000-000000000001',
      actorAccountId: ids.admin,
      gameId: ids.game,
      verificationStatus: 'confirmed' as const,
      entries: [
        {rosterMembershipId: ids.membershipA, points: 0},
        {rosterMembershipId: ids.membershipB, points: null}
      ],
      reason: 'Verified score sheet'
    };

    const accepted = await recordPoints(command);
    expect(accepted).toMatchObject({
      receiptReused: false,
      changedLineCount: 1,
      lines: [{playerId: ids.playerA, points: 0, verificationStatus: 'confirmed'}]
    });
    await expect(recordPoints(command)).resolves.toEqual({...accepted, receiptReused: true});

    const persisted = await pool.query(
      `select points, completeness_status, verification_status,
              (select count(*)::int from audit_records where entity_type = 'PlayerStatLine') as audit_count,
              (select reason from audit_records where entity_type = 'PlayerStatLine') as reason
         from player_stat_lines`
    );
    expect(persisted.rows).toEqual([{
      points: 0,
      completeness_status: 'partial',
      verification_status: 'confirmed',
      audit_count: 1,
      reason: 'Verified score sheet'
    }]);
  });

  it('returns a corrected confirmed value to provisional and preserves prior audit value', async () => {
    const recordPoints = service();
    await recordPoints({
      type: 'record_player_points',
      commandId: 'a3000000-0000-4000-8000-000000000011',
      actorAccountId: ids.admin,
      gameId: ids.game,
      verificationStatus: 'confirmed',
      entries: [{rosterMembershipId: ids.membershipA, points: 12}],
      reason: null
    });
    const corrected = await recordPoints({
      type: 'record_player_points',
      commandId: 'a3000000-0000-4000-8000-000000000012',
      actorAccountId: ids.admin,
      gameId: ids.game,
      verificationStatus: 'provisional',
      entries: [{rosterMembershipId: ids.membershipA, points: 14}],
      reason: 'Score sheet correction'
    });
    expect(corrected.lines[0]).toMatchObject({points: 14, verificationStatus: 'provisional', version: 1});

    const audit = await pool.query(
      `select action, previous_value, new_value, reason
         from audit_records
        where entity_type = 'PlayerStatLine'
        order by created_at, id`
    );
    expect(audit.rows[1]).toMatchObject({
      action: 'player_stat_line.corrected',
      previous_value: {points: 12, verification_status: 'confirmed', version: 0},
      new_value: {points: 14, verification_status: 'provisional', version: 1},
      reason: 'Score sheet correction'
    });
  });

  it('rejects unauthorized, ineligible, duplicate, and unchanged submissions without mutation', async () => {
    const recordPoints = service();
    const base = {
      type: 'record_player_points' as const,
      actorAccountId: ids.outsider,
      gameId: ids.game,
      verificationStatus: 'provisional' as const,
      entries: [{rosterMembershipId: ids.membershipA, points: 8}],
      reason: null
    };
    await expect(recordPoints({...base, commandId: 'a3000000-0000-4000-8000-000000000021'}))
      .rejects.toBeInstanceOf(PlayerPointsRejected);
    await expect(recordPoints({
      ...base,
      commandId: 'a3000000-0000-4000-8000-000000000022',
      actorAccountId: ids.admin,
      entries: [
        {rosterMembershipId: ids.membershipA, points: 8},
        {rosterMembershipId: ids.membershipA, points: 9}
      ]
    })).rejects.toBeInstanceOf(PlayerPointsRejected);
    await expect(recordPoints({
      ...base,
      commandId: 'a3000000-0000-4000-8000-000000000025',
      actorAccountId: ids.admin,
      entries: [{rosterMembershipId: ids.membershipA, points: -1}]
    })).rejects.toMatchObject({report: {violatedRule: 'player_stat_line.points'}});

    const accepted = await recordPoints({
      ...base,
      commandId: 'a3000000-0000-4000-8000-000000000023',
      actorAccountId: ids.admin
    });
    expect(accepted.changedLineCount).toBe(1);
    await expect(recordPoints({
      ...base,
      commandId: 'a3000000-0000-4000-8000-000000000024',
      actorAccountId: ids.admin
    })).rejects.toMatchObject({report: {violatedRule: 'player_stat_line.material_change'}});
  });

  it('enforces eligibility at the database boundary', async () => {
    await expect(pool.query(
      `insert into player_stat_lines
        (id, game_id, player_id, roster_membership_id, season_id, season_team_id,
         points, completeness_status, verification_status, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6, 4, 'partial', 'provisional', now(), now())`,
      [nextId(), ids.game, ids.playerA, ids.membershipA, ids.season, ids.seasonTeamB]
    )).rejects.toThrow();
  });
});
