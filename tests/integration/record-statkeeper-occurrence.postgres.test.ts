import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import type {Pool} from 'pg';
import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {PostgresStatkeeperPublicationStore} from '@/courtside/adapters/postgres/statkeeper-publication-store';
import {createStatkeeperPublicationService} from '@/courtside/services/publish-statkeeper-revision';
import {PostgresStatkeeperCorrectionStore} from '@/courtside/adapters/postgres/statkeeper-correction-store';
import {createManageStatkeeperCorrectionService} from '@/courtside/services/manage-statkeeper-correction';
import {PostgresMemberStatisticsStore} from '@/courtside/adapters/postgres/member-statistics-store';
import {PostgresPlayerPointsStore} from '@/courtside/adapters/postgres/player-points-store';
import {createPlayerPointsService} from '@/courtside/services/manage-player-points';
import {createPostgresPool} from '@/courtside/adapters/postgres/pool';
import {PostgresStatkeeperOccurrenceStore} from '@/courtside/adapters/postgres/statkeeper-occurrence-store';
import {PostgresStatkeeperOccurrenceCorrectionStore} from '@/courtside/adapters/postgres/statkeeper-occurrence-correction-store';
import {PostgresStatkeeperPreflightStore} from '@/courtside/adapters/postgres/statkeeper-preflight-store';
import {PostgresStatkeeperPossessionStore} from '@/courtside/adapters/postgres/statkeeper-possession-store';
import {PostgresStatkeeperReviewStore} from '@/courtside/adapters/postgres/statkeeper-review-store';
import {createStatkeeperReviewService, createStatkeeperProjectionPreviewService} from '@/courtside/services/review-statkeeper-session';
import type {StatkeeperCoverageDeclaration} from '@/courtside/core/statkeeper-coverage';
import type {StatkeeperClockAnnotation} from '@/courtside/core/statkeeper-event-ledger';
import {createStatkeeperParticipationService} from '@/courtside/services/replace-statkeeper-participation';
import {PostgresStatkeeperParticipationStore} from '@/courtside/adapters/postgres/statkeeper-participation-store';
import {createStatkeeperProgressService} from '@/courtside/services/save-statkeeper-progress';
import {PostgresStatkeeperProgressStore} from '@/courtside/adapters/postgres/statkeeper-progress-store';
import {loadStatkeeperWorkbench} from '@/courtside/adapters/postgres/statkeeper-workbench-store';
import {possessionBasisHash, type StatkeeperPossessionSequence} from '@/courtside/core/statkeeper-possession';
import {createStatkeeperPossessionService, type SetStatkeeperPossessionCommand} from '@/courtside/services/set-statkeeper-possession';
import {createStatkeeperProfileActivationService} from '@/courtside/services/activate-statkeeper-profile';
import {createStatkeeperOccurrenceRecordService} from '@/courtside/services/record-statkeeper-occurrence';
import {
  createStatkeeperOccurrenceCorrectionService, type CorrectStatkeeperOccurrenceCommand
} from '@/courtside/services/correct-statkeeper-occurrence';
import {createStatkeeperSessionStartService} from '@/courtside/services/start-statkeeper-session';
import {statkeeperProfileFixture} from '../fixtures/statkeeper-profile';

const connectionString = process.env.TEST_DATABASE_URL;
const describeWithDatabase = connectionString ? describe : describe.skip;

