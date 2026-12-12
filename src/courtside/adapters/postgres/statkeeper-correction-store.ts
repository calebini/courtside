import {randomUUID} from 'node:crypto';
import type {Pool, PoolClient} from 'pg';
import {hasStatkeeperAccess} from '@/courtside/core/statkeeper-authority';
import type {CorrectionHead, CorrectionResult, CorrectionStore, CorrectionTransaction} from '@/courtside/services/manage-statkeeper-correction';
import {loadStatkeeperAuthority} from './statkeeper-authority';

class Transaction implements CorrectionTransaction {
  constructor(private readonly client: PoolClient) {}

  async lockCommand(id: string) {
    await this.client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [id]);
  }

  async findReceipt(id: string) {
    return (await this.client.query<{commandType: string; payloadHash: string; result: CorrectionResult}>(
      'select command_type as "commandType", payload_hash as "payloadHash", result from command_receipts where command_id = $1',
      [id])).rows[0] ?? null;
  }

  async lockSession(id: string, gameId: string) {
    const head = (await this.client.query<Omit<CorrectionHead, 'isCurrentCorrection'>>(
      `select s.league_id as "leagueId", s.lifecycle_status as "lifecycleStatus",
        s.working_revision_id as "workingRevisionId", h.ledger_version::float8 as "ledgerVersion",
        s.latest_publication_id as "publicationId", s.latest_published_revision_id as "publishedRevisionId"
       from statkeeper_capture_sessions s join statkeeper_event_ledger_heads h on h.capture_session_id = s.id
       where s.id = $1 and s.game_id = $2 and h.game_id = s.game_id for update of s, h`, [id, gameId])).rows[0];
    if (!head) return null;
    const active = await this.client.query(`select 1 from statkeeper_correction_revisions r
      where r.capture_session_id = $1 and r.working_revision_id = $2 and r.base_publication_id = $3
        and not exists (select 1 from statkeeper_correction_discards d where d.working_revision_id = r.working_revision_id)`,
    [id, head.workingRevisionId, head.publicationId]);
    return {...head, isCurrentCorrection: active.rowCount === 1};
  }

  async hasAuthority(leagueId: string, actorId: string) {
    return hasStatkeeperAccess(await loadStatkeeperAuthority(this.client, leagueId, actorId, true));
  }

  async persist(...[cmd, prior, result, hash]: Parameters<CorrectionTransaction['persist']>) {
    const id = cmd.captureSessionId;
    const opened = cmd.type === 'begin_statkeeper_correction';
    const changed = await this.client.query(`update statkeeper_event_ledger_heads
      set ledger_version = ledger_version + 1, updated_at = greatest(updated_at, now())
      where capture_session_id = $1 and ledger_version = $2`, [id, cmd.expectedLedgerVersion]);
    if (changed.rowCount !== 1) throw new Error('Locked correction ledger changed');

    await this.client.query(`insert into command_receipts (command_id, command_type, payload_hash, result, created_at)
      values ($1,$2,$3,$4::jsonb,now())`, [cmd.commandId, cmd.type, hash, JSON.stringify(result)]);
    if (opened) {
      await this.client.query(`insert into statkeeper_correction_revisions
        (working_revision_id, capture_session_id, base_publication_id, command_id, ledger_version)
        values ($1,$2,$3,$4,$5)`, [result.workingRevisionId, id, result.publicationId, cmd.commandId, result.ledgerVersion]);
    } else {
      await this.client.query(`insert into statkeeper_correction_discards
        (working_revision_id, capture_session_id, command_id, ledger_version) values ($1,$2,$3,$4)`,
      [prior.workingRevisionId, id, cmd.commandId, result.ledgerVersion]);
    }

    // Only participation and the coverage summary are mutable. Restore from the exact published
    // ledger. Occurrences, possession and coverage history follow the working revision pointer.
    await this.client.query(`update statkeeper_event_ledger_participants m set participation_status = item->>'status'
      from statkeeper_publications p, jsonb_array_elements(p.canonical_ledger::jsonb->'participation') item
      where p.publication_id = $2 and p.capture_session_id = $1 and m.capture_session_id = p.capture_session_id
        and m.roster_membership_id = (item->>'roster_membership_id')::uuid
        and m.participation_status <> item->>'status'`, [id, result.publicationId]);
    await this.client.query(`update statkeeper_capture_session_coverage c set review_status = item->>'status'
      from statkeeper_publications p, jsonb_array_elements(p.canonical_ledger::jsonb->'coverage') item
      where p.publication_id = $2 and p.capture_session_id = $1 and c.capture_session_id = p.capture_session_id
        and c.coverage_group_key = item->>'coverage_group_key' and c.review_status <> item->>'status'`, [id, result.publicationId]);
    const updated = await this.client.query(`update statkeeper_capture_sessions
      set lifecycle_status = $2, working_revision_id = $3, updated_at = greatest(updated_at, now())
      where id = $1 and working_revision_id = $4 and latest_publication_id = $5`,
    [id, result.lifecycleStatus, result.workingRevisionId, prior.workingRevisionId, result.publicationId]);
    if (updated.rowCount !== 1) throw new Error('Correction lost its publication basis');
    await this.client.query(`insert into audit_records
      (id, league_id, actor_account_id, action, entity_type, entity_id, previous_value, new_value, reason, created_at)
      values ($1,$2,$3,$4,'CaptureSession',$5,$6::jsonb,$7::jsonb,$8,now())`,
    [randomUUID(), prior.leagueId, cmd.actorAccountId, cmd.type, id,
      JSON.stringify({lifecycleStatus: prior.lifecycleStatus, ledgerVersion: prior.ledgerVersion,
        publicationId: prior.publicationId, workingRevisionId: prior.workingRevisionId}),
      JSON.stringify({...result, commandId: cmd.commandId}), cmd.reason]);
  }
}

export class PostgresStatkeeperCorrectionStore implements CorrectionStore {
  constructor(private readonly pool: Pool) {}

  async transaction<T>(work: (tx: CorrectionTransaction) => Promise<T>) {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const result = await work(new Transaction(client));
      await client.query('commit');
      return result;
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally { client.release(); }
  }
}
