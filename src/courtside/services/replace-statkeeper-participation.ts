import {RuleViolation} from '@/courtside/core/errors';
import {statkeeperCanonicalHash} from '@/courtside/core/statkeeper-canonical-json';
import {normalizeDidNotPlayMembershipIds, sessionUuid} from '@/courtside/core/statkeeper-participation';

export interface ReplaceStatkeeperParticipationCommand {
  readonly type: 'replace_statkeeper_participation';
  readonly commandId: string;
  readonly captureSessionId: string;
  readonly actorAccountId: string;
  readonly expectedLedgerVersion: number;
  readonly didNotPlayRosterMembershipIds: readonly string[];
}
interface Session {
  leagueId: string;
  workingRevisionId: string;
  status: string;
  ledgerVersion: number;
}
export interface ParticipationResult {
  captureSessionId: string;
  ledgerVersion: number;
  receiptReused: boolean;
}
export class StaleParticipation extends RuleViolation {
  constructor(readonly currentLedgerVersion: number) {
    super('statkeeper.ledger.stale_version', 'Reload the session before correcting participation');
  }
}
export interface ParticipationConflict {
  occurrenceId: string;
  rosterMembershipId: string;
  evidenceTimestampMs: number;
}
export class ParticipationInUse extends RuleViolation {
  constructor(readonly conflict: ParticipationConflict) {
    super('statkeeper.participation.active_assignment', 'Correct or void the active occurrence first');
  }
}
export interface ParticipationTransaction {
  lockCommand(id: string): Promise<void>;
  lockSession(id: string, gameId: string): Promise<Session | null>;
  findReceipt(id: string): Promise<{commandType: string; payloadHash: string; result: ParticipationResult} | null>;
  hasAuthority(leagueId: string, actorId: string): Promise<boolean>;
  readParticipants(sessionId: string): Promise<{id: string; didNotPlay: boolean}[]>;
  findActiveAssignment(sessionId: string, dnp: readonly string[]): Promise<ParticipationConflict | null>;
  persist(command: ReplaceStatkeeperParticipationCommand, workingRevisionId: string, previousDnp: string[],
    hash: string, result: ParticipationResult): Promise<void>;
}
export interface ParticipationStore {
  transaction<T>(work: (tx: ParticipationTransaction) => Promise<T>): Promise<T>;
}
export function createStatkeeperParticipationService(store: ParticipationStore) {
  return async (selectedGameId: string, raw: ReplaceStatkeeperParticipationCommand): Promise<ParticipationResult> => {
    const gameId = sessionUuid(selectedGameId, 'Selected Game');
    if (raw.type !== 'replace_statkeeper_participation' || !Number.isSafeInteger(raw.expectedLedgerVersion)
      || raw.expectedLedgerVersion < 1 || raw.expectedLedgerVersion >= Number.MAX_SAFE_INTEGER) {
      throw new RuleViolation('statkeeper.participation.command', 'Invalid participation command or expected ledger version');
    }
    const command = {...raw, commandId: sessionUuid(raw.commandId, 'Command'),
      captureSessionId: sessionUuid(raw.captureSessionId, 'Session'), actorAccountId: sessionUuid(raw.actorAccountId, 'Actor'),
      didNotPlayRosterMembershipIds: normalizeDidNotPlayMembershipIds(raw.didNotPlayRosterMembershipIds)};
    const {commandId, captureSessionId, actorAccountId, expectedLedgerVersion, didNotPlayRosterMembershipIds: dnp} = command;
    const hash = statkeeperCanonicalHash({operation: command.type, game_id: gameId, actor_account_id: actorAccountId,
      capture_session_id: captureSessionId, expected_ledger_version: expectedLedgerVersion, did_not_play_roster_membership_ids: dnp});
    return store.transaction(async (tx) => {
      await tx.lockCommand(commandId);
      const session = await tx.lockSession(captureSessionId, gameId);
      if (!session) throw new RuleViolation('authorization.statkeeper_or_league_admin_required', 'Capture access required');
      const receipt = await tx.findReceipt(commandId);
      if (receipt) {
        if (receipt.commandType !== command.type || receipt.payloadHash !== hash) {
          throw new RuleViolation('command.idempotency', 'Command identity was used for different content');
        }
        return {...receipt.result, receiptReused: true};
      }
      if (!await tx.hasAuthority(session.leagueId, actorAccountId)) {
        throw new RuleViolation('authorization.statkeeper_or_league_admin_required', 'Capture access required');
      }
      if (session.status !== 'capturing' && session.status !== 'in_review') {
        throw new RuleViolation('statkeeper.participation.state', 'Participation requires capture or review');
      }
      if (expectedLedgerVersion !== session.ledgerVersion) {
        throw new StaleParticipation(session.ledgerVersion);
      }
      const participants = await tx.readParticipants(captureSessionId);
      const eligible = new Set(participants.map((p) => p.id));
      if (dnp.some((id) => !eligible.has(id))) {
        throw new RuleViolation('statkeeper.participation.ineligible', 'Choose players from the session roster');
      }
      const previousDnp = participants.filter((p) => p.didNotPlay).map((p) => p.id).sort();
      if (previousDnp.length === dnp.length && previousDnp.every((id, i) => id === dnp[i])) {
        throw new RuleViolation('statkeeper.participation.no_change', 'Participation already matches');
      }
      const conflict = await tx.findActiveAssignment(captureSessionId, dnp);
      if (conflict) throw new ParticipationInUse(conflict);
      const result = {captureSessionId, ledgerVersion: expectedLedgerVersion + 1, receiptReused: false};
      await tx.persist(command, session.workingRevisionId, previousDnp, hash, result);
      return result;
    });
  };
}
