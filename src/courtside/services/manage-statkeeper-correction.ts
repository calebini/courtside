import {randomUUID} from 'node:crypto';
import {RuleViolation} from '@/courtside/core/errors';
import {statkeeperCanonicalHash} from '@/courtside/core/statkeeper-canonical-json';
import {sessionUuid} from '@/courtside/core/statkeeper-participation';

export interface ManageStatkeeperCorrectionCommand {
  type: 'begin_statkeeper_correction' | 'discard_statkeeper_correction';
  commandId: string;
  actorAccountId: string;
  gameId: string;
  captureSessionId: string;
  expectedLedgerVersion: number;
  expectedPublicationId: string;
  reason?: string | null;
}

export interface CorrectionResult {
  captureSessionId: string;
  ledgerVersion: number;
  workingRevisionId: string;
  publicationId: string;
  lifecycleStatus: 'in_review' | 'published';
  receiptReused: boolean;
}

export interface CorrectionHead {
  leagueId: string;
  ledgerVersion: number;
  lifecycleStatus: string;
  workingRevisionId: string;
  publicationId: string | null;
  publishedRevisionId: string | null;
  isCurrentCorrection: boolean;
}

export interface CorrectionTransaction {
  lockCommand(id: string): Promise<void>;
  findReceipt(id: string): Promise<{commandType: string; payloadHash: string; result: CorrectionResult} | null>;
  lockSession(id: string, gameId: string): Promise<CorrectionHead | null>;
  hasAuthority(leagueId: string, actorId: string): Promise<boolean>;
  persist(command: ManageStatkeeperCorrectionCommand, head: CorrectionHead, result: CorrectionResult, hash: string): Promise<void>;
}

export interface CorrectionStore {
  transaction<T>(work: (tx: CorrectionTransaction) => Promise<T>): Promise<T>;
}

function normalize(raw: ManageStatkeeperCorrectionCommand): ManageStatkeeperCorrectionCommand {
  if ((raw.type !== 'begin_statkeeper_correction' && raw.type !== 'discard_statkeeper_correction')
    || !Number.isSafeInteger(raw.expectedLedgerVersion) || raw.expectedLedgerVersion < 1
    || raw.expectedLedgerVersion >= Number.MAX_SAFE_INTEGER) {
    throw new RuleViolation('statkeeper.correction.command', 'Invalid correction command or ledger version');
  }
  if (raw.reason != null && (typeof raw.reason !== 'string' || raw.reason.includes('\0'))) {
    throw new RuleViolation('statkeeper.correction.reason', 'Invalid correction reason');
  }
  const reason = raw.reason?.trim().normalize('NFC') || null;
  if (reason && [...reason].length > 500) {
    throw new RuleViolation('statkeeper.correction.reason', 'Correction reason must not exceed 500 characters');
  }
  return {type: raw.type, commandId: sessionUuid(raw.commandId, 'Command'),
    actorAccountId: sessionUuid(raw.actorAccountId, 'Actor'), gameId: sessionUuid(raw.gameId, 'Game'),
    captureSessionId: sessionUuid(raw.captureSessionId, 'Capture Session'),
    expectedLedgerVersion: raw.expectedLedgerVersion,
    expectedPublicationId: sessionUuid(raw.expectedPublicationId, 'Publication'), reason};
}

export function createManageStatkeeperCorrectionService(store: CorrectionStore) {
  return async (raw: ManageStatkeeperCorrectionCommand): Promise<CorrectionResult> => {
    const command = normalize(raw);
    const hash = statkeeperCanonicalHash(command);
    return store.transaction(async tx => {
      await tx.lockCommand(command.commandId);
      const head = await tx.lockSession(command.captureSessionId, command.gameId);
      const receipt = await tx.findReceipt(command.commandId);
      if (receipt) {
        if (receipt.commandType !== command.type || receipt.payloadHash !== hash) {
          throw new RuleViolation('command.idempotency', 'Correction command identity already used');
        }
        if (!head) throw new Error('Cannot reconcile correction with its session');
        return {...receipt.result, receiptReused: true};
      }
      if (!head || !await tx.hasAuthority(head.leagueId, command.actorAccountId)) {
        throw new RuleViolation('authorization.statkeeper_or_league_admin_required', 'Capture access required');
      }
      if (head.ledgerVersion !== command.expectedLedgerVersion) {
        throw new RuleViolation('statkeeper.ledger.stale_version', 'Reload the session before correcting');
      }
      if (!head.publishedRevisionId || head.publicationId !== command.expectedPublicationId) {
        throw new RuleViolation('statkeeper.correction.stale_publication', 'Reload the current publication');
      }
      const begin = command.type === 'begin_statkeeper_correction';
      const allowed = begin
        ? head.lifecycleStatus === 'published' && head.workingRevisionId === head.publishedRevisionId
        : ['in_review', 'verified'].includes(head.lifecycleStatus) && head.isCurrentCorrection;
      if (!allowed) throw new RuleViolation('statkeeper.correction.state', 'Correction lifecycle changed');
      const result: CorrectionResult = {
        captureSessionId: command.captureSessionId, ledgerVersion: head.ledgerVersion + 1,
        publicationId: head.publicationId, workingRevisionId: begin ? randomUUID() : head.publishedRevisionId,
        lifecycleStatus: begin ? 'in_review' : 'published', receiptReused: false
      };
      await tx.persist(command, head, result, hash);
      return result;
    });
  };
}
