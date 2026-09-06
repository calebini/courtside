import type {Pool, PoolClient} from 'pg';
import {hasStatkeeperAccess} from '@/courtside/core/statkeeper-authority';
import type {StatkeeperProgressResult, StatkeeperProgressStore, StatkeeperProgressTransaction} from '@/courtside/services/save-statkeeper-progress';
import {loadStatkeeperAuthority} from './statkeeper-authority';

class ProgressTransaction implements StatkeeperProgressTransaction {
  constructor(private readonly client: PoolClient) {}
  async lockCommand(id: string) { await this.client.query('select pg_advisory_xact_lock(hashtextextended($1,0))', [id]); }
  async findReceipt(id: string) {
    const row = (await this.client.query<{command_type: string; payload_hash: string; result: StatkeeperProgressResult}>(
      'select command_type, payload_hash, result from command_receipts where command_id = $1', [id])).rows[0];
    return row ? {commandType: row.command_type, payloadHash: row.payload_hash, result: row.result} : null;
  }
  async hasAuthority(leagueId: string, accountId: string) { return hasStatkeeperAccess(await loadStatkeeperAuthority(this.client, leagueId, accountId)); }
  async lockProgress(id: string) {
    const row = (await this.client.query<{
      league_id: string; lifecycle_status: string; progress_version: string; home_season_team_id: string; away_season_team_id: string;
      regulation_period_count: string; regulation_period_duration_ms: string; overtime_period_duration_ms: string;
    }>(`select s.league_id, s.lifecycle_status, s.progress_version, s.home_season_team_id, s.away_season_team_id,
      p.regulation_period_count, p.regulation_period_duration_ms, p.overtime_period_duration_ms
      from statkeeper_capture_sessions s join league_statkeeping_profile_versions p on p.id = s.profile_version_id
      where s.id = $1 for update of s`, [id])).rows[0];
    return row ? {leagueId: row.league_id, lifecycleStatus: row.lifecycle_status, progressVersion: Number(row.progress_version),
      homeSeasonTeamId: row.home_season_team_id, awaySeasonTeamId: row.away_season_team_id,
      regulationPeriodCount: Number(row.regulation_period_count), regulationPeriodDurationMs: Number(row.regulation_period_duration_ms),
      overtimePeriodDurationMs: Number(row.overtime_period_duration_ms)} : null;
  }
  async persist(command: Parameters<StatkeeperProgressTransaction['persist']>[0], hash: string, result: StatkeeperProgressResult, now: Date) {
    const clock = command.clock;
    const changed = await this.client.query(`update statkeeper_capture_sessions set progress_version = progress_version + 1,
      playback_offset_ms = $3, active_period_kind = $4, active_period_ordinal = $5, active_clock_state = $6,
      active_clock_remaining_ms = $7, active_clock_reason = $8, selected_season_team_id = $9, updated_at = greatest(updated_at, $10)
      where id = $1 and progress_version = $2`, [command.captureSessionId, command.expectedProgressVersion, command.playbackOffsetMs,
      command.period.kind, command.period.ordinal, clock.state, clock.state === 'unavailable' ? null : clock.remainingMs,
      'reason' in clock ? clock.reason ?? null : null, command.selectedSeasonTeamId, now]);
    if (changed.rowCount !== 1) throw new Error('Progress changed concurrently');
    await this.client.query('insert into command_receipts (command_id, command_type, payload_hash, result, created_at) values ($1,$2,$3,$4::jsonb,$5)',
      [command.commandId, command.type, hash, JSON.stringify(result), now]);
  }
}
export class PostgresStatkeeperProgressStore implements StatkeeperProgressStore {
  constructor(private readonly pool: Pool) {}
  async transaction<T>(work: (tx: StatkeeperProgressTransaction) => Promise<T>) {
    const client = await this.pool.connect();
    try { await client.query('begin'); const result = await work(new ProgressTransaction(client)); await client.query('commit'); return result; }
    catch (error) { await client.query('rollback'); throw error; } finally { client.release(); }
  }
}
