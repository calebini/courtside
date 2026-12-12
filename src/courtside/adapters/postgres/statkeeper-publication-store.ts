import {randomUUID} from 'node:crypto';
import type {Pool, PoolClient} from 'pg';
import {loadStatkeeperAuthority} from './statkeeper-authority';
import {hasStatkeeperAccess} from '@/courtside/core/statkeeper-authority';
import {RuleViolation} from '@/courtside/core/errors';
import type {PreviousPublication, PublicationResult, PublicationStore, PublicationTarget, PublicationTransaction,
  PublishStatkeeperCommand, Verification, VerifiedPublicationBasis} from '@/courtside/services/publish-statkeeper-revision';
import {PostgresStatkeeperReviewTransaction} from './statkeeper-review-store';

class Publication implements PublicationTransaction {
  private readonly review: PostgresStatkeeperReviewTransaction;
  constructor(private readonly client: PoolClient) {
    this.review = new PostgresStatkeeperReviewTransaction(client, false);
  }
  lockCommand(id: string) { return this.review.lockCommand(id); }
  async hasAuthority(leagueId: string, accountId: string) {
    return hasStatkeeperAccess(await loadStatkeeperAuthority(this.client, leagueId, accountId, true));
  }

  async lockSession(id: string, gameId: string) {
    const row = (await this.client.query<{league_id: string; lifecycle_status: string; ledger_version: string}>(
      `select s.league_id, s.lifecycle_status, h.ledger_version
       from statkeeper_capture_sessions s join statkeeper_event_ledger_heads h on h.capture_session_id = s.id
       where s.id = $1 and s.game_id = $2 and h.game_id = s.game_id for update of s, h`, [id, gameId])).rows[0];
    return row ? {leagueId: row.league_id, lifecycleStatus: row.lifecycle_status, ledgerVersion: Number(row.ledger_version)} : null;
  }

  async findReceipt(id: string) {
    return (await this.client.query<{commandType: string; payloadHash: string; result: PublicationResult}>(
      'select command_type as "commandType", payload_hash as "payloadHash", result from command_receipts where command_id = $1',
      [id])).rows[0] ?? null;
  }

  async loadLockedBasis(command: PublishStatkeeperCommand) {
    const {gameId, captureSessionId, expectedLedgerVersion} = command;
    const game = await this.client.query<{latest_publication_id: string | null}>(
      `select s.latest_publication_id from games g join statkeeper_capture_sessions s on s.game_id = g.id
      where g.id = $1 and s.id = $2 and g.status in ('final','forfeit') and g.competition_eligibility_at = s.eligibility_at
      and g.season_id = s.season_id and g.home_season_team_id = s.home_season_team_id
      and g.away_season_team_id = s.away_season_team_id for update of g`,
    [gameId, captureSessionId]);
    if (!game.rowCount) throw new RuleViolation('statkeeper.publication.stale_game', 'Completed game context changed');
    const session = await this.review.loadSession(captureSessionId);
    if (!session) throw new Error('Locked publication session unavailable');
    const eligible = await this.client.query<{id: string; player_id: string; season_team_id: string}>(
      `select m.id, m.player_id, m.season_team_id from games g join roster_memberships m on m.season_id = g.season_id
       where g.id = $1 and m.season_team_id in (g.home_season_team_id, g.away_season_team_id)
       and m.effective_from <= g.competition_eligibility_at and (m.effective_until is null or m.effective_until > g.competition_eligibility_at)
       order by m.id for share of m`, [gameId]);
    const participants = session.basis.context.participants;
    if (participants.length !== eligible.rowCount || eligible.rows.some(m => !participants.some(p =>
      p.rosterMembershipId === m.id && p.playerId === m.player_id && p.seasonTeamId === m.season_team_id))) {
      throw new RuleViolation('statkeeper.publication.stale_roster', 'Eligible memberships changed');
    }
    const verification = (await this.client.query<Verification>(
      `select ledger_basis_hash as "ledgerBasisHash", projection_hash as "projectionHash",
        projector_identity as "projectorIdentity", line_expectations as "lineExpectations"
       from statkeeper_revision_verifications where capture_session_id = $1 and ledger_version = $2 and working_revision_id = $3`,
      [captureSessionId, expectedLedgerVersion, session.basis.workingRevisionId])).rows[0];
    if (!verification) throw new RuleViolation('statkeeper.publication.stale_basis', 'Missing current verification');
    const previous = await this.previousPublication(command, session.basis.workingRevisionId, game.rows[0]!.latest_publication_id);
    return {session, verification, previous};
  }