const ids = {
  league: 'fa000000-0000-4000-8000-000000000001',
  adminAccount: 'fa000000-0000-4000-8000-000000000002',
  statkeeperAccount: 'fa000000-0000-4000-8000-000000000003',
  adminAssignment: 'fa000000-0000-4000-8000-000000000004',
  statkeeperAssignment: 'fa000000-0000-4000-8000-000000000005',
  season: 'fa000000-0000-4000-8000-000000000006',
  teamA: 'fa000000-0000-4000-8000-000000000007',
  teamB: 'fa000000-0000-4000-8000-000000000008',
  seasonTeamA: 'fa000000-0000-4000-8000-000000000009',
  seasonTeamB: 'fa000000-0000-4000-8000-000000000010',
  playerA: 'fa000000-0000-4000-8000-000000000011',
  playerB: 'fa000000-0000-4000-8000-000000000012',
  membershipA: 'fa000000-0000-4000-8000-000000000013',
  membershipB: 'fa000000-0000-4000-8000-000000000014',
  configurationVersion: 'fa000000-0000-4000-8000-000000000015',
  game: 'fa000000-0000-4000-8000-000000000016',
  profile: 'fa000000-0000-4000-8000-000000000017',
  audit: 'fa000000-0000-4000-8000-000000000018',
  session: 'fa000000-0000-4000-8000-000000000019',
  workingRevision: 'fa000000-0000-4000-8000-000000000020',
  media: 'fa000000-0000-4000-8000-000000000021',
  initialPossession: 'fa000000-0000-4000-8000-000000000022',
  switchedPossession: 'fa000000-0000-4000-8000-000000000023',
  occurrence: 'fa000000-0000-4000-8000-000000000024',
  initialBasis: 'fa000000-0000-4000-8000-000000000025'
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

function switchingProfile() {
  const profile = statkeeperProfileFixture();
  return {
    ...profile,
    captureActions: profile.captureActions.map((action) =>
      action.actionKey === 'made_two'
        ? {...action, possessionEffect: 'switch' as const}
        : action
    )
  };
}

describeWithDatabase('PostgreSQL Statkeeper occurrence capture and possession control', () => {
  let pool: Pool;

  beforeAll(() => {
    pool = createPostgresPool(connectionString!);
  });

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    await pool.query(`
      truncate table
        statkeeper_possession_sequences,
        statkeeper_statistical_event_contributions,
        statkeeper_statistical_event_assignments,
        statkeeper_statistical_events,
        statkeeper_occurrence_revisions,
        statkeeper_capture_session_coverage,
        statkeeper_event_ledger_participants,
        statkeeper_event_ledger_heads,
        statkeeper_capture_sessions,
        game_media,
        league_statkeeping_profile_versions,
        league_statkeeper_assignments,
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
       values ($1, 'Courtside', 'Europe/Paris', 'fr')`,
      [ids.league]
    );
    await pool.query(
      `insert into user_accounts (id, display_name)
       values ($1, 'Administrator'), ($2, 'Statkeeper')`,
      [ids.adminAccount, ids.statkeeperAccount]
    );
    await pool.query(
      `insert into league_admin_assignments (id, league_id, user_account_id)
       values ($1, $2, $3)`,
      [ids.adminAssignment, ids.league, ids.adminAccount]
    );
    await pool.query(
      `insert into league_statkeeper_assignments
        (id, league_id, user_account_id, assigned_by_account_id, assigned_at)
       values ($1, $2, $3, $4, '2026-08-30T12:00:00Z')`,
      [ids.statkeeperAssignment, ids.league, ids.statkeeperAccount, ids.adminAccount]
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
       values ($1, $3, 'Avery'), ($2, $3, 'Jordan')`,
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
               '2026-08-30T18:00:00Z', '2026-08-30T18:05:00Z',
               '2026-08-30T18:05:00Z', '2026-08-30T20:00:00Z',
               80, 70, $3, $5)`,
      [ids.game, ids.season, ids.seasonTeamA, ids.seasonTeamB, ids.configurationVersion]
    );

    const preflightStore = new PostgresStatkeeperPreflightStore(pool);
    const profileIds = [ids.profile, ids.audit];
    await createStatkeeperProfileActivationService(preflightStore, {
      now: () => new Date('2026-08-30T20:01:00Z'),
      newId: () => profileIds.shift()!
    })({
      type: 'activate_statkeeper_profile',
      commandId: 'fb000000-0000-4000-8000-000000000001',
      actorAccountId: ids.adminAccount,
      leagueId: ids.league,
      expectedCurrentProfileVersionId: null,
      definition: switchingProfile()
    });
    const sessionIds = [ids.session, ids.workingRevision, ids.media];
    await createStatkeeperSessionStartService(preflightStore, {
      now: () => new Date('2026-08-30T20:02:00Z'),
      newId: () => sessionIds.shift()!
    })({
      type: 'start_statkeeper_session',
      commandId: 'fb000000-0000-4000-8000-000000000002',
      actorAccountId: ids.adminAccount,
      gameId: ids.game,
      youtubeMedia: {kind: 'provider_asset_id', value: 'capture_fixture'},
      didNotPlayRosterMembershipIds: []
    });
    const possessionIds = [ids.initialPossession, ids.initialBasis];
    await createStatkeeperPossessionService(new PostgresStatkeeperPossessionStore(pool), {
      now: () => new Date('2026-08-30T20:03:00Z'), newId: () => possessionIds.shift()!
    })(possessionCommand({expectedLedgerVersion: 1, change: {kind: 'set_current', seasonTeamId: ids.seasonTeamA, mediaOffsetMs: 0}}));
  });

  function possessionCommand(overrides: Partial<SetStatkeeperPossessionCommand> = {}): SetStatkeeperPossessionCommand {
    return {
      type: 'set_statkeeper_possession', commandId: randomUUID(), actorAccountId: ids.statkeeperAccount,
      captureSessionId: ids.session, expectedLedgerVersion: 2,
      change: {kind: 'set_current', seasonTeamId: ids.seasonTeamB, mediaOffsetMs: 30_000}, ...overrides
    };
  }

  function possessionService() {
    return createStatkeeperPossessionService(new PostgresStatkeeperPossessionStore(pool), {
      now: () => new Date('2026-08-30T20:05:00Z')
    });
  }

  async function bases() {
    return (await pool.query<{
      id: string; previous_basis_id: string | null; ledger_version: string; operation: string;
      sequences: StatkeeperPossessionSequence[]; created_by_account_id: string; reason: string | null;
    }>('select * from statkeeper_possession_bases order by ledger_version')).rows;
  }

  async function state() {
    return (await pool.query(`select head.ledger_version, session.lifecycle_status, session.progress_version,
      (select count(*)::int from statkeeper_possession_bases) as basis_count,
      (select count(*)::int from command_receipts) as receipt_count,
      (select count(*)::int from statkeeper_occurrence_revisions) as occurrence_count
      from statkeeper_capture_sessions session join statkeeper_event_ledger_heads head
        on head.capture_session_id = session.id`)).rows[0];
  }

  function command(commandId: string, occurrenceId = ids.occurrence) {
    return {
      type: 'record_statkeeper_occurrence' as const,
      commandId,
      actorAccountId: ids.statkeeperAccount,
      captureSessionId: ids.session,
      expectedLedgerVersion: 2,
      occurrenceId,
      actionKey: 'made_two',
      evidenceTimestampMs: 42_000,
      evidenceWindow: {startMs: 41_000, endMs: 43_000},
      period: {kind: 'regulation' as const, ordinal: 1},
      clock: {state: 'exact' as const, remainingMs: 558_000},
      participantSelections: [{roleKey: 'shooter', playerId: ids.playerA}],
      operatorNote: 'Panier près du cercle'
    };
  }

  function service() {
    return createStatkeeperOccurrenceRecordService(
      new PostgresStatkeeperOccurrenceStore(pool),
      {
        now: () => new Date('2026-08-30T20:04:00Z'),
        newId: () => ids.switchedPossession
      }
    );
  }

  function correctionService(dependencies: {now?: () => Date; newId?: () => string} = {}) {
    return createStatkeeperOccurrenceCorrectionService(
      new PostgresStatkeeperOccurrenceCorrectionStore(pool),
      {now: () => new Date('2026-08-30T20:05:00Z'), ...dependencies}
    );
  }

  function correctionCommand(
    operation: 'revise_statkeeper_occurrence' | 'void_statkeeper_occurrence',
    previousRevisionId: string,
    overrides: Partial<CorrectStatkeeperOccurrenceCommand> = {}
  ): CorrectStatkeeperOccurrenceCommand {
    const base = {
      type: operation, commandId: randomUUID(), actorAccountId: ids.statkeeperAccount,
      captureSessionId: ids.session, occurrenceId: ids.occurrence,
      expectedOccurrenceRevisionId: previousRevisionId, expectedLedgerVersion: 3,
      reason: 'Correction vidéo'
    } as const;
    return operation === 'revise_statkeeper_occurrence'
      ? {...base, type: operation, replacement: {
          actionKey: 'made_two', evidenceTimestampMs: 45_000,
          evidenceWindow: {startMs: 44_000, endMs: 46_000},
          period: {kind: 'regulation', ordinal: 1}, clock: {state: 'exact', remainingMs: 555_000},
          participantSelections: [{roleKey: 'shooter', playerId: ids.playerA}],
          operatorNote: 'Horodatage corrigé'
        }, ...overrides} as CorrectStatkeeperOccurrenceCommand
      : {...base, type: operation, ...overrides} as CorrectStatkeeperOccurrenceCommand;
  }

  it('atomically expands an authorized action, records its ledger facts, and switches possession', async () => {
    const record = service();
    const submitted = command('fb000000-0000-4000-8000-000000000003');
    const accepted = await record(submitted);

    expect(accepted).toMatchObject({
      receiptReused: false,
      occurrenceReused: false,
      operation: 'record_statkeeper_occurrence',
      captureSessionId: ids.session,
      occurrenceId: ids.occurrence,
      ledgerVersion: 3,
      lifecycleStatus: 'capturing',
      possessionEffect: 'switch',
      possessionTransition: {
        sequenceId: ids.switchedPossession,
        fromSeasonTeamId: ids.seasonTeamA,
        toSeasonTeamId: ids.seasonTeamB,
        atMediaOffsetMs: 42_000
      },
      possessionPromptRequired: false
    });
    await expect(record(submitted)).resolves.toEqual({...accepted, receiptReused: true});

    const sameOccurrence = await record({
      ...submitted,
      commandId: 'fb000000-0000-4000-8000-000000000004',
      expectedLedgerVersion: 3
    });
    expect(sameOccurrence).toEqual({...accepted, occurrenceReused: true});
    await expect(record({
      ...submitted,
      commandId: 'fb000000-0000-4000-8000-000000000005',
      expectedLedgerVersion: 3,
      operatorNote: 'Different content'
    })).rejects.toMatchObject({
      report: {violatedRule: 'statkeeper.occurrence.identity'}
    });

    const persisted = await pool.query<{
      ledger_version: string;
      capture_action_key: string;
      source: string;
      verification_state: string;
      disposition: string;
      event_count: number;
      contribution_count: number;
      closed_count: number;
      open_team_id: string;
      automatic_cause: string;
      record_receipt_count: number;
    }>(
      `select head.ledger_version,
              occurrence.capture_action_key,
              occurrence.source,
              occurrence.verification_state,
              occurrence.disposition,
              (select count(*)::int from statkeeper_statistical_events) as event_count,
              (select count(*)::int from statkeeper_statistical_event_contributions) as contribution_count,
              (select count(*)::int from jsonb_array_elements(basis.sequences) s
                where s->>'endMediaOffsetMs' = '42000') as closed_count,
              (select s->>'possessingSeasonTeamId' from jsonb_array_elements(basis.sequences) s
                where s->>'endMediaOffsetMs' is null) as open_team_id,
              (select s->>'causingOccurrenceId' from jsonb_array_elements(basis.sequences) s
                where s->>'transitionKind' = 'automatic') as automatic_cause,
              (select count(*)::int from command_receipts
                where command_type = 'statkeeper.occurrence_recorded') as record_receipt_count
         from statkeeper_occurrence_revisions occurrence
         join statkeeper_event_ledger_heads head
           on head.capture_session_id = occurrence.capture_session_id
         join statkeeper_possession_bases basis
           on basis.capture_session_id = head.capture_session_id and basis.ledger_version = head.ledger_version`
    );
    expect(persisted.rows[0]).toMatchObject({
      ledger_version: '3',
      capture_action_key: 'made_two',
      source: 'human',
      verification_state: 'recorded',
      disposition: 'active',
      event_count: 1,
      contribution_count: 1,
      closed_count: 1,
      open_team_id: ids.seasonTeamB,
      automatic_cause: ids.occurrence,
      record_receipt_count: 2
    });
  });

  it('rejects revoked authority and stale writes without partial ledger or possession mutation', async () => {
    await pool.query(
      `update league_statkeeper_assignments
          set revoked_by_account_id = $2,
              revoked_at = '2026-08-30T20:03:30Z'
        where id = $1`,
      [ids.statkeeperAssignment, ids.adminAccount]
    );
    await expect(service()(command('fb000000-0000-4000-8000-000000000011')))
      .rejects.toMatchObject({
        report: {
          violatedRule: 'authorization.statkeeper_or_league_admin_required',
          authoritativeStatePreserved: true
        }
      });
    expect((await pool.query('select ledger_version from statkeeper_event_ledger_heads')).rows[0].ledger_version)
      .toBe('2');
    expect((await pool.query('select count(*)::int as count from statkeeper_occurrence_revisions')).rows[0].count)
      .toBe(0);

    const adminCommand = {
      ...command('fb000000-0000-4000-8000-000000000012'),
      actorAccountId: ids.adminAccount
    };
    await service()(adminCommand);
    await expect(service()({
      ...adminCommand,
      commandId: 'fb000000-0000-4000-8000-000000000013',
      occurrenceId: 'fa000000-0000-4000-8000-000000000099',
      participantSelections: [{roleKey: 'shooter', playerId: ids.playerB}]
    })).rejects.toMatchObject({
      report: {violatedRule: 'statkeeper.ledger.stale_version'}
    });
    expect((await pool.query('select ledger_version from statkeeper_event_ledger_heads')).rows[0].ledger_version)
      .toBe('3');
    expect((await pool.query('select count(*)::int as count from statkeeper_occurrence_revisions')).rows[0].count)
      .toBe(1);
    expect((await pool.query(`select count(*)::int as count from command_receipts
      where command_type = 'statkeeper.occurrence_recorded'`)).rows[0].count).toBe(1);
  });

  it('returns a verified session to review when recording new material history', async () => {
    await pool.query(
      `update statkeeper_capture_sessions
          set lifecycle_status = 'verified', updated_at = '2026-08-30T20:03:30Z'
        where id = $1`,
      [ids.session]
    );
    const accepted = await service()({
      ...command('fb000000-0000-4000-8000-000000000021'),
      actorAccountId: ids.adminAccount
    });
    expect(accepted.lifecycleStatus).toBe('in_review');
    expect((await pool.query('select lifecycle_status from statkeeper_capture_sessions')).rows[0].lifecycle_status)
      .toBe('in_review');
  });

  it('establishes initial possession, then manually switches with an immutable prior basis and receipt', async () => {
    const before = await bases();
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({id: ids.initialBasis, previous_basis_id: null, ledger_version: '2', operation: 'manual_set'});
    expect(before[0].sequences).toMatchObject([{sequenceId: ids.initialPossession, endMediaOffsetMs: null, startMediaOffsetMs: 0}]);
    const submitted = possessionCommand({reason: '  Changement manuel  '});
    const set = possessionService();
    const accepted = await set(submitted);
    expect(accepted).toMatchObject({previousBasisId: ids.initialBasis, ledgerVersion: 3, reviewInvalidated: true,
      lifecycleStatus: 'capturing', openSequence: {possessingSeasonTeamId: ids.seasonTeamB, startMediaOffsetMs: 30_000, transitionKind: 'manual'}});
    const history = await bases();
    expect(history[0]).toEqual(before[0]);
    expect(history[1]).toMatchObject({previous_basis_id: ids.initialBasis, created_by_account_id: ids.statkeeperAccount, reason: 'Changement manuel'});
    expect(history[1].sequences[0]).toMatchObject({sequenceId: ids.initialPossession, endMediaOffsetMs: 30_000, endingReasonKey: 'manual_switch'});
    expect(accepted.basisHash).toBe(possessionBasisHash(history[1].sequences));
    const after = await state();
    await expect(set(submitted)).resolves.toEqual({...accepted, receiptReused: true});
    await expect(set({...submitted, reason: 'Different content'})).rejects.toMatchObject({report: {violatedRule: 'command.idempotency'}});
    expect(await state()).toEqual(after);
    expect(after).toMatchObject({occurrence_count: 0, progress_version: '0'});
  });

  it('lets capture consume manually switched possession through the same working basis', async () => {
    await possessionService()(possessionCommand());
    const record = createStatkeeperOccurrenceRecordService(new PostgresStatkeeperOccurrenceStore(pool), {
      now: () => new Date('2026-08-30T20:06:00Z')
    });
    const accepted = await record({...command(randomUUID()), expectedLedgerVersion: 3,
      participantSelections: [{roleKey: 'shooter', playerId: ids.playerB}]});
    expect(accepted).toMatchObject({ledgerVersion: 4, possessionTransition: {fromSeasonTeamId: ids.seasonTeamB, toSeasonTeamId: ids.seasonTeamA}});
    const history = await bases();
    expect(history.map((basis) => basis.operation)).toEqual(['manual_set', 'manual_set', 'automatic_switch']);
    expect(history[2].sequences).toHaveLength(3);
  });

  it('reverses an automatic switch explicitly without rewriting events, old bases, or original retries', async () => {
    const original = (await bases())[0];
    const submitted = command(randomUUID());
    const recorded = await service()(submitted);
    const prior = await bases();
    const eventsBefore = (await pool.query('select * from statkeeper_occurrence_revisions')).rows;
    const corrected = await possessionService()(possessionCommand({expectedLedgerVersion: 3,
      change: {kind: 'replace_basis', mediaOffsetMs: 42_000, sequences: original.sequences}, reason: 'Annuler le changement automatique'}));
    const after = await bases();
    expect(after.slice(0, 2)).toEqual(prior);
    expect(after[2]).toMatchObject({operation: 'manual_correction', previous_basis_id: prior[1].id});
    expect(corrected).toMatchObject({ledgerVersion: 4, openSequence: {sequenceId: ids.initialPossession, possessingSeasonTeamId: ids.seasonTeamA}});
    expect(corrected.basisHash).not.toBe(possessionBasisHash(prior[1].sequences));
    expect((await pool.query('select * from statkeeper_occurrence_revisions')).rows).toEqual(eventsBefore);
    await expect(service()(submitted)).resolves.toEqual({...recorded, receiptReused: true});
    await expect(service()({...submitted, commandId: randomUUID(), expectedLedgerVersion: 4}))
      .resolves.toEqual({...recorded, occurrenceReused: true});
    expect((await state()).ledger_version).toBe('4');
    expect(await bases()).toEqual(after);
  });

  it('accepts a historical interval correction even when current possession is unchanged', async () => {
    await service()(command(randomUUID()));
    const prior = (await bases())[1];
    const replacement = prior.sequences.map((sequence) => sequence.sequenceId === ids.initialPossession
      ? {...sequence, startMediaOffsetMs: 1_000} : sequence);
    const corrected = await possessionService()(possessionCommand({expectedLedgerVersion: 3,
      change: {kind: 'replace_basis', mediaOffsetMs: 1_000, sequences: replacement}}));
    expect(corrected.ledgerVersion).toBe(4);
    expect(corrected.openSequence).toEqual(prior.sequences[1]);
    expect(corrected.basisHash).not.toBe(possessionBasisHash(prior.sequences));
    expect((await bases())[1]).toEqual(prior);
  });

  it('can explicitly restore unknown possession without deleting the earlier history', async () => {
    const accepted = await possessionService()(possessionCommand({change: {kind: 'replace_basis', mediaOffsetMs: 0, sequences: []}}));
    expect(accepted.openSequence).toBeNull();
    expect(await bases()).toHaveLength(2);
    expect((await bases())[1].sequences).toEqual([]);
    const restored = await possessionService()(possessionCommand({expectedLedgerVersion: 3,
      change: {kind: 'set_current', seasonTeamId: ids.seasonTeamB, mediaOffsetMs: 10_000}}));
    expect(restored.ledgerVersion).toBe(4);
  });

  it('invalidates verified review without changing playback progress', async () => {
    await pool.query(`update statkeeper_capture_sessions set lifecycle_status = 'verified', updated_at = '2026-08-30T20:04:00Z'`);
    const before = await state();
    const accepted = await possessionService()(possessionCommand());
    expect(accepted).toMatchObject({lifecycleStatus: 'in_review', reviewInvalidated: true});
    expect(await state()).toMatchObject({lifecycle_status: 'in_review', ledger_version: '3', progress_version: before.progress_version});
  });

  it.each(['published', 'abandoned'])('rejects possession changes in terminal %s sessions', async (status) => {
    await pool.query(`update statkeeper_capture_sessions set lifecycle_status = $1, updated_at = '2026-08-30T20:04:00Z'`, [status]);
    const before = await state();
    await expect(possessionService()(possessionCommand())).rejects.toMatchObject({report: {violatedRule: 'statkeeper.session.editable_state'}});
    expect(await state()).toEqual(before);
  });

  it('rejects revoked authority while acknowledging prior acceptance on an identical retry', async () => {
    const submitted = possessionCommand();
    const accepted = await possessionService()(submitted);
    await pool.query(`update league_statkeeper_assignments set revoked_by_account_id = $1, revoked_at = '2026-08-30T20:06:00Z'
      where id = $2`, [ids.adminAccount, ids.statkeeperAssignment]);
    const before = await state();
    await expect(possessionService()(possessionCommand({expectedLedgerVersion: 3})))
      .rejects.toMatchObject({report: {violatedRule: 'authorization.statkeeper_or_league_admin_required'}});
    await expect(possessionService()(submitted)).resolves.toEqual({...accepted, receiptReused: true});
    expect(await state()).toEqual(before);
  });

  it('rejects no-ops, stale versions, invalid teams and offsets without accepting a receipt', async () => {
    const before = await state();
    for (const [overrides, rule] of [
      [{change: {kind: 'set_current', seasonTeamId: ids.seasonTeamA, mediaOffsetMs: 1}}, 'statkeeper.possession.no_change'],
      [{expectedLedgerVersion: 1}, 'statkeeper.ledger.stale_version'],
      [{change: {kind: 'set_current', seasonTeamId: ids.teamA, mediaOffsetMs: 1}}, 'statkeeper.possession.team'],
      [{change: {kind: 'set_current', seasonTeamId: ids.seasonTeamB, mediaOffsetMs: -1}}, 'statkeeper.possession.offset'],
      [{change: {kind: 'replace_basis', mediaOffsetMs: 0, sequences: (await bases())[0].sequences}}, 'statkeeper.possession.no_change']
    ] as const) {
      await expect(possessionService()(possessionCommand(overrides))).rejects.toMatchObject({report: {violatedRule: rule, authoritativeStatePreserved: true}});
      expect(await state()).toEqual(before);
    }
  });

  it('serializes racing possession writes so only one advances the expected ledger', async () => {
    const outcomes = await Promise.allSettled([possessionService()(possessionCommand()), possessionService()(possessionCommand())]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.find((outcome) => outcome.status === 'rejected')).toMatchObject({reason: {report: {violatedRule: 'statkeeper.ledger.stale_version'}}});
    expect(await state()).toMatchObject({ledger_version: '3', basis_count: 2});
  });

  it('rolls back ledger and session state if appending the basis fails', async () => {
    const before = await state();
    const generated = [randomUUID(), ids.initialBasis]; // The basis primary key intentionally collides.
    const set = createStatkeeperPossessionService(new PostgresStatkeeperPossessionStore(pool), {
      now: () => new Date('2026-08-30T20:05:00Z'), newId: () => generated.shift()!
    });
    await expect(set(possessionCommand())).rejects.toMatchObject({code: '23505'});
    expect(await state()).toEqual(before);
  });

  it('enforces immutable basis history, freezes legacy rows, and denies browser table access', async () => {
    const before = await bases();
    await expect(pool.query(`update statkeeper_possession_bases set sequences = '[]'`)).rejects.toThrow();
    await expect(pool.query('delete from statkeeper_possession_bases')).rejects.toThrow();
    await expect(pool.query(`insert into statkeeper_possession_sequences
      (id, capture_session_id, working_revision_id, possessing_season_team_id, start_media_offset_ms,
       started_by_transition_kind, created_by_account_id, created_at)
      values ($1,$2,$3,$4,0,'manual',$5,now())`,
    [randomUUID(), ids.session, ids.workingRevision, ids.seasonTeamA, ids.adminAccount])).rejects.toThrow();
    const access = await pool.query(`select relrowsecurity as rls,
      has_table_privilege('anon', oid, 'SELECT,INSERT,UPDATE,DELETE') as anon_access,
      has_table_privilege('authenticated', oid, 'SELECT,INSERT,UPDATE,DELETE') as member_access
      from pg_class where relname = 'statkeeper_possession_bases'`);
    expect(access.rows[0]).toEqual({rls: true, anon_access: false, member_access: false});
    expect(await bases()).toEqual(before);
  });

  it('rejects malformed basis inserts even when a caller bypasses the service', async () => {
    const original = (await bases())[0].sequences[0];
    const invalid = [
      [original, {...original, sequenceId: randomUUID()}],
      [{...original, endMediaOffsetMs: 100}, {...original, sequenceId: randomUUID(), startMediaOffsetMs: 99}],
      [{...original, possessingSeasonTeamId: ids.teamA}],
      [{...original, transitionKind: 'automatic', causingOccurrenceId: ids.occurrence, causingOccurrenceRevisionId: randomUUID()}],
      [{...original, endMediaOffsetMs: 0.5}],
      [{...original, startMediaOffsetMs: null}]
    ];
    const before = await state();
    for (const sequences of invalid) {
      const client = await pool.connect();
      try {
        await client.query('begin');
        await client.query(`update statkeeper_event_ledger_heads set ledger_version = ledger_version + 1, updated_at = '2026-08-30T20:05:00Z'`);
        await expect(client.query(`insert into statkeeper_possession_bases
          (id, capture_session_id, working_revision_id, ledger_version, previous_basis_id, sequences,
           operation, created_by_account_id, created_at, change_media_offset_ms)
          values ($1,$2,$3,3,$4,$5::jsonb,'manual_correction',$6,'2026-08-30T20:05:00Z',0)`,
        [randomUUID(), ids.session, ids.workingRevision, ids.initialBasis, JSON.stringify(sequences), ids.adminAccount])).rejects.toThrow();
      } finally { await client.query('rollback'); client.release(); }
    }
    expect(await state()).toEqual(before);
  });

  it('backfills a populated legacy timeline without fabricating prior versions or losing automatic causes', async () => {
    await service()(command(randomUUID()));
    const current = (await bases())[1];
    const migration = await readFile(new URL('../../supabase/migrations/20260903130000_statkeeper_possession_bases.sql', import.meta.url), 'utf8');
    const client = await pool.connect();
    try {
      // Reconstruct the previous schema only inside this rolled-back migration test.
      await client.query('begin');
      await client.query('drop trigger statkeeper_possession_sequences_archived on statkeeper_possession_sequences');
      for (const sequence of current.sequences) {
        await client.query(`insert into statkeeper_possession_sequences
          (id, capture_session_id, working_revision_id, possessing_season_team_id, start_media_offset_ms,
           end_media_offset_ms, ending_reason_key, started_by_transition_kind, causing_occurrence_id,
           causing_occurrence_revision_id, created_by_account_id, created_at)
          values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'2026-08-30T20:04:00Z')`,
        [sequence.sequenceId, ids.session, ids.workingRevision, sequence.possessingSeasonTeamId,
          sequence.startMediaOffsetMs, sequence.endMediaOffsetMs, sequence.endingReasonKey,
          sequence.transitionKind, sequence.causingOccurrenceId, sequence.causingOccurrenceRevisionId, ids.statkeeperAccount]);
      }
      await client.query('drop table statkeeper_possession_bases');
      await client.query('drop function enforce_statkeeper_possession_basis()');
      await client.query(migration);
      const migrated = (await client.query('select * from statkeeper_possession_bases')).rows;
      expect(migrated).toHaveLength(1);
      expect(migrated[0]).toMatchObject({operation: 'migration', ledger_version: '3', previous_basis_id: null, change_media_offset_ms: null,
        sequences: current.sequences});
      expect((await client.query('select count(*)::int as count from statkeeper_possession_sequences')).rows[0].count).toBe(2);
      expect((await client.query('select count(*)::int as count from statkeeper_occurrence_revisions')).rows[0].count).toBe(1);
    } finally { await client.query('rollback'); client.release(); }
    expect((await bases())[1]).toEqual(current);
  });

  it('revises through immutable lineage and deterministically replaces the latest automatic possession effect', async () => {
    const original = await service()(command(randomUUID()));
    const originalRows = (await pool.query('select * from statkeeper_occurrence_revisions order by revision_number')).rows;
    const priorBases = await bases();
    const submitted = correctionCommand('revise_statkeeper_occurrence', original.occurrenceRevisionId);
    const revise = correctionService();
    const accepted = await revise(submitted);
    expect(accepted).toMatchObject({receiptReused: false, operation: 'revise_statkeeper_occurrence',
      previousOccurrenceRevisionId: original.occurrenceRevisionId, revisionNumber: 2,
      disposition: 'active', ledgerVersion: 4, lifecycleStatus: 'capturing',
      possessionChanged: true, reviewInvalidated: true});
    expect(accepted.occurrenceRevisionId).not.toBe(original.occurrenceRevisionId);
    expect(accepted.eventIds).toHaveLength(1);
    const revisions = (await pool.query(`select revision_number, previous_occurrence_revision_id,
      disposition, verification_state, correction_reason, canonical_payload::jsonb as payload
      from statkeeper_occurrence_revisions order by revision_number`)).rows;
    expect(revisions).toHaveLength(2);
    expect((await pool.query('select * from statkeeper_occurrence_revisions where revision_number = 1')).rows[0])
      .toEqual(originalRows[0]);
    expect(revisions[1]).toMatchObject({revision_number: 2, previous_occurrence_revision_id: original.occurrenceRevisionId,
      disposition: 'active', verification_state: 'recorded', correction_reason: 'Correction vidéo'});
    expect(revisions[1].payload).toMatchObject({previous_occurrence_revision_id: original.occurrenceRevisionId,
      correction_reason: 'Correction vidéo', revision_number: 2, evidence_timestamp_ms: 45_000});
    const history = await bases();
    expect(history.slice(0, 2)).toEqual(priorBases);
    expect(history[2]).toMatchObject({operation: 'occurrence_correction', previous_basis_id: priorBases[1].id});
    expect(history[2].sequences).toHaveLength(2);
    expect(history[2].sequences[1]).toMatchObject({startMediaOffsetMs: 45_000,
      causingOccurrenceRevisionId: accepted.occurrenceRevisionId});
    expect(history[2].sequences.some((sequence) => sequence.causingOccurrenceRevisionId === original.occurrenceRevisionId)).toBe(false);
    const after = await state();
    await expect(revise(submitted)).resolves.toEqual({...accepted, receiptReused: true});
    await expect(revise({...submitted, reason: 'Autre raison'})).rejects.toMatchObject({report: {violatedRule: 'command.idempotency'}});
    await expect(service()({...command(randomUUID()), expectedLedgerVersion: 4}))
      .rejects.toMatchObject({report: {violatedRule: 'statkeeper.occurrence.identity'}});
    expect(await state()).toEqual(after);
    expect((await pool.query(`select count(*)::int as count from audit_records
      where action = 'statkeeper.occurrence_revised'`)).rows[0].count).toBe(1);
  });

  it('voids by appending a zero-event replacement revision and reverses an unconsumed automatic switch', async () => {
    const original = await service()(command(randomUUID()));
    const priorEvents = (await pool.query('select * from statkeeper_statistical_events')).rows;
    const priorBases = await bases();
    const submitted = correctionCommand('void_statkeeper_occurrence', original.occurrenceRevisionId, {reason: '  Mauvaise saisie  '});
    const accepted = await correctionService()(submitted);
    expect(accepted).toMatchObject({operation: 'void_statkeeper_occurrence', revisionNumber: 2,
      disposition: 'void', eventIds: [], ledgerVersion: 4, possessionChanged: true});
    expect((await pool.query('select * from statkeeper_statistical_events')).rows).toEqual(priorEvents);
    const revisions = (await pool.query(`select revision_number, disposition, correction_reason,
      canonical_payload::jsonb as payload from statkeeper_occurrence_revisions order by revision_number`)).rows;
    expect(revisions).toHaveLength(2);
    expect(revisions[1]).toMatchObject({revision_number: 2, disposition: 'void', correction_reason: 'Mauvaise saisie'});
    expect(revisions[1].payload).toMatchObject({events: [], disposition: 'void',
      previous_occurrence_revision_id: original.occurrenceRevisionId});
    await expect(pool.query(`insert into statkeeper_statistical_events
      (id, occurrence_revision_id, capture_session_id, emission_ordinal, event_key, outcome_key,
       season_team_id, content_hash)
      select $1, $2, capture_session_id, emission_ordinal, event_key, outcome_key, season_team_id, content_hash
        from statkeeper_statistical_events where occurrence_revision_id = $3`,
    [randomUUID(), accepted.occurrenceRevisionId, original.occurrenceRevisionId]))
      .rejects.toThrow(/Void occurrence revisions/);
    const history = await bases();
    expect(history.slice(0, 2)).toEqual(priorBases);
    expect(history[2].sequences).toEqual(priorBases[0].sequences);
    expect(await state()).toMatchObject({ledger_version: '4', occurrence_count: 2, progress_version: '0'});
  });

  it('requires explicit possession correction when later occurrence history depends on an automatic switch', async () => {
    const first = await service()(command(randomUUID()));
    const second = createStatkeeperOccurrenceRecordService(new PostgresStatkeeperOccurrenceStore(pool), {
      now: () => new Date('2026-08-30T20:05:00Z')
    });
    await second({...command(randomUUID(), 'fa000000-0000-4000-8000-000000000044'),
      expectedLedgerVersion: 3, actionKey: 'missed_two', evidenceTimestampMs: 43_000,
      participantSelections: [{roleKey: 'shooter', playerId: ids.playerB}]});
    const before = await state();
    await expect(correctionService()(correctionCommand('void_statkeeper_occurrence', first.occurrenceRevisionId,
      {expectedLedgerVersion: 4}))).rejects.toMatchObject({report: {
        violatedRule: 'statkeeper.possession.review_conflict', authoritativeStatePreserved: true,
        currentLedgerVersion: 4
      }});
    expect(await state()).toEqual(before);
  });

  it('does not introduce an automatic switch behind a later occurrence', async () => {
    const record = createStatkeeperOccurrenceRecordService(new PostgresStatkeeperOccurrenceStore(pool), {
      now: () => new Date('2026-08-30T20:04:00Z')
    });
    const first = await record({...command(randomUUID()), actionKey: 'missed_two',
      participantSelections: [{roleKey: 'shooter', playerId: ids.playerA}]});
    await record({...command(randomUUID(), 'fa000000-0000-4000-8000-000000000045'),
      expectedLedgerVersion: 3, actionKey: 'missed_two', evidenceTimestampMs: 44_000,
      evidenceWindow: null});
    await expect(correctionService()(correctionCommand('revise_statkeeper_occurrence', first.occurrenceRevisionId,
      {expectedLedgerVersion: 4}))).rejects.toMatchObject({report: {violatedRule: 'statkeeper.possession.review_conflict'}});
  });

  it('voids without changing possession after an explicit manual correction has already taken ownership', async () => {
    const original = await service()(command(randomUUID()));
    const base = (await bases())[0];
    await possessionService()(possessionCommand({expectedLedgerVersion: 3,
      change: {kind: 'replace_basis', mediaOffsetMs: 42_000, sequences: base.sequences}}));
    const priorBases = await bases();
    const accepted = await correctionService()(correctionCommand('void_statkeeper_occurrence', original.occurrenceRevisionId,
      {expectedLedgerVersion: 4}));
    expect(accepted).toMatchObject({ledgerVersion: 5, disposition: 'void', possessionChanged: false, possessionBasisId: null});
    expect(await bases()).toEqual(priorBases);
  });

  it('reactivates a void occurrence only through a new complete active revision', async () => {
    const original = await service()(command(randomUUID()));
    const voided = await correctionService()(correctionCommand('void_statkeeper_occurrence', original.occurrenceRevisionId));
    await expect(correctionService()(correctionCommand('void_statkeeper_occurrence', voided.occurrenceRevisionId,
      {expectedLedgerVersion: 4}))).rejects.toMatchObject({report: {violatedRule: 'statkeeper.occurrence.no_change'}});
    const revised = await correctionService()(correctionCommand('revise_statkeeper_occurrence', voided.occurrenceRevisionId,
      {expectedLedgerVersion: 4, replacement: {
        actionKey: 'made_two', evidenceTimestampMs: 45_000, evidenceWindow: null,
        period: {kind: 'regulation', ordinal: 1}, clock: {state: 'exact', remainingMs: 555_000},
        participantSelections: [{roleKey: 'shooter', playerId: ids.playerA}], operatorNote: null
      }}));
    expect(revised).toMatchObject({revisionNumber: 3, disposition: 'active', ledgerVersion: 5, possessionChanged: true});
    expect((await pool.query('select disposition from statkeeper_occurrence_revisions order by revision_number')).rows)
      .toEqual([{disposition: 'active'}, {disposition: 'void'}, {disposition: 'active'}]);
  });

  it('rejects alternate-path revision branches at the PostgreSQL boundary', async () => {
    const original = await service()(command(randomUUID()));
    await correctionService()(correctionCommand('void_statkeeper_occurrence', original.occurrenceRevisionId));
    await expect(pool.query(`insert into statkeeper_occurrence_revisions
      (occurrence_revision_id, capture_session_id, occurrence_id, revision_number,
       previous_occurrence_revision_id, correction_reason, game_id, profile_version_id, media_id,
       source, verification_state, disposition, canonical_payload, content_hash, recorded_by_account_id,
       accepted_ledger_version, capture_action_key, capture_input_hash, working_revision_id,
       accepted_lifecycle_status, created_at)
      select $1, capture_session_id, occurrence_id, 2, $2, 'branch', game_id, profile_version_id, media_id,
        source, verification_state, disposition, canonical_payload, content_hash, recorded_by_account_id,
        4, capture_action_key, capture_input_hash, working_revision_id, accepted_lifecycle_status,
        '2026-08-30T20:06:00Z'
      from statkeeper_occurrence_revisions where revision_number = 1`,
    [randomUUID(), original.occurrenceRevisionId])).rejects.toThrow(/latest immutable revision/);
    expect((await pool.query('select count(*)::int as count from statkeeper_occurrence_revisions')).rows[0].count).toBe(2);
  });

  it('returns verified corrections to review and rejects direct published or abandoned correction', async () => {
    const original = await service()(command(randomUUID()));
    await pool.query(`update statkeeper_capture_sessions set lifecycle_status = 'verified', updated_at = '2026-08-30T20:04:30Z'`);
    const accepted = await correctionService()(correctionCommand('void_statkeeper_occurrence', original.occurrenceRevisionId));
    expect(accepted.lifecycleStatus).toBe('in_review');
    for (const status of ['published', 'abandoned']) {
      await pool.query(`update statkeeper_capture_sessions set lifecycle_status = $1, updated_at = '2026-08-30T20:06:00Z'`, [status]);
      await expect(correctionService()(correctionCommand('revise_statkeeper_occurrence', accepted.occurrenceRevisionId,
        {expectedLedgerVersion: 4}))).rejects.toMatchObject({report: {violatedRule: 'statkeeper.session.correction_state'}});
    }
  });

  it('rejects revoked authority, stale ledger/current revision, no-op revise and repeated void without mutation', async () => {
    const original = await service()(command(randomUUID()));
    const before = await state();
    await expect(correctionService()(correctionCommand('revise_statkeeper_occurrence', original.occurrenceRevisionId,
      {expectedLedgerVersion: 2}))).rejects.toMatchObject({report: {violatedRule: 'statkeeper.ledger.stale_version'}});
    await expect(correctionService()(correctionCommand('revise_statkeeper_occurrence', randomUUID())))
      .rejects.toMatchObject({report: {violatedRule: 'statkeeper.occurrence.stale_revision'}});
    await expect(correctionService()(correctionCommand('revise_statkeeper_occurrence', original.occurrenceRevisionId,
      {replacement: {
        actionKey: 'made_two', evidenceTimestampMs: 42_000, evidenceWindow: {startMs: 41_000, endMs: 43_000},
        period: {kind: 'regulation', ordinal: 1}, clock: {state: 'exact', remainingMs: 558_000},
        participantSelections: [{roleKey: 'shooter', playerId: ids.playerA}], operatorNote: 'Panier près du cercle'
      }}))).rejects.toMatchObject({report: {violatedRule: 'statkeeper.occurrence.no_change'}});
    expect(await state()).toEqual(before);
    const ordinary = correctionCommand('revise_statkeeper_occurrence', original.occurrenceRevisionId);
    const injected = {...ordinary, replacement: {
      ...('replacement' in ordinary ? ordinary.replacement : {}), model: 'deferred-model'
    }} as unknown as CorrectStatkeeperOccurrenceCommand;
    await expect(correctionService()(injected)).rejects.toMatchObject({report: {
      violatedRule: 'statkeeper.correction.replacement', authoritativeStatePreserved: true
    }});
    expect(await state()).toEqual(before);
    await pool.query(`update league_statkeeper_assignments set revoked_by_account_id = $1,
      revoked_at = '2026-08-30T20:05:00Z' where id = $2`, [ids.adminAccount, ids.statkeeperAssignment]);
    await expect(correctionService()(correctionCommand('void_statkeeper_occurrence', original.occurrenceRevisionId)))
      .rejects.toMatchObject({report: {violatedRule: 'authorization.statkeeper_or_league_admin_required'}});
  });

  it('serializes concurrent corrections so only one extends the expected revision and ledger', async () => {
    const original = await service()(command(randomUUID()));
    const outcomes = await Promise.allSettled([
      correctionService()(correctionCommand('void_statkeeper_occurrence', original.occurrenceRevisionId)),
      correctionService()(correctionCommand('void_statkeeper_occurrence', original.occurrenceRevisionId))
    ]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.find((outcome) => outcome.status === 'rejected')).toMatchObject({reason: {report: {violatedRule: 'statkeeper.ledger.stale_version'}}});
  });

  it('rolls back revision, possession, ledger, audit and receipt after a late audit failure', async () => {
    const recorded = await service()(command(randomUUID()));
    const before = await state();
    const generated = [randomUUID(), ids.audit];
    await expect(correctionService({newId: () => generated.shift()!})(
      correctionCommand('void_statkeeper_occurrence', recorded.occurrenceRevisionId)
    )).rejects.toMatchObject({code: '23505'});
    expect(await state()).toEqual(before);
    expect(await bases()).toHaveLength(2);
  });

  function reviewService(newId?: () => string) {
    return createStatkeeperReviewService(new PostgresStatkeeperReviewStore(pool), {
      now: () => new Date('2026-08-30T21:00:00Z'), ...(newId ? {newId} : {})
    });
  }
  function reviewCommand(expectedLedgerVersion: number) {
    return {type: 'submit_statkeeper_for_review' as const, commandId: randomUUID(), captureSessionId: ids.session,
      actorAccountId: ids.statkeeperAccount, expectedLedgerVersion};
  }
  const completeCoverage: readonly StatkeeperCoverageDeclaration[] = [{coverageGroupKey: 'scoring', status: 'complete', gaps: []}];
  function coverageCommand(expectedLedgerVersion: number, declarations = completeCoverage) {
    return {...reviewCommand(expectedLedgerVersion), type: 'replace_statkeeper_coverage' as const, declarations};
  }
  function preview() {
    return createStatkeeperProjectionPreviewService(new PostgresStatkeeperReviewStore(pool))({captureSessionId: ids.session, actorAccountId: ids.statkeeperAccount});
  }

  it('submits, declares coverage, and previews current totals and evidence without publishing any stats', async () => {
    const captured = await service()(command(randomUUID()));
    const submit = reviewCommand(captured.ledgerVersion);
    expect(await reviewService()(submit)).toMatchObject({ledgerVersion: 4, lifecycleStatus: 'in_review'});
    expect(await reviewService()(submit)).toMatchObject({receiptReused: true, ledgerVersion: 4});
    const coverage = coverageCommand(4);
    expect(await reviewService()(coverage)).toMatchObject({ledgerVersion: 5, coverageBasisId: expect.any(String)});
    const before = await state();
    const result = await preview();
    expect(result.coverageStale).toBe(false);
    expect(result.readyForVerification).toBe(true);
    expect(result.playerLines[0]!.values[0]).toMatchObject({recordedValue: 2, coverageStatus: 'partial',
      contributions: [{occurrenceId: ids.occurrence, occurrenceRevisionId: captured.occurrenceRevisionId, eventId: captured.eventIds[0]}]});
    expect(result.discrepancyAcceptanceRequired).toBe(true);
    expect(result.warnings.filter((w) => w.code === 'scoring_discrepancy')).toHaveLength(2);
    expect((await preview()).projectionHash).toBe(result.projectionHash);
    expect(await state()).toEqual(before);
    expect((await pool.query('select * from player_stat_lines')).rows).toHaveLength(0);
    expect((await pool.query('select distinct verification_state from statkeeper_occurrence_revisions')).rows).toEqual([{verification_state: 'recorded'}]);
    expect(await reviewService()(coverage)).toMatchObject({receiptReused: true, ledgerVersion: 5});
    await expect(reviewService()(coverageCommand(5))).rejects.toMatchObject({report: {violatedRule: 'statkeeper.coverage.no_change'}});
    expect(await state()).toEqual(before);
  });

  it('invalidates coverage after correction and allows an identical declaration to reaffirm the new ledger', async () => {
    const captured = await service()(command(randomUUID()));
    await reviewService()(reviewCommand(3));
    await reviewService()(coverageCommand(4));
    const beforeHash = (await preview()).ledgerBasisHash;
    // Revising to a missed shot removes the earlier automatic possession switch.
    const revise = correctionCommand('revise_statkeeper_occurrence', captured.occurrenceRevisionId);
    await createStatkeeperOccurrenceCorrectionService(new PostgresStatkeeperOccurrenceCorrectionStore(pool), {
      now: () => new Date('2026-08-30T21:01:00Z')
    })({...revise, expectedLedgerVersion: 5});
    const stale = await preview();
    expect(stale.coverageStale).toBe(true);
    expect(stale.playerLines[0]!.values[0].recordedValue).toBeNull();
    expect(stale.ledgerBasisHash).not.toBe(beforeHash);
    await createStatkeeperReviewService(new PostgresStatkeeperReviewStore(pool), {now: () => new Date('2026-08-30T21:02:00Z')})(coverageCommand(6));
    expect((await preview()).coverageStale).toBe(false);
    expect((await pool.query('select reviewed_ledger_version from statkeeper_coverage_bases order by reviewed_ledger_version')).rows)
      .toEqual([{reviewed_ledger_version: '5'}, {reviewed_ledger_version: '7'}]);
  });

  it('rejects empty review, wrong state, incomplete coverage, and altered retries without writes', async () => {
    const before = await state();
    await expect(reviewService()(reviewCommand(2))).rejects.toMatchObject({report: {violatedRule: 'statkeeper.review.active_occurrence_required'}});
    await expect(reviewService()(coverageCommand(2))).rejects.toMatchObject({report: {violatedRule: 'statkeeper.review.state'}});
    expect(await state()).toEqual(before);
    await service()(command(randomUUID()));
    const submit = reviewCommand(3);
    await reviewService()(submit);
    const accepted = await state();
    await expect(reviewService()({...submit, expectedLedgerVersion: 4})).rejects.toMatchObject({report: {violatedRule: 'command.idempotency'}});
    await expect(reviewService()(coverageCommand(4, []))).rejects.toMatchObject({report: {violatedRule: 'statkeeper.coverage.invalid'}});
    expect(await state()).toEqual(accepted);
  });

  it('serializes competing coverage replacements so the losing writer cannot create a receipt', async () => {
    await service()(command(randomUUID()));
    await reviewService()(reviewCommand(3));
    const results = await Promise.allSettled([reviewService()(coverageCommand(4)), reviewService()(coverageCommand(4))]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({report: {violatedRule: 'statkeeper.ledger.stale_version', currentLedgerVersion: 5}});
    expect((await pool.query('select count(*)::int as count from statkeeper_coverage_bases')).rows[0].count).toBe(1);
  });

  it('checks current authority for review and preview while acknowledging identical prior acceptance', async () => {
    await service()(command(randomUUID()));
    const submit = reviewCommand(3);
    await reviewService()(submit);
    await pool.query("update league_statkeeper_assignments set revoked_at = '2026-08-30T21:01:00Z', revoked_by_account_id = $2 where id = $1", [ids.statkeeperAssignment, ids.adminAccount]);
    const before = await state();
    expect(await reviewService()(submit)).toMatchObject({receiptReused: true, ledgerVersion: 4});
    for (const work of [() => reviewService()(coverageCommand(4)), () => preview()]) {
      await expect(work()).rejects.toMatchObject({report: {violatedRule: 'authorization.statkeeper_or_league_admin_required'}});
      try { await work(); } catch (error) { expect((error as {report: object}).report).not.toHaveProperty('currentLedgerVersion'); }
    }
    expect(await state()).toEqual(before);
    expect(await createStatkeeperProjectionPreviewService(new PostgresStatkeeperReviewStore(pool))({captureSessionId: ids.session, actorAccountId: ids.adminAccount}))
      .toMatchObject({ledgerVersion: 4});
  });

  it('rolls back coverage, lifecycle, ledger, audit, and receipt on late persistence failure', async () => {
    await service()(command(randomUUID()));
    const beforeSubmit = await state();
    await expect(reviewService(() => ids.audit)(reviewCommand(3))).rejects.toMatchObject({code: '23505'});
    expect(await state()).toEqual(beforeSubmit);
    await reviewService()(reviewCommand(3));
    const beforeCoverage = await state();
    const generated = [randomUUID(), ids.audit];
    await expect(reviewService(() => generated.shift()!)(coverageCommand(4))).rejects.toMatchObject({code: '23505'});
    expect(await state()).toEqual(beforeCoverage);
    expect((await pool.query('select * from statkeeper_coverage_bases')).rows).toHaveLength(0);
    expect((await pool.query('select review_status from statkeeper_capture_session_coverage')).rows).toEqual([{review_status: 'not_reviewed'}]);
  });

  it('stores canonical gap history immutably, replays normalized retries, and denies browser database access', async () => {
    await service()(command(randomUUID()));
    await reviewService()(reviewCommand(3));
    const gap = {reasonKey: 'other' as const, explanation: '  Se\u0301quence floue  ', period: null, clockRange: null, mediaRange: {startMs: 100, endMs: 200}};
    const coverage = coverageCommand(4, [{coverageGroupKey: 'scoring', status: 'partial', gaps: [gap]}]);
    const accepted = await reviewService()(coverage);
    expect(await reviewService()({...coverage, declarations: [{coverageGroupKey: 'scoring', status: 'partial', gaps: [{...gap, explanation: 'Séquence floue'}]}]}))
      .toMatchObject({receiptReused: true, coverageHash: accepted.coverageHash});
    await expect(pool.query('delete from statkeeper_coverage_bases where id = $1', [accepted.coverageBasisId])).rejects.toThrow();
    await expect(pool.query('update statkeeper_coverage_bases set declarations = declarations where id = $1', [accepted.coverageBasisId])).rejects.toThrow();
    const permissions = await pool.query("select has_table_privilege('anon', 'statkeeper_coverage_bases', 'select') as anon, has_table_privilege('authenticated', 'statkeeper_coverage_bases', 'insert') as authenticated");
    expect(permissions.rows[0]).toEqual({anon: false, authenticated: false});
  });

  it('reads one consistent preview snapshot across concurrent committed ledger changes', async () => {
    await service()(command(randomUUID()));
    const store = new PostgresStatkeeperReviewStore(pool);
    await store.transaction(async (transaction) => {
      const before = await transaction.loadSession(ids.session);
      await reviewService()(reviewCommand(3));
      const after = await transaction.loadSession(ids.session);
      expect(after).toEqual(before);
      expect(after!.basis.context.ledgerVersion).toBe(3);
    }, {readOnly: true});
    expect((await preview()).ledgerVersion).toBe(4);
  });

  it('rejects review of a session whose only occurrence is void and rejects terminal-state review writes', async () => {
    const recorded = await service()(command(randomUUID()));
    await correctionService()(correctionCommand('void_statkeeper_occurrence', recorded.occurrenceRevisionId));
    await expect(reviewService()(reviewCommand(4))).rejects.toMatchObject({report: {violatedRule: 'statkeeper.review.active_occurrence_required'}});
    for (const status of ['published', 'abandoned', 'verified']) {
      await pool.query('update statkeeper_capture_sessions set lifecycle_status = $2 where id = $1', [ids.session, status]);
      const before = await state();
      await expect(reviewService()(coverageCommand(4))).rejects.toMatchObject({report: {violatedRule: 'statkeeper.review.state'}});
      await expect(reviewService()(reviewCommand(4))).rejects.toMatchObject({report: {violatedRule: 'statkeeper.review.state'}});
      expect(await state()).toEqual(before);
    }
  });

  function participationCommand(version: number, dnp: string[]) {
    return {type: 'replace_statkeeper_participation' as const, captureSessionId: ids.session,
      commandId: randomUUID(), actorAccountId: ids.statkeeperAccount, expectedLedgerVersion: version,
      didNotPlayRosterMembershipIds: dnp};
  }

  function verifyCommand(version: number) {
    return {...reviewCommand(version), type: 'verify_statkeeper_revision' as const, gameId: ids.game};
  }

  async function publicationCommand(dnp = false, clock?: StatkeeperClockAnnotation) {
    const capture = command(randomUUID());
    await service()({...capture, clock: clock ?? capture.clock});
    const review = createStatkeeperReviewService(new PostgresStatkeeperReviewStore(pool));
    await review(reviewCommand(3));
    if (dnp) await createStatkeeperParticipationService(new PostgresStatkeeperParticipationStore(pool))(
      ids.game, participationCommand(4, [ids.membershipB]));
    await review(coverageCommand(dnp ? 5 : 4));
    await review(verifyCommand(dnp ? 6 : 5));
    return verifiedPublicationCommand();
  }
  async function verifiedPublicationCommand() {
    const verified = await preview();
    return {...reviewCommand(verified.ledgerVersion), type: 'publish_statkeeper_revision' as const, gameId: ids.game,
      expectedLedgerBasisHash: verified.ledgerBasisHash, expectedProjectionHash: verified.projectionHash,
      acceptDiscrepancy: true, reason: '  Vidéo incomplète  '};
  }
  function publish() { return createStatkeeperPublicationService(new PostgresStatkeeperPublicationStore(pool)); }
  function manageCorrection() {
    return createManageStatkeeperCorrectionService(new PostgresStatkeeperCorrectionStore(pool));
  }
  function beginCorrection({publicationId, ledgerVersion}: {publicationId: string; ledgerVersion: number}) {
    return {...reviewCommand(ledgerVersion), type: 'begin_statkeeper_correction' as const, gameId: ids.game,
      expectedPublicationId: publicationId};
  }
  function discardCorrection(publicationId: string, ledgerVersion: number) {
    return {...reviewCommand(ledgerVersion), type: 'discard_statkeeper_correction' as const, gameId: ids.game,
      expectedPublicationId: publicationId};
  }
  async function verifyCorrection(ledgerVersion: number, declarations = completeCoverage) {
    const review = createStatkeeperReviewService(new PostgresStatkeeperReviewStore(pool));
    const covered = await review(coverageCommand(ledgerVersion, declarations));
    return review(verifyCommand(covered.ledgerVersion));
  }
  async function manualLine(points: number | null, home = true) {
    const id = randomUUID();
    await pool.query(`insert into player_stat_lines (id, game_id, player_id, roster_membership_id, season_id, season_team_id,
      points, created_at, updated_at) values ($1,$2,$3,$4,$5,$6,$7,now(),now())`, [id, ids.game, home ? ids.playerA : ids.playerB,
      home ? ids.membershipA : ids.membershipB, ids.season, home ? ids.seasonTeamA : ids.seasonTeamB, points]);
    return id;
  }
  async function publicationCounts() {
    return (await pool.query(`select (select count(*)::int from statkeeper_publications) publications,
      (select count(*)::int from statkeeper_publication_sources) sources,
      (select count(*)::int from player_stat_lines) lines, (select count(*)::int from player_stat_values) as stats,
      (select count(*)::int from statkeeper_published_contributions) mappings,
      (select count(*)::int from audit_records) audits, (select count(*)::int from command_receipts) receipts`)).rows[0];
  }

  it('publishes exactly once, converts manual points, and reconciles a lost acknowledgement even after revocation', async () => {
    const lineId = await manualLine(9);
    const request = await publicationCommand();
    const before = await publicationCounts();
    const replies = await Promise.all([publish()(request), publish()(request)]);
    const accepted = replies.find(reply => !reply.receiptReused)!;
    expect(accepted).toMatchObject({ledgerVersion: 7, discrepancyAccepted: true, reason: 'Vidéo incomplète'});
    expect(replies.find(reply => reply.receiptReused)).toEqual({...accepted, receiptReused: true});
    const after = await publicationCounts();
    expect(after).toEqual({publications: 1, sources: 1, lines: 2, stats: 2, mappings: 1,
      audits: before.audits + 4, receipts: before.receipts + 1});
    expect((await pool.query(`select id, version, points, source_kind, verification_status, publication_id
      from player_stat_lines where player_id = $1`, [ids.playerA])).rows[0]).toEqual({id: lineId, version: 1, points: null,
      source_kind: 'statkeeper', verification_status: 'confirmed', publication_id: accepted.publicationId});
    expect((await pool.query(`select reason from audit_records where action = 'accept_statkeeper_discrepancy'`)).rows)
      .toEqual([{reason: 'Vidéo incomplète'}]);
    expect((await pool.query(`select r.occurrence_id, c.increment from statkeeper_published_contributions m
      join statkeeper_statistical_events e on e.id = m.event_id join statkeeper_statistical_event_contributions c on c.event_id = e.id
      join statkeeper_occurrence_revisions r on r.occurrence_revision_id = e.occurrence_revision_id`)).rows)
      .toEqual([{occurrence_id: ids.occurrence, increment: '2'}]);
    const workbench = await loadStatkeeperWorkbench(pool, ids.adminAccount, ids.game);
    expect(workbench.session).toMatchObject({status: 'published', ledgerVersion: 7, publicationId: accepted.publicationId,
      verification: null, preview: {coverageStale: false}});
    const season = (await new PostgresMemberStatisticsStore(pool).load(ids.adminAccount, ids.season)).selectedSeason!;
    expect(season.leaderboard).toEqual([]);
    expect(season.completedGames[0]!.homePlayers[0]).toMatchObject({points: 2, partialPoints: true});
    expect(season.players.find(p => p.id === ids.playerB)!.gameLog[0]).toMatchObject({points: 0, partialPoints: true});
    await expect(createPlayerPointsService(new PostgresPlayerPointsStore(pool))({type: 'record_player_points',
      commandId: randomUUID(), gameId: ids.game, actorAccountId: ids.adminAccount, verificationStatus: 'confirmed',
      reason: null, entries: [{rosterMembershipId: ids.membershipA, points: 7}]}))
      .rejects.toMatchObject({report: {violatedRule: 'player_stat_line.statkeeper_controlled'}});
    await expect(pool.query('delete from statkeeper_published_contributions')).rejects.toThrow();
    await expect(pool.query('delete from statkeeper_publications')).rejects.toThrow();
    await pool.query('update league_statkeeper_assignments set revoked_at = now(), revoked_by_account_id = $1 where id = $2',
      [ids.adminAccount, ids.statkeeperAssignment]);
    expect(await publish()(request)).toEqual({...accepted, receiptReused: true});
    for (const changed of [{reason: 'different'}, {gameId: randomUUID()}, {actorAccountId: ids.adminAccount}]) {
      await expect(publish()({...request, ...changed})).rejects.toMatchObject({report: {violatedRule: 'command.idempotency'}});
    }
    await expect(publish()({...request, commandId: randomUUID()})).rejects.toMatchObject({
      report: {violatedRule: 'authorization.statkeeper_or_league_admin_required'}});
    expect(await publicationCounts()).toEqual(after);
    await pool.query('update games set home_score = 2, away_score = 0');
    const reloaded = await loadStatkeeperWorkbench(pool, ids.adminAccount, ids.game);
    expect(reloaded.game.homeScore).toBe(2);
    expect(reloaded.session!.preview.teams[0]!.officialPoints).toBe(80);
    expect(reloaded.session!.preview.playerLines[0]!.values[0]!.coverageStatus).toBe('partial');
  });

  it('keeps member evidence pinned to the published event and labels while a later void is in review', async () => {
    const playerStatLineId = await manualLine(9);
    const request = await publicationCommand(false, {state: 'estimated', remainingMs: 558000, reason: 'Private clock note'});
    const {occurrenceRevisionId, eventId} = (await preview()).playerLines[0]!.values[0]!.contributions[0]!;
    const {publicationId, ledgerVersion} = await publish()(request);
    const selection = {surface: 'box' as const, gameId: ids.game, playerId: ids.playerA, playerStatLineId,
      statKey: 'points', expectedPublicationId: publicationId};
    const store = new PostgresMemberStatisticsStore(pool);
    const {evidence} = await store.load(ids.statkeeperAccount, ids.season, selection);
    expect(evidence).toMatchObject({
      status: 'published', publicationId, playerStatLineId, gameId: ids.game, playerId: ids.playerA,
      profileVersionId: ids.profile, statKey: 'points', recordedValue: 2, coverageStatus: 'partial',
      verificationStatus: 'confirmed', fullLabel: {en: 'Points', fr: 'Points'}, shortLabel: {en: 'PTS', fr: 'PTS'},
      media: {mediaId: ids.media, provider: 'youtube', providerAssetId: 'capture_fixture'},
      contributions: [{eventId, occurrenceId: ids.occurrence, occurrenceRevisionId, increment: 2,
        timestampMs: 42000, window: {startMs: 41000, endMs: 43000}, period: {kind: 'regulation', ordinal: 1},
        clock: {state: 'estimated', remainingMs: 558000}, eventLabel: {en: 'Two-point shot', fr: 'Tir à deux points'},
        outcomeLabel: {en: 'Made', fr: 'Réussi'}}]
    });
    for (const secret of [ids.statkeeperAccount, ids.adminAccount, ids.session, ids.workingRevision, request.commandId,
      'Private clock note', 'Panier près du cercle', 'Vidéo incomplète', 'operator_note', 'canonical_payload']) {
      expect(JSON.stringify(evidence)).not.toContain(secret);
    }

    const profile = switchingProfile();
    await createStatkeeperProfileActivationService(new PostgresStatkeeperPreflightStore(pool))({
      type: 'activate_statkeeper_profile', commandId: randomUUID(), actorAccountId: ids.adminAccount,
      leagueId: ids.league, expectedCurrentProfileVersionId: ids.profile,
      definition: {...profile, projectedStatistics: profile.projectedStatistics.map(s => ({...s,
        fullLabel: {en: 'Updated points', fr: 'Nouveaux points'}}))}
    });
    const opened = await manageCorrection()(beginCorrection({publicationId, ledgerVersion}));
    const voidPlay = correctionCommand('void_statkeeper_occurrence', occurrenceRevisionId,
      {expectedLedgerVersion: opened.ledgerVersion, reason: 'Private correction'});
    const correct = correctionService({now: () => new Date()});
    await expect(correct({...voidPlay, reason: '   '})).rejects.toMatchObject({
      report: {violatedRule: 'statkeeper.occurrence.void_reason'}
    });
    await correct(voidPlay);
    expect((await preview()).activeOccurrenceCount).toBe(0);
    expect((await store.load(ids.adminAccount, ids.season, selection)).evidence).toEqual(evidence);
    expect((await store.load(ids.adminAccount, randomUUID(), selection)).evidence).toEqual({status: 'inaccessible'});
    for (const change of [{playerId: ids.playerB}, {gameId: randomUUID()}, {playerStatLineId: randomUUID()}]) {
      expect((await store.load(ids.adminAccount, ids.season, {...selection, ...change})).evidence).toEqual({status: 'inaccessible'});
    }
    await pool.query('update league_statkeeper_assignments set revoked_at = now(), revoked_by_account_id = $1 where id = $2',
      [ids.adminAccount, ids.statkeeperAssignment]);
    expect((await store.load(ids.statkeeperAccount, ids.season, selection)).evidence).toEqual({status: 'inaccessible'});
    const otherLeague = randomUUID();
    await pool.query("insert into leagues (id, name, timezone, default_language) values ($1, 'Other', 'Europe/Paris', 'fr')",
      [otherLeague]);
    await pool.query('insert into league_admin_assignments (id, league_id, user_account_id) values ($1,$2,$3)',
      [randomUUID(), otherLeague, ids.statkeeperAccount]);
    expect(await store.load(ids.statkeeperAccount, ids.season, selection)).toMatchObject({
      hasAccess: true, league: {id: otherLeague}, evidence: {status: 'inaccessible'}
    });
  });

  it('binds correction commands to the live publication and replays only the original receipt after revocation', async () => {
    const manage = manageCorrection();
    const first = await publish()(await publicationCommand());
    const begin = {...beginCorrection(first), reason: '  Revoir le panier  '};
    const prior = await state();
    for (const change of [{expectedPublicationId: randomUUID()}, {gameId: randomUUID()}, {expectedLedgerVersion: first.ledgerVersion - 1}]) {
      await expect(manage({...begin, ...change})).rejects.toThrow();
    }
    await expect(manage(discardCorrection(first.publicationId, first.ledgerVersion))).rejects.toThrow();
    expect(await state()).toEqual(prior);

    const replies = await Promise.all([manage(begin), manage(begin)]);
    const opened = replies.find(reply => !reply.receiptReused)!;
    expect(opened).toMatchObject({lifecycleStatus: 'in_review', publicationId: first.publicationId,
      ledgerVersion: first.ledgerVersion + 1});
    expect(opened.workingRevisionId).not.toBe(ids.workingRevision);
    expect(replies.find(reply => reply.receiptReused)).toEqual({...opened, receiptReused: true});
    await expect(manage({...begin, reason: 'Different correction'})).rejects.toMatchObject({rule: 'command.idempotency'});
    await expect(manage(beginCorrection(opened))).rejects.toThrow();
    await expect(manage(discardCorrection(randomUUID(), opened.ledgerVersion))).rejects.toThrow();
    const discard = discardCorrection(first.publicationId, opened.ledgerVersion);
    await pool.query('update league_statkeeper_assignments set revoked_at = now(), revoked_by_account_id = $1 where id = $2',
      [ids.adminAccount, ids.statkeeperAssignment]);
    const before = await publicationCounts();
    expect(await manage({...begin, reason: 'Revoir le panier'})).toEqual({...opened, receiptReused: true});
    await expect(manage(discard)).rejects.toMatchObject({rule: 'authorization.statkeeper_or_league_admin_required'});
    expect(await publicationCounts()).toEqual(before);
    const closed = await manage({...discard, actorAccountId: ids.adminAccount});
    expect(closed).toMatchObject({lifecycleStatus: 'published', publicationId: first.publicationId,
      ledgerVersion: opened.ledgerVersion + 1});
    const access = await pool.query(`select relrowsecurity as rls,
      has_table_privilege('anon', oid, 'SELECT,INSERT,UPDATE,DELETE') as anon_access,
      has_table_privilege('authenticated', oid, 'SELECT,INSERT,UPDATE,DELETE') as member_access
      from pg_class where relname in ('statkeeper_correction_revisions', 'statkeeper_correction_discards')`);
    expect(access.rows).toEqual(Array(2).fill({rls: true, anon_access: false, member_access: false}));
    await expect(pool.query('delete from statkeeper_correction_discards')).rejects.toThrow();
    await expect(pool.query('update statkeeper_correction_revisions set base_publication_id = base_publication_id'))
      .rejects.toThrow();
    await expect(manage({...beginCorrection(closed), actorAccountId: ids.adminAccount,
      expectedLedgerVersion: first.ledgerVersion})).rejects.toMatchObject({rule: 'statkeeper.ledger.stale_version'});
  });

  it('serializes competing publish and discard requests for one verified correction', async () => {
    const first = await publish()(await publicationCommand());
    const manage = manageCorrection();
    const opened = await manage(beginCorrection(first));
    const verified = await verifyCorrection(opened.ledgerVersion);
    const replacement = await verifiedPublicationCommand();
    const discard = {...discardCorrection(first.publicationId, verified.ledgerVersion), actorAccountId: ids.adminAccount};
    const before = await publicationCounts();
    const [published, discarded] = await Promise.allSettled([publish()(replacement), manage(discard)]);
    expect([published, discarded].filter(reply => reply.status === 'fulfilled')).toHaveLength(1);
    if (published.status === 'rejected') {
      expect(published.reason).toMatchObject({report: {violatedRule: 'statkeeper.ledger.stale_version'}});
    } else {
      expect(discarded).toMatchObject({status: 'rejected', reason: {rule: 'statkeeper.ledger.stale_version'}});
    }
    const current = published.status === 'fulfilled' ? published.value : first;
    expect((await loadStatkeeperWorkbench(pool, ids.adminAccount, ids.game)).session).toMatchObject({
      status: 'published', ledgerVersion: verified.ledgerVersion + 1, publicationId: current.publicationId
    });
    expect(await publicationCounts()).toMatchObject({
      receipts: before.receipts + 1, publications: published.status === 'fulfilled' ? 2 : 1
    });
    expect((await pool.query('select distinct publication_id from player_stat_lines')).rows)
      .toEqual([{publication_id: current.publicationId}]);
  });

  it('discards a verified correction and isolates its edits from the next correction of the same play', async () => {
    const first = await publish()(await publicationCommand());
    const manage = manageCorrection();
    const workbench = () => loadStatkeeperWorkbench(pool, ids.statkeeperAccount, ids.game);
    const original = await workbench();
    const play = original.session!.occurrences[0]!;
    const opened = await manage(beginCorrection(first));
    expect((await workbench()).session).toMatchObject({
      coverage: original.session!.coverage, possession: original.session!.possession, preview: {coverageStale: true}
    });
    const correct = correctionService({now: () => new Date()});
    const voided = await correct(correctionCommand('void_statkeeper_occurrence', play.revisionId,
      {expectedLedgerVersion: opened.ledgerVersion}));
    expect(voided.possessionChanged).toBe(true);
    const record = createStatkeeperOccurrenceRecordService(new PostgresStatkeeperOccurrenceStore(pool));
    const extraInput = {
      ...command(randomUUID(), randomUUID()), expectedLedgerVersion: voided.ledgerVersion,
      actionKey: 'missed_two', evidenceTimestampMs: 52_000, evidenceWindow: null
    };
    const extra = await record(extraInput);
    const replace = createStatkeeperParticipationService(new PostgresStatkeeperParticipationStore(pool));
    const changed = await replace(ids.game, participationCommand(extra.ledgerVersion, [ids.membershipB]));
    const verified = await verifyCorrection(changed.ledgerVersion, [{coverageGroupKey: 'scoring', status: 'partial',
      gaps: [{reasonKey: 'missing_video', explanation: null, clockRange: null, mediaRange: null, period: null}]}]);
    const pendingPublication = await verifiedPublicationCommand();
    const draft = await workbench();
    expect(draft.session).toMatchObject({status: 'verified', publicationId: first.publicationId,
      coverage: [{status: 'partial'}], possession: [{sequenceId: ids.initialPossession}]});
    expect(draft.participants.find(p => p.playerId === ids.playerB)?.participationStatus).toBe('did_not_play');

    const discard = discardCorrection(first.publicationId, verified.ledgerVersion);
    const prior = await publicationCounts();
    await pool.query("alter table command_receipts add constraint fail_discard check (command_type <> 'discard_statkeeper_correction')");
    try {
      await expect(manage(discard)).rejects.toMatchObject({code: '23514'});
    } finally { await pool.query('alter table command_receipts drop constraint fail_discard'); }
    expect(await workbench()).toEqual(draft);
    expect(await publicationCounts()).toEqual(prior);
    const restored = await manage(discard);
    const after = await state();
    expect(await manage(discard)).toEqual({...restored, receiptReused: true});
    await expect(publish()(pendingPublication)).rejects.toMatchObject({report: {violatedRule: 'statkeeper.ledger.stale_version'}});
    expect(await state()).toEqual(after);
    expect(after).toMatchObject({occurrence_count: 3, lifecycle_status: 'published'});
    expect(await workbench()).toEqual({...original, session: {...original.session, ledgerVersion: verified.ledgerVersion + 1}});
    expect(await publicationCounts()).toMatchObject({publications: 1, stats: 2, mappings: 1});

    const reopened = await manage(beginCorrection(restored));
    expect(reopened.workingRevisionId).not.toBe(opened.workingRevisionId);
    // A discarded edit cannot shadow the published play. A discarded-only play
    // can still acknowledge its exact command but cannot be recorded again by ID.
    expect(await record({...command(randomUUID()), expectedLedgerVersion: reopened.ledgerVersion}))
      .toMatchObject({occurrenceReused: true, occurrenceRevisionId: play.revisionId});
    expect(await record(extraInput)).toEqual({...extra, receiptReused: true});
    await expect(record({...extraInput, commandId: randomUUID(), expectedLedgerVersion: reopened.ledgerVersion}))
      .rejects.toMatchObject({report: {violatedRule: 'statkeeper.occurrence.identity'}});
    await expect(replace(ids.game, participationCommand(reopened.ledgerVersion, [ids.membershipA])))
      .rejects.toMatchObject({rule: 'statkeeper.participation.active_assignment', conflict: {occurrenceId: ids.occurrence}});
    const revised = await correct(correctionCommand('revise_statkeeper_occurrence', play.revisionId,
      {expectedLedgerVersion: reopened.ledgerVersion}));
    expect(revised.previousOccurrenceRevisionId).toBe(play.revisionId);
    expect(revised.occurrenceRevisionId).not.toBe(voided.occurrenceRevisionId);
    expect((await workbench()).session!.occurrences).toMatchObject([
      {revisionId: revised.occurrenceRevisionId, disposition: 'active', evidenceTimestampMs: 45_000}
    ]);
    await verifyCorrection(revised.ledgerVersion);
    const second = await publish()(await verifiedPublicationCommand());
    const lineId = (await pool.query('select id from player_stat_lines where player_id = $1', [ids.playerA])).rows[0].id;
    const {evidence} = await new PostgresMemberStatisticsStore(pool).load(ids.adminAccount, ids.season, {
      surface: 'box', gameId: ids.game, playerId: ids.playerA, playerStatLineId: lineId, statKey: 'points',
      expectedPublicationId: second.publicationId
    });
    expect(evidence).toMatchObject({recordedValue: 2, contributions: [
      {eventId: revised.eventIds[0], occurrenceRevisionId: revised.occurrenceRevisionId, timestampMs: 45_000}
    ]});
    expect(await publicationCounts()).toMatchObject({publications: 2, stats: 4, mappings: 2});
  });

  it('replaces values and evidence only at commit, retaining earlier publications, audits and receipts', async () => {
    const playerStatLineId = await manualLine(9);
    const original = await publicationCommand();
    const first = await publish()(original);
    const snapshot = async () => (await pool.query('select * from statkeeper_publications where publication_id = $1',
      [first.publicationId])).rows[0];
    const priorSnapshot = await snapshot();
    const member = new PostgresMemberStatisticsStore(pool);
    const evidence = async (expectedPublicationId: string | null) => (await member.load(ids.adminAccount, ids.season,
      {surface: 'log', gameId: ids.game, playerId: ids.playerA, playerStatLineId, statKey: 'points', expectedPublicationId})).evidence;
    const priorEvidence = await evidence(first.publicationId);
    expect(priorEvidence).toMatchObject({recordedValue: 2, contributions: [{timestampMs: 42_000}]});
    const manage = manageCorrection();
    const opened = await manage(beginCorrection(first));
    const play = (await loadStatkeeperWorkbench(pool, ids.adminAccount, ids.game)).session!.occurrences[0]!;
    const missed = await correctionService({now: () => new Date()})(correctionCommand(
      'revise_statkeeper_occurrence', play.revisionId, {
        expectedLedgerVersion: opened.ledgerVersion, replacement: {
          actionKey: 'missed_two', evidenceTimestampMs: 42_000, evidenceWindow: null,
          period: {kind: 'regulation', ordinal: 1}, clock: {state: 'exact', remainingMs: 558_000},
          participantSelections: [{roleKey: 'shooter', playerId: ids.playerA}], operatorNote: null
        }
      }));
    await expect(reviewService()(verifyCommand(missed.ledgerVersion)))
      .rejects.toMatchObject({report: {violatedRule: 'statkeeper.coverage.stale'}});
    await verifyCorrection(missed.ledgerVersion);
    const replacement = await verifiedPublicationCommand();
    await expect(publish()({...replacement, acceptDiscrepancy: false, reason: ''}))
      .rejects.toMatchObject({report: {violatedRule: 'statkeeper.publication.discrepancy'}});
    const counts = await publicationCounts(), prior = await state();
    expect(await evidence(null)).toEqual(priorEvidence);

    // Fail the last write after the replacement lines, values and snapshot have been prepared.
    await pool.query(`alter table command_receipts add constraint fail_republish
      check (command_type <> 'publish_statkeeper_revision') not valid`);
    try {
      await expect(publish()(replacement)).rejects.toMatchObject({code: '23514'});
    } finally { await pool.query('alter table command_receipts drop constraint fail_republish'); }
    expect(await state()).toEqual(prior);
    expect(await publicationCounts()).toEqual(counts);
    expect(await evidence(first.publicationId)).toEqual(priorEvidence);

    const second = await publish()(replacement);
    expect(second.publicationId).not.toBe(first.publicationId);
    expect(second.ledgerVersion).toBe(replacement.expectedLedgerVersion + 1);
    expect(await publish()(replacement)).toEqual({...second, receiptReused: true});
    expect(await publish()(original)).toEqual({...first, receiptReused: true});
    expect(await snapshot()).toEqual(priorSnapshot);
    expect((await pool.query('select previous_publication_id from statkeeper_publications where publication_id = $1',
      [second.publicationId])).rows).toEqual([{previous_publication_id: first.publicationId}]);
    expect(await publicationCounts()).toEqual({publications: 2, sources: 2, lines: 2, stats: 4, mappings: 1,
      audits: counts.audits + 4, receipts: counts.receipts + 1});
    expect((await pool.query(`select previous_value, new_value from audit_records
      where action = 'publish_player_stat_line' and entity_id = $1 and new_value->>'publicationId' = $2`,
    [playerStatLineId, second.publicationId])).rows).toMatchObject([{
      previous_value: {publicationId: first.publicationId, version: 1,
        values: [{statKey: 'points', recordedValue: 2, coverageStatus: 'partial'}]},
      new_value: {publicationId: second.publicationId, version: 2,
        values: [{statKey: 'points', recordedValue: 0, coverageStatus: 'partial'}]}
    }]);
    expect(await evidence(first.publicationId)).toEqual({status: 'stale'});
    expect(await evidence(second.publicationId)).toMatchObject({status: 'published', recordedValue: 0,
      playerStatLineId, coverageStatus: 'partial', contributions: []});
    await expect(manage({...beginCorrection(second), expectedPublicationId: first.publicationId})).rejects.toThrow();
    const next = await manage(beginCorrection(second));
    expect((await loadStatkeeperWorkbench(pool, ids.adminAccount, ids.game)).session).toMatchObject({
      publicationId: second.publicationId, occurrences: [{revisionId: missed.occurrenceRevisionId, actionKey: 'missed_two'}]
    });
    await manage(discardCorrection(second.publicationId, next.ledgerVersion));
    expect(await evidence(null)).toEqual(await evidence(second.publicationId));
  });

  it('withdraws a former appearance without exposing a false zero and reuses the line when reinstated', async () => {
    const first = await publish()(await publicationCommand());
    const {id} = (await pool.query('select id from player_stat_lines where player_id = $1', [ids.playerB])).rows[0];
    const replace = createStatkeeperParticipationService(new PostgresStatkeeperParticipationStore(pool));
    const member = new PostgresMemberStatisticsStore(pool);
    const read = () => member.load(ids.adminAccount, ids.season, {surface: 'box', gameId: ids.game, playerId: ids.playerB,
      playerStatLineId: id, statKey: 'points', expectedPublicationId: null});
    const opened = await manageCorrection()(beginCorrection(first));
    const removed = await replace(ids.game, participationCommand(opened.ledgerVersion, [ids.membershipB]));
    await verifyCorrection(removed.ledgerVersion);
    expect((await read()).evidence).toMatchObject({publicationId: first.publicationId, recordedValue: 0});
    const second = await publish()(await verifiedPublicationCommand());
    const dnp = await read();
    expect(dnp.evidence).toEqual({status: 'inaccessible'});
    expect(dnp.selectedSeason!.completedGames[0]!.awayPlayers).toMatchObject([
      {playerId: ids.playerB, points: null, publishedValues: []}
    ]);
    expect((await pool.query('select publication_id from player_stat_values where player_stat_line_id = $1', [id])).rows)
      .toEqual([{publication_id: first.publicationId}]);

    const reopened = await manageCorrection()(beginCorrection(second));
    const restored = await replace(ids.game, participationCommand(reopened.ledgerVersion, []));
    await verifyCorrection(restored.ledgerVersion);
    expect((await read()).evidence).toEqual({status: 'inaccessible'});
    const third = await publish()(await verifiedPublicationCommand());
    expect((await read()).evidence).toMatchObject({playerStatLineId: id, publicationId: third.publicationId, recordedValue: 0});
    expect((await pool.query('select id, version from player_stat_lines where player_id = $1', [ids.playerB])).rows)
      .toEqual([{id, version: 2}]);
    expect(await publicationCounts()).toMatchObject({publications: 3, lines: 2, stats: 5, mappings: 3});
  });

  it('exposes an unavailable game clock without its explanation and preserves partial zero', async () => {
    const playerStatLineId = await manualLine(null);
    const zeroLineId = await manualLine(null, false);
    await publish()(await publicationCommand(false, {state: 'unavailable', reason: 'Private explanation'}));
    const store = new PostgresMemberStatisticsStore(pool);
    const selection = {surface: 'log' as const, gameId: ids.game, playerId: ids.playerA, playerStatLineId,
      statKey: 'points', expectedPublicationId: null};
    const {evidence} = await store.load(ids.adminAccount, ids.season, selection);
    expect(evidence).toMatchObject({status: 'published', contributions: [{clock: {state: 'unavailable', remainingMs: null}}]});
    expect(JSON.stringify(evidence)).not.toContain('Private explanation');
    expect((await store.load(ids.adminAccount, ids.season, {...selection, playerId: ids.playerB, playerStatLineId: zeroLineId})).evidence)
      .toMatchObject({status: 'published', recordedValue: 0, coverageStatus: 'partial', contributions: []});
  });

  it('keeps complete zero in rankings and ignores unnecessary discrepancy acceptance', async () => {
    await pool.query('update games set home_score = 2, away_score = 0 where id = $1', [ids.game]);
    const request = await publicationCommand();
    expect(await publish()(request)).toMatchObject({discrepancyAccepted: false, reason: null});
    expect((await pool.query("select * from audit_records where action = 'accept_statkeeper_discrepancy'")).rows).toEqual([]);
    const season = (await new PostgresMemberStatisticsStore(pool).load(ids.adminAccount, ids.season)).selectedSeason!;
    expect(season.leaderboard.map(row => [row.confirmedTotalPoints, row.confirmedRecordedPointsGames])).toEqual([[2,1],[0,1]]);
  });

  it('rejects stale score, projection, ledger, wrong Game and missing acceptance without publishing', async () => {
    const request = await publicationCommand();
    const before = await publicationCounts();
    for (const [change, violatedRule] of [
      [{gameId: randomUUID()}, 'authorization.statkeeper_or_league_admin_required'],
      [{expectedLedgerVersion: 5}, 'statkeeper.ledger.stale_version'],
      [{expectedProjectionHash: 'a'.repeat(64)}, 'stale_discrepancy_basis'],
      [{expectedLedgerBasisHash: 'b'.repeat(64)}, 'stale_discrepancy_basis'],
      [{reason: '   '}, 'statkeeper.publication.discrepancy'],
      [{acceptDiscrepancy: false}, 'statkeeper.publication.discrepancy']
    ] as const) await expect(publish()({...request, ...change})).rejects.toMatchObject({report: {violatedRule}});
    await pool.query('update games set home_score = 81 where id = $1', [ids.game]);
    await expect(publish()(request)).rejects.toMatchObject({report: {violatedRule: 'stale_discrepancy_basis'}});
    expect(await publicationCounts()).toEqual(before);
  });

  it('rejects a changed competition anchor or roster, even when the totals are unchanged', async () => {
    const request = await publicationCommand();
    const before = await publicationCounts();
    await pool.query("update games set competition_eligibility_at = started_at + interval '1 minute'");
    await expect(publish()(request)).rejects.toMatchObject({report: {violatedRule: 'statkeeper.publication.stale_game'}});
    await pool.query('update games set competition_eligibility_at = started_at');
    const playerId = randomUUID();
    await pool.query("insert into players (id, league_id, display_name) values ($1,$2,'Taylor')", [playerId, ids.league]);
    await pool.query(`insert into roster_memberships (id, player_id, season_id, season_team_id, effective_from)
      values ($1,$2,$3,$4,'2026-06-01T00:00:00Z')`, [randomUUID(), playerId, ids.season, ids.seasonTeamA]);
    await expect(publish()(request)).rejects.toMatchObject({report: {violatedRule: 'statkeeper.publication.stale_roster'}});
    expect(await publicationCounts()).toEqual(before);
  });

  it.each([true, false])('rejects an intervening manual line change (existing %s)', async existing => {
    if (existing) await manualLine(8);
    const request = await publicationCommand();
    if (existing) await pool.query('update player_stat_lines set points = 10, version = version + 1');
    else await manualLine(8);
    const before = await publicationCounts();
    await expect(publish()(request)).rejects.toMatchObject({report: {violatedRule: 'statkeeper.publication.stale_lines'}});
    expect(await publicationCounts()).toEqual(before);
  });

  it.each([0, null])('preserves DNP history and rejects even known zero (manual %s)', async points => {
    const id = await manualLine(points, false);
    const request = await publicationCommand(true);
    if (points === 0) await expect(publish()(request)).rejects.toMatchObject({report: {violatedRule: 'statkeeper.publication.dnp_points'}});
    else expect((await publish()(request)).lifecycleStatus).toBe('published');
    expect((await pool.query('select source_kind, points, version from player_stat_lines where id = $1', [id])).rows)
      .toEqual([{source_kind: 'manual_points', points, version: 0}]);
    expect((await pool.query('select * from player_stat_values where player_stat_line_id = $1', [id])).rows).toEqual([]);
  });

  it('rolls back a late receipt failure and accepts only one publication on retry', async () => {
    await manualLine(15);
    const request = await publicationCommand();
    const before = await publicationCounts(), prior = await state();
    await pool.query("alter table command_receipts add constraint fail_publish check (command_type <> 'publish_statkeeper_revision')");
    try {
      await expect(publish()(request)).rejects.toMatchObject({code: '23514'});
    } finally { await pool.query('alter table command_receipts drop constraint fail_publish'); }
    expect(await publicationCounts()).toEqual(before);
    expect(await state()).toEqual(prior);
    expect((await pool.query('select points, version from player_stat_lines')).rows).toEqual([{points: 15, version: 0}]);
    expect((await publish()(request)).receiptReused).toBe(false);
  });

  it('requires fresh coverage after a participation correction and persists a reproducible verification', async () => {
    const review = createStatkeeperReviewService(new PostgresStatkeeperReviewStore(pool));
    const captured = await service()(command(randomUUID()));
    await review(reviewCommand(3));
    await expect(review(verifyCommand(4))).rejects.toMatchObject({report: {violatedRule: 'statkeeper.coverage.not_reviewed'}});
    await review(coverageCommand(4));
    await createStatkeeperParticipationService(new PostgresStatkeeperParticipationStore(pool))(ids.game, participationCommand(5, [ids.membershipB]));
    const before = await state();
    await expect(review(verifyCommand(5))).rejects.toMatchObject({report: {violatedRule: 'statkeeper.ledger.stale_version', currentLedgerVersion: 6}});
    await expect(review(verifyCommand(6))).rejects.toMatchObject({report: {violatedRule: 'statkeeper.coverage.stale'}});
    expect(await state()).toEqual(before);

    const lineId = randomUUID();
    await pool.query(`insert into player_stat_lines (id, game_id, player_id, roster_membership_id, season_id, season_team_id, points, created_at, updated_at)
      values ($1,$2,$3,$4,$5,$6,9,now(),now())`, [lineId, ids.game, ids.playerA, ids.membershipA, ids.season, ids.seasonTeamA]);
    await review(coverageCommand(6, [{coverageGroupKey: 'scoring', status: 'partial',
      gaps: [{reasonKey: 'missing_video', explanation: null, clockRange: null, mediaRange: null, period: null}]}]));
    const verify = verifyCommand(7);
    const accepted = await review(verify);
    expect(accepted).toMatchObject({lifecycleStatus: 'verified', ledgerVersion: 8});
    const result = await preview();
    expect(result).toMatchObject({coverageStale: false, discrepancyAcceptanceRequired: true, lifecycleStatus: 'verified'});
    expect(JSON.parse(result.canonicalLedgerJson).occurrences[0]).toMatchObject({verification_state: 'verified', disposition: 'active'});
    expect((await pool.query('select * from statkeeper_revision_verifications')).rows).toMatchObject([{
      command_id: verify.commandId, verified_by_account_id: ids.statkeeperAccount, verified_at: expect.any(Date),
      ledger_basis_hash: result.ledgerBasisHash, projection_hash: result.projectionHash, projector_identity: result.projector_identity,
      reconciliation: result.teams, warnings: result.warnings, line_expectations: [
        {playerId: ids.playerA, lineId, version: 0}, {playerId: ids.playerB, lineId: null, version: null}]
    }]);
    expect((await pool.query('select points,version from player_stat_lines')).rows).toEqual([{points: 9, version: 0}]);
    const voided = await createStatkeeperOccurrenceCorrectionService(new PostgresStatkeeperOccurrenceCorrectionStore(pool))(correctionCommand('void_statkeeper_occurrence', captured.occurrenceRevisionId, {expectedLedgerVersion: 8}));
    const changed = await preview();
    expect(changed).toMatchObject({lifecycleStatus: 'in_review', coverageStale: true});
    expect(JSON.parse(changed.canonicalLedgerJson).occurrences[0]).toMatchObject({verification_state: 'recorded', disposition: 'void',
      occurrence_revision_id: voided.occurrenceRevisionId});
    // Re-verification attests the new void revision as well as a new active play.
    await createStatkeeperOccurrenceRecordService(new PostgresStatkeeperOccurrenceStore(pool))({
      ...command(randomUUID(), randomUUID()), expectedLedgerVersion: 9
    });
    await review(coverageCommand(10));
    await review(verifyCommand(11));
    const verifiedAgain = JSON.parse((await preview()).canonicalLedgerJson).occurrences;
    expect(verifiedAgain).toEqual(expect.arrayContaining([
      expect.objectContaining({verification_state: 'verified', disposition: 'void', occurrence_revision_id: voided.occurrenceRevisionId}),
      expect.objectContaining({verification_state: 'verified', disposition: 'active'})]));
    expect((await pool.query('select count(*)::int as total from statkeeper_verified_occurrences')).rows[0].total).toBe(3);

    await pool.query('update league_statkeeper_assignments set revoked_at = now(), revoked_by_account_id = $1 where id = $2',
      [ids.adminAccount, ids.statkeeperAssignment]);
    expect(await review(verify)).toEqual({...accepted, receiptReused: true});
    await expect(review({...verify, expectedLedgerVersion: 12})).rejects.toMatchObject({report: {violatedRule: 'command.idempotency'}});
    await expect(review({...verify, gameId: randomUUID()})).rejects.toThrow();
    await expect(review(verifyCommand(12))).rejects.toMatchObject({report: {violatedRule: 'authorization.statkeeper_or_league_admin_required'}});
  });

  it('rolls back verification, receipt and audit if occurrence attestations cannot be saved', async () => {
    await service()(command(randomUUID()));
    await reviewService()(reviewCommand(3));
    await reviewService()(coverageCommand(4));
    const before = await state();
    const verification = verifyCommand(5);
    await pool.query('alter table statkeeper_verified_occurrences add constraint test_attestation_failure check (false)');
    try {
      await expect(reviewService()(verification)).rejects.toMatchObject({code: '23514'});
    } finally { await pool.query('alter table statkeeper_verified_occurrences drop constraint test_attestation_failure'); }
    expect(await state()).toEqual(before);
    expect((await pool.query('select command_id from statkeeper_revision_verifications')).rows).toEqual([]);
    expect((await pool.query('select id from audit_records where action = $1', [verification.type])).rows).toEqual([]);
    expect((await preview()).readyForVerification).toBe(true);
    expect(await reviewService()(verification)).toMatchObject({receiptReused: false});
  });

  it('preserves active credits, invalidates reviewed coverage and records private participation history', async () => {
    const replace = createStatkeeperParticipationService(new PostgresStatkeeperParticipationStore(pool));
    const captured = await service()(command(randomUUID()));
    await reviewService()(reviewCommand(3));
    await reviewService()(coverageCommand(4));
    const before = await state();
    const beforeProjection = await preview();
    await expect(replace(ids.game, participationCommand(5, [ids.membershipA]))).rejects.toMatchObject({
      rule: 'statkeeper.participation.active_assignment', conflict: {occurrenceId: ids.occurrence, evidenceTimestampMs: 42000}
    });
    for (const invalid of [[ids.membershipB, ids.membershipB], [randomUUID()], []]) {
      await expect(replace(ids.game, participationCommand(5, invalid))).rejects.toThrow();
    }
    expect(await state()).toEqual(before);
    const change = participationCommand(5, [ids.membershipB]);
    const accepted = await replace(ids.game, change);
    expect(accepted.ledgerVersion).toBe(6);
    const after = await preview();
    expect(after.playerLines.map((p) => p.playerId)).toEqual([ids.playerA]);
    expect(after.coverageStale).toBe(true);
    expect(after.ledgerBasisHash).not.toBe(beforeProjection.ledgerBasisHash);
    expect((await pool.query('select actor_account_id, previous_dnp, replacement_dnp from statkeeper_participation_changes')).rows)
      .toEqual([{actor_account_id: ids.statkeeperAccount, previous_dnp: [], replacement_dnp: [ids.membershipB]}]);
    expect((await pool.query('select action from audit_records where action = $1', [change.type])).rows).toEqual([]);
    expect((await pool.query('select id from player_stat_lines')).rows).toEqual([]);
    expect(await state()).toMatchObject({lifecycle_status: 'in_review', progress_version: '0'});

    // Historical assignments remain durable after voiding, but only the latest revision blocks DNP.
    await createStatkeeperOccurrenceCorrectionService(new PostgresStatkeeperOccurrenceCorrectionStore(pool))({
      ...correctionCommand('void_statkeeper_occurrence', captured.occurrenceRevisionId), expectedLedgerVersion: 6
    });
    expect((await replace(ids.game, participationCommand(7, [ids.membershipA, ids.membershipB]))).ledgerVersion).toBe(8);
  });

  it('serializes competing participation edits, replays the accepted set after revocation and rejects changed retries', async () => {
    const replace = createStatkeeperParticipationService(new PostgresStatkeeperParticipationStore(pool));
    const first = participationCommand(2, [ids.membershipB,ids.membershipA]);
    const attempts = await Promise.allSettled([replace(ids.game, first), replace(ids.game, {...first, commandId: randomUUID()})]);
    expect(attempts.filter((a) => a.status === 'fulfilled')).toHaveLength(1);
    expect(attempts.find((a) => a.status === 'rejected')).toMatchObject({reason:{rule:'statkeeper.ledger.stale_version',currentLedgerVersion:3}});
    const commandId = (await pool.query('select command_id from statkeeper_participation_changes')).rows[0].command_id;
    await pool.query('update league_statkeeper_assignments set revoked_at = now(), revoked_by_account_id = $1 where id = $2',
      [ids.adminAccount, ids.statkeeperAssignment]);
    const retry = {...first, commandId, didNotPlayRosterMembershipIds:[ids.membershipA.toUpperCase(),ids.membershipB]};
    expect(await replace(ids.game, retry)).toMatchObject({ledgerVersion:3,receiptReused:true});
    await expect(replace(ids.game, {...retry, didNotPlayRosterMembershipIds:[]})).rejects.toMatchObject({rule:'command.idempotency'});
    await expect(replace(randomUUID(), retry)).rejects.toMatchObject({rule:'authorization.statkeeper_or_league_admin_required'});
    await expect(replace(ids.game, participationCommand(3, []))).rejects.toMatchObject({rule:'authorization.statkeeper_or_league_admin_required'});
    for (const status of ['verified', 'published', 'abandoned']) {
      await pool.query('update statkeeper_capture_sessions set lifecycle_status = $1 where id = $2', [status,ids.session]);
      await expect(replace(ids.game, {...participationCommand(3, []), actorAccountId:ids.adminAccount}))
        .rejects.toMatchObject({rule:'statkeeper.participation.state'});
    }
    expect(await state()).toMatchObject({ledger_version:'3',occurrence_count:0});
  });

  it('rolls back the DNP change, version and receipt if participation history cannot be appended', async () => {
    const replace = createStatkeeperParticipationService(new PostgresStatkeeperParticipationStore(pool));
    const before = await state();
    // Force the last write of the transaction to fail; earlier participant and receipt writes must roll back.
    await pool.query("alter table statkeeper_participation_changes add constraint test_history_failure check (false)");
    try {
      await expect(replace(ids.game, participationCommand(2, [ids.membershipA]))).rejects.toMatchObject({code: '23514'});
    } finally {
      await pool.query("alter table statkeeper_participation_changes drop constraint test_history_failure");
    }
    expect(await state()).toEqual(before);
    expect((await loadStatkeeperWorkbench(pool, ids.statkeeperAccount, ids.game)).participants.every(
      (p) => p.participationStatus === 'appeared')).toBe(true);
  });

  it('saves and resumes operational progress without altering ledger, coverage, occurrence history, or audits', async () => {
    await service()(command(randomUUID()));
    await reviewService()(reviewCommand(3)); await reviewService()(coverageCommand(4));
    const beforePreview = await preview();
    const audits = (await pool.query('select count(*)::int as count from audit_records')).rows[0].count;
    const progress = {type: 'save_statkeeper_progress' as const, commandId: randomUUID(), actorAccountId: ids.statkeeperAccount,
      captureSessionId: ids.session, expectedProgressVersion: 0, playbackOffsetMs: 91250,
      period: {kind: 'regulation' as const, ordinal: 2}, clock: {state: 'estimated' as const, remainingMs: 500000, reason: ' Écran flou '}, selectedSeasonTeamId: ids.seasonTeamB};
    const save = createStatkeeperProgressService(new PostgresStatkeeperProgressStore(pool));
    expect(await save(progress)).toMatchObject({progressVersion: 1, receiptReused: false});
    expect(await save(progress)).toMatchObject({progressVersion: 1, receiptReused: true});
    const workbench = await loadStatkeeperWorkbench(pool, ids.statkeeperAccount, ids.game);
    expect(workbench.session).toMatchObject({ledgerVersion: 5, progressVersion: 1,
      progress: {playbackOffsetMs: 91250, period: {kind:'regulation', ordinal:2}, clock: {state:'estimated', remainingMs:500000, reason:'Écran flou'}, selectedSeasonTeamId:ids.seasonTeamB}});
    expect(workbench.participants[0]).not.toHaveProperty('actorAccountId');
    expect((await preview()).projectionHash).toBe(beforePreview.projectionHash);
    expect((await pool.query('select count(*)::int as count from audit_records')).rows[0].count).toBe(audits);
    await expect(save({...progress, commandId:randomUUID()})).rejects.toMatchObject({rule:'statkeeper.progress.stale_progress_version'});
    await expect(save({...progress, playbackOffsetMs:0})).rejects.toMatchObject({rule:'statkeeper.progress.stale_command_identity'});
    await expect(loadStatkeeperWorkbench(pool, randomUUID(), ids.game)).rejects.toMatchObject({rule:'authorization.statkeeper_or_league_admin_required'});
  });

  it('rejects invalid progress and rolls back progress if receipt persistence fails', async () => {
    const save = createStatkeeperProgressService(new PostgresStatkeeperProgressStore(pool));
    const progress = {type:'save_statkeeper_progress' as const, commandId:randomUUID(), actorAccountId:ids.statkeeperAccount,
      captureSessionId:ids.session, expectedProgressVersion:0, playbackOffsetMs:1000, period:{kind:'regulation' as const,ordinal:1},
      clock:{state:'exact' as const,remainingMs:500000}, selectedSeasonTeamId:ids.seasonTeamA};
    const before = await state();
    await expect(save({...progress, clock:{state:'unavailable',reason:''}})).rejects.toMatchObject({rule:'statkeeper.progress.invalid'});
    await expect(save({...progress, period:{kind:'regulation',ordinal:5}})).rejects.toMatchObject({rule:'statkeeper.progress.invalid'});
    await expect(save({...progress, clock:{state:'exact',remainingMs:600001}})).rejects.toMatchObject({rule:'statkeeper.progress.invalid'});
    await expect(save({...progress, selectedSeasonTeamId:randomUUID()})).rejects.toMatchObject({rule:'statkeeper.progress.invalid'});
    await expect(save({...progress, actorAccountId:randomUUID()})).rejects.toMatchObject({rule:'authorization.statkeeper_or_league_admin_required'});
    expect(await state()).toEqual(before);
    const failing = {transaction: <T>(work: Parameters<PostgresStatkeeperProgressStore['transaction']>[0]) =>
      new PostgresStatkeeperProgressStore(pool).transaction((tx) => work({
        lockCommand: tx.lockCommand.bind(tx), findReceipt: tx.findReceipt.bind(tx), lockProgress: tx.lockProgress.bind(tx), hasAuthority: tx.hasAuthority.bind(tx),
        persist: async (...args: Parameters<typeof tx.persist>) => {await tx.persist(...args); throw new Error('late receipt failure');}
      })) as Promise<T>};
    await expect(createStatkeeperProgressService(failing)(progress)).rejects.toThrow('late receipt failure');
    expect(await state()).toEqual(before);
    const race = await Promise.allSettled([save(progress),save({...progress,commandId:randomUUID(),playbackOffsetMs:2000})]);
    expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(race.find((r) => r.status === 'rejected')).toMatchObject({reason:{rule:'statkeeper.progress.stale_progress_version'}});
    expect(await state()).toMatchObject({ledger_version:before.ledger_version,progress_version:'1'});
  });
});
