import {RuleViolation} from '@/courtside/core/errors';
import {statkeeperCanonicalHash} from '@/courtside/core/statkeeper-canonical-json';
import type {StatkeeperClockAnnotation, StatkeeperPeriod} from '@/courtside/core/statkeeper-event-ledger';

export interface StatkeeperProgress {
  readonly playbackOffsetMs: number;
  readonly period: StatkeeperPeriod;
  readonly clock: StatkeeperClockAnnotation;
  readonly selectedSeasonTeamId: string | null;
}
export interface SaveStatkeeperProgressCommand extends StatkeeperProgress {
  readonly type: 'save_statkeeper_progress'; readonly commandId: string; readonly actorAccountId: string;
  readonly captureSessionId: string; readonly expectedProgressVersion: number;
}
export interface StatkeeperProgressResult {
  readonly captureSessionId: string; readonly progressVersion: number; readonly progress: StatkeeperProgress; readonly receiptReused: boolean;
}
export interface StatkeeperProgressTransaction {
  lockCommand(id: string): Promise<void>;
  findReceipt(id: string): Promise<{commandType: string; payloadHash: string; result: StatkeeperProgressResult} | null>;
  lockProgress(id: string): Promise<{
    leagueId: string; lifecycleStatus: string; progressVersion: number; homeSeasonTeamId: string; awaySeasonTeamId: string;
    regulationPeriodCount: number; regulationPeriodDurationMs: number; overtimePeriodDurationMs: number;
  } | null>;
  hasAuthority(leagueId: string, accountId: string): Promise<boolean>;
  persist(command: SaveStatkeeperProgressCommand, hash: string, result: StatkeeperProgressResult, now: Date): Promise<void>;
}
export interface StatkeeperProgressStore {
  transaction<T>(work: (tx: StatkeeperProgressTransaction) => Promise<T>): Promise<T>;
}
function uuid(v: unknown) {
  if (typeof v !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v)) throw new RuleViolation('statkeeper.progress.identity', 'Invalid progress identity');
  return v.toLowerCase();
}
function integer(v: unknown) {
  if (!Number.isSafeInteger(v) || (v as number) < 0) throw new RuleViolation('statkeeper.progress.invalid', 'Progress requires nonnegative safe integers');
  return v as number;
}
export function createStatkeeperProgressService(store: StatkeeperProgressStore) {
  return async (raw: SaveStatkeeperProgressCommand): Promise<StatkeeperProgressResult> => {
    if (raw.type !== 'save_statkeeper_progress') throw new RuleViolation('statkeeper.progress.invalid', 'Unsupported progress command');
    const period = {kind: raw.period?.kind, ordinal: integer(raw.period?.ordinal)};
    if (!['regulation', 'overtime'].includes(period.kind) || !period.ordinal) throw new RuleViolation('statkeeper.progress.invalid', 'Invalid Period');
    if (!raw.clock || !['exact', 'estimated', 'unavailable'].includes(raw.clock.state)) throw new RuleViolation('statkeeper.progress.invalid', 'Invalid clock');
    const reasonInput = 'reason' in raw.clock ? raw.clock.reason : null;
    if (reasonInput != null && typeof reasonInput !== 'string') throw new RuleViolation('statkeeper.progress.invalid', 'Invalid clock reason');
    const reason = reasonInput?.trim().normalize('NFC') || null;
    if ((reason && [...reason].length > 500) || (raw.clock.state === 'unavailable' && !reason)) throw new RuleViolation('statkeeper.progress.invalid', 'Unavailable clock requires a reason');
    const clock: StatkeeperClockAnnotation = raw.clock.state === 'unavailable' ? {state: 'unavailable', reason: reason!}
      : raw.clock.state === 'exact' ? {state: 'exact', remainingMs: integer(raw.clock.remainingMs)}
        : {state: 'estimated', remainingMs: integer(raw.clock.remainingMs), reason};
    const command: SaveStatkeeperProgressCommand = {type: 'save_statkeeper_progress', commandId: uuid(raw.commandId), actorAccountId: uuid(raw.actorAccountId),
      captureSessionId: uuid(raw.captureSessionId), expectedProgressVersion: integer(raw.expectedProgressVersion),
      playbackOffsetMs: integer(raw.playbackOffsetMs), period, clock, selectedSeasonTeamId: raw.selectedSeasonTeamId === null ? null : uuid(raw.selectedSeasonTeamId)};
    const hash = statkeeperCanonicalHash({type: command.type, actorAccountId: command.actorAccountId, captureSessionId: command.captureSessionId,
      expectedProgressVersion: command.expectedProgressVersion, playbackOffsetMs: command.playbackOffsetMs, period, clock, selectedSeasonTeamId: command.selectedSeasonTeamId});
    return store.transaction(async (tx) => {
      await tx.lockCommand(command.commandId);
      const receipt = await tx.findReceipt(command.commandId);
      if (receipt) {
        if (receipt.commandType !== command.type || receipt.payloadHash !== hash) throw new RuleViolation('statkeeper.progress.stale_command_identity', 'Progress command was reused with different content');
        return {...receipt.result, receiptReused: true};
      }
      const session = await tx.lockProgress(command.captureSessionId);
      if (!session || !await tx.hasAuthority(session.leagueId, command.actorAccountId)) throw new RuleViolation('authorization.statkeeper_or_league_admin_required', 'Capture authority required');
      if (!['capturing', 'in_review', 'verified'].includes(session.lifecycleStatus)) throw new RuleViolation('statkeeper.progress.state', 'Session is not resumable');
      if (session.progressVersion !== command.expectedProgressVersion) throw new RuleViolation('statkeeper.progress.stale_progress_version', `Progress changed; current version ${session.progressVersion}`);
      if (session.progressVersion === Number.MAX_SAFE_INTEGER) throw new RuleViolation('statkeeper.progress.invalid', 'Progress version limit reached');
      if (period.kind === 'regulation' && period.ordinal > session.regulationPeriodCount) throw new RuleViolation('statkeeper.progress.invalid', 'Period exceeds configured duration');
      const duration = period.kind === 'regulation' ? session.regulationPeriodDurationMs : session.overtimePeriodDurationMs;
      if ((clock.state !== 'unavailable' && clock.remainingMs > duration)
        || (command.selectedSeasonTeamId !== null && ![session.homeSeasonTeamId, session.awaySeasonTeamId].includes(command.selectedSeasonTeamId))) {
        throw new RuleViolation('statkeeper.progress.invalid', 'Progress must match session clock and Teams');
      }
      const progress = {playbackOffsetMs: command.playbackOffsetMs, period, clock, selectedSeasonTeamId: command.selectedSeasonTeamId};
      const result = {captureSessionId: command.captureSessionId, progressVersion: session.progressVersion + 1, progress, receiptReused: false};
      await tx.persist(command, hash, result, new Date());
      return result;
    });
  };
}