  private async previousPublication(command: PublishStatkeeperCommand, revisionId: string, latest: string | null) {
    // The session and Game are locked. Follow the verified publication chain, never a
    // client-supplied predecessor or an arbitrary older snapshot for this Game.
    const source = (await this.client.query<{publication_id: string}>(
      'select publication_id from statkeeper_publication_sources where game_id = $1 order by verified_ledger_version desc limit 1',
      [command.gameId])).rows[0];
    if ((source?.publication_id ?? null) !== latest) {
      throw new RuleViolation('statkeeper.publication.stale_lines', 'The Game publication changed');
    }
    if (!latest) return null;
    const previous = (await this.client.query<PreviousPublication>(
      `select p.publication_id as "publicationId", v.line_expectations as "lineExpectations",
         array(select line->>'player_id' from jsonb_array_elements(p.canonical_projection::jsonb->'player_lines') line)
           as "appearedPlayerIds"
       from statkeeper_publications p
       join statkeeper_publication_sources s on s.publication_id = p.publication_id
       join statkeeper_revision_verifications v on v.capture_session_id = s.capture_session_id
         and v.ledger_version = s.verified_ledger_version
       join statkeeper_correction_revisions r on r.capture_session_id = s.capture_session_id
         and r.base_publication_id = p.publication_id
       where p.publication_id = $1 and s.capture_session_id = $2 and r.working_revision_id = $3
         and s.verified_ledger_version < $4
         and not exists (select 1 from statkeeper_correction_discards d
           where d.capture_session_id = r.capture_session_id and d.working_revision_id = r.working_revision_id)`,
      [latest, command.captureSessionId, revisionId, command.expectedLedgerVersion])).rows[0];
    if (!previous) throw new RuleViolation('statkeeper.publication.stale_basis', 'The correction has no current publication basis');
    return previous;
  }

  async lockPublicationTargets(gameId: string) {
    return (await this.client.query<PublicationTarget>(
      `select player_id as "playerId", id as "lineId", roster_membership_id as "rosterMembershipId",
        season_team_id as "seasonTeamId", source_kind as "sourceKind", publication_id as "publicationId",
        points, completeness_status as completeness, verification_status as verification, version,
        coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'statKey', v.stat_key,
          'recordedValue', v.recorded_value, 'coverageStatus', v.coverage_status) order by v.stat_key)
          from player_stat_values v where v.player_stat_line_id = l.id and v.publication_id = l.publication_id), '[]') as values
       from player_stat_lines l where game_id = $1 order by player_id for update of l`, [gameId])).rows;
  }

