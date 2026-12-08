import type {Pool, PoolClient} from 'pg';
import {hasStatkeeperAccess} from '@/courtside/core/statkeeper-authority';
import type {ParticipationConflict, ParticipationResult, ParticipationStore, ParticipationTransaction} from '@/courtside/services/replace-statkeeper-participation';
import {loadStatkeeperAuthority} from './statkeeper-authority';

class Transaction implements ParticipationTransaction {
  constructor(private readonly client: PoolClient) {}
  async lockCommand(id: string) {
    await this.client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [id]);
  }
  async lockSession(id: string, gameId: string) {
    const row = (await this.client.query<{leagueId: string; workingRevisionId: string; status: string; ledgerVersion: string}>(`
      select s.league_id as "leagueId", s.working_revision_id as "workingRevisionId",
        s.lifecycle_status as status, h.ledger_version as "ledgerVersion"
      from statkeeper_capture_sessions s join statkeeper_event_ledger_heads h on h.capture_session_id = s.id
      where s.id = $1 and s.game_id = $2 for update of s, h`, [id, gameId])).rows[0];
    return row ? {...row, ledgerVersion: Number(row.ledgerVersion)} : null;
  }
  async findReceipt(id: string) {
    return (await this.client.query<{commandType: string; payloadHash: string; result: ParticipationResult}>(
      'select command_type as "commandType", payload_hash as "payloadHash", result from command_receipts where command_id = $1', [id])).rows[0] ?? null;
  }
  async hasAuthority(leagueId: string, actorId: string) {
    return hasStatkeeperAccess(await loadStatkeeperAuthority(this.client, leagueId, actorId));
  }
  async readParticipants(sessionId: string) {
    return (await this.client.query<{id: string; didNotPlay: boolean}>(`select roster_membership_id as id,
      participation_status = 'did_not_play' as "didNotPlay" from statkeeper_event_ledger_participants
      where capture_session_id = $1`, [sessionId])).rows;
  }
  async findActiveAssignment(sessionId: string, dnp: readonly string[]) {
    return (await this.client.query<ParticipationConflict>(`with latest as (
      select distinct on (occurrence_id) occurrence_id, occurrence_revision_id, disposition,
        (canonical_payload::jsonb ->> 'evidence_timestamp_ms')::float8 as evidence_timestamp_ms
      from statkeeper_occurrence_revisions where capture_session_id = $1 order by occurrence_id, revision_number desc)
      select r.occurrence_id as "occurrenceId", r.evidence_timestamp_ms as "evidenceTimestampMs",
        a.roster_membership_id as "rosterMembershipId" from latest r
      join statkeeper_statistical_events e using (occurrence_revision_id)
      join statkeeper_statistical_event_assignments a on a.event_id = e.id
      where r.disposition = 'active' and a.roster_membership_id = any($2::uuid[])
      order by r.evidence_timestamp_ms, r.occurrence_id, a.roster_membership_id limit 1`, [sessionId, dnp])).rows[0] ?? null;
  }
  async persist(...[cmd, revisionId, previousDnp, hash, result]: Parameters<ParticipationTransaction['persist']>) {
    const {captureSessionId, didNotPlayRosterMembershipIds: dnp} = cmd;
    await this.client.query(`update statkeeper_event_ledger_participants
      set participation_status = case when roster_membership_id = any($2::uuid[]) then 'did_not_play' else 'appeared' end
      where capture_session_id = $1 and (participation_status = 'did_not_play') <> (roster_membership_id = any($2::uuid[]))`, [captureSessionId, dnp]);
    const head = await this.client.query(`update statkeeper_event_ledger_heads set ledger_version = ledger_version + 1,
      updated_at = greatest(updated_at, now()) where capture_session_id = $1 and ledger_version = $2`, [captureSessionId, cmd.expectedLedgerVersion]);
    if (head.rowCount !== 1) throw new Error('Ledger changed during participation replacement');
    await this.client.query('update statkeeper_capture_sessions set updated_at = greatest(updated_at, now()) where id = $1', [captureSessionId]);
    await this.client.query(`insert into command_receipts (command_id, command_type, payload_hash, result, created_at)
      values ($1,$2,$3,$4::jsonb,now())`, [cmd.commandId, cmd.type, hash, JSON.stringify(result)]);
    await this.client.query(`insert into statkeeper_participation_changes
      (command_id, capture_session_id, working_revision_id, ledger_version, actor_account_id, previous_dnp, replacement_dnp)
      values ($1,$2,$3,$4,$5,$6,$7)`, [cmd.commandId,captureSessionId,revisionId,result.ledgerVersion,cmd.actorAccountId,previousDnp,dnp]);
  }
}
export class PostgresStatkeeperParticipationStore implements ParticipationStore {
  constructor(private readonly pool: Pool) {}
  async transaction<T>(work: (tx: ParticipationTransaction) => Promise<T>) {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const result = await work(new Transaction(client));
      await client.query('commit');
      return result;
    } catch (error) { await client.query('rollback'); throw error; }
    finally { client.release(); }
  }
}