  async saveSnapshot({command, session, projection, result, publishedAt, previousPublicationId}: VerifiedPublicationBasis) {
    await this.client.query(`insert into statkeeper_publication_sources
      (publication_id, capture_session_id, game_id, profile_version_id, verified_ledger_version) values ($1,$2,$3,$4,$5)`,
    [result.publicationId, command.captureSessionId, command.gameId, session.basis.context.profileVersionId, projection.ledgerVersion]);
    await this.client.query(`insert into statkeeper_publications
      (publication_id, capture_session_id, working_revision_id, command_id, published_by_account_id, published_at,
       canonical_ledger, canonical_projection, discrepancy_accepted, discrepancy_reason, previous_publication_id)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [result.publicationId, command.captureSessionId, session.basis.workingRevisionId, command.commandId, command.actorAccountId,
      publishedAt, projection.canonicalLedgerJson, projection.canonicalProjectionJson, result.discrepancyAccepted, result.reason,
      previousPublicationId]);
  }

  private async audit(basis: VerifiedPublicationBasis, action: string, entity: string, id: string,
    previous: unknown, next: unknown, reason: string | null = null) {
    const auditId = randomUUID();
    await this.client.query(`insert into audit_records
      (id, league_id, actor_account_id, action, entity_type, entity_id, previous_value, new_value, reason, created_at)
      values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10)`, [auditId, basis.session.leagueId,
      basis.command.actorAccountId, action, entity, id, JSON.stringify(previous), JSON.stringify(next), reason, basis.publishedAt]);
    return auditId;
  }

  async applyVerifiedProjection(basis: VerifiedPublicationBasis, targets: PublicationTarget[]) {
    const {session, command, projection, result, publishedAt} = basis;
    const applied = [];
    const existing = new Map(targets.map(t => [t.playerId, t]));
    // A prior Statkeeper line for a nonparticipant retains its identity and history.
    // Advance the pointer to an empty value set. Never create a DNP line or a zero.
    const inactive = session.basis.context.participants
      .filter(p => p.participationStatus === 'did_not_play' && existing.get(p.playerId)?.sourceKind === 'statkeeper')
      .map(p => ({playerId: p.playerId, rosterMembershipId: p.rosterMembershipId, seasonTeamId: p.seasonTeamId,
        completeness: 'partial' as const, values: []}));
    for (const line of [...projection.playerLines, ...inactive]) {
      const prior = existing.get(line.playerId);
      const lineId = prior?.lineId ?? randomUUID();
      const changed = prior
        ? await this.client.query(`update player_stat_lines set source_kind = 'statkeeper', publication_id = $3, points = null,
          verification_status = 'confirmed', completeness_status = $4, version = version + 1, updated_at = $5
          where id = $1 and version = $2 and source_kind = $6 and publication_id is not distinct from $7`,
        [lineId, prior.version, result.publicationId, line.completeness, publishedAt, prior.sourceKind, prior.publicationId])
        : await this.client.query(`insert into player_stat_lines
          (id, game_id, player_id, roster_membership_id, season_id, season_team_id, source_kind, publication_id,
           verification_status, completeness_status, created_at, updated_at)
          values ($1,$2,$3,$4,$5,$6,'statkeeper',$7,'confirmed',$8,$9,$9) on conflict (game_id, player_id) do nothing`,
        [lineId, command.gameId, line.playerId, line.rosterMembershipId, session.basis.seasonId, line.seasonTeamId,
          result.publicationId, line.completeness, publishedAt]);
      if (changed.rowCount !== 1) throw new RuleViolation('statkeeper.publication.stale_lines', 'A player statistic changed');
      const values = line.values.map(v => ({...v, id: randomUUID()}));
      if (values.length) await this.client.query(`insert into player_stat_values
        (id, player_stat_line_id, publication_id, profile_version_id, stat_key, recorded_value, coverage_status)
        select id, $1, $2, $3, "statKey", "recordedValue", "coverageStatus"
        from jsonb_to_recordset($4::jsonb) as v(id uuid, "statKey" text, "recordedValue" bigint, "coverageStatus" text)`,
      [lineId, result.publicationId, session.basis.context.profileVersionId, JSON.stringify(values)]);
      const mappings = values.flatMap(v => v.contributions.map(c => ({value_id: v.id, event_id: c.eventId})));
      if (mappings.length) await this.client.query(`insert into statkeeper_published_contributions
        select value_id, event_id from jsonb_to_recordset($1::jsonb) as c(value_id uuid, event_id uuid)`, [JSON.stringify(mappings)]);
      const version = prior ? prior.version + 1 : 0;
      const auditId = await this.audit(basis, 'publish_player_stat_line', 'PlayerStatLine', lineId, prior ?? null,
        {...line, values, lineId, verification: 'confirmed', sourceKind: 'statkeeper', publicationId: result.publicationId,
          version, points: null});
      applied.push({lineId, version, auditId, valueIds: values.map(v => v.id)});
    }
    return applied;
  }

  async complete(basis: VerifiedPublicationBasis, payloadHash: string) {
    const {command, session, projection, result, publishedAt} = basis;
    if (result.discrepancyAccepted) await this.audit(basis, 'accept_statkeeper_discrepancy', 'StatkeeperPublication',
      result.publicationId, null, {teams: projection.teams, ledgerBasisHash: projection.ledgerBasisHash,
        projectionHash: projection.projectionHash, discrepancyAccepted: true}, result.reason);
    const head = await this.client.query(`update statkeeper_event_ledger_heads set ledger_version = ledger_version + 1, updated_at = $3
      where capture_session_id = $1 and ledger_version = $2`, [command.captureSessionId, command.expectedLedgerVersion, publishedAt]);
    const updated = await this.client.query(`update statkeeper_capture_sessions set lifecycle_status = 'published',
      latest_publication_id = $2, latest_published_revision_id = working_revision_id, updated_at = $3
      where id = $1 and lifecycle_status = 'verified' and working_revision_id = $4
        and latest_publication_id is not distinct from $5`,
    [command.captureSessionId, result.publicationId, publishedAt, session.basis.workingRevisionId, basis.previousPublicationId]);
    if (head.rowCount !== 1 || updated.rowCount !== 1) throw new Error('Locked publication head changed');
    await this.audit(basis, command.type, 'CaptureSession', command.captureSessionId,
      {lifecycleStatus: 'verified', ledgerVersion: command.expectedLedgerVersion, publicationId: basis.previousPublicationId,
        workingRevisionId: session.basis.workingRevisionId}, result);
    await this.client.query(`insert into command_receipts (command_id, command_type, payload_hash, result, created_at)
      values ($1,$2,$3,$4::jsonb,$5)`, [command.commandId, command.type, payloadHash, JSON.stringify(result), publishedAt]);
  }
}

export class PostgresStatkeeperPublicationStore implements PublicationStore {
  constructor(private readonly pool: Pool) {}
  async transaction<T>(work: (tx: PublicationTransaction) => Promise<T>) {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const result = await work(new Publication(client));
      await client.query('commit');
      return result;
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally { client.release(); }
  }
}
