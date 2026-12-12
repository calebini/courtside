import {randomUUID} from 'node:crypto';
import {RuleViolation} from '@/courtside/core/errors';
import {statkeeperCanonicalHash} from '@/courtside/core/statkeeper-canonical-json';
import {projectStatkeeperRevision} from '@/courtside/core/statkeeper-projection';
import type {StatkeeperReviewSession} from './review-statkeeper-session';

export interface PublishStatkeeperCommand {
  type: 'publish_statkeeper_revision';
  commandId: string;
  actorAccountId: string;
  gameId: string;
  captureSessionId: string;
  expectedLedgerVersion: number;
  expectedLedgerBasisHash: string;
  expectedProjectionHash: string;
  acceptDiscrepancy: boolean;
  reason?: string | null;
}

export interface PublicationResult {
  publicationId: string;
  captureSessionId: string;
  ledgerVersion: number;
  lifecycleStatus: 'published';
  discrepancyAccepted: boolean;
  reason: string | null;
  receiptReused: boolean;
}

interface LineExpectation {playerId: string; lineId: string | null; version: number | null}
export interface PreviousPublication {
  publicationId: string;
  lineExpectations: LineExpectation[];
  appearedPlayerIds: string[];
}
export interface PublicationTarget extends LineExpectation {
  lineId: string;
  version: number;
  rosterMembershipId: string;
  seasonTeamId: string;
  sourceKind: 'manual_points' | 'statkeeper';
  publicationId: string | null;
  points: number | null;
  completeness: string;
  verification: string;
  values: {id: string; statKey: string; recordedValue: number | null; coverageStatus: string}[];
}
export interface Verification {
  ledgerBasisHash: string;
  projectionHash: string;
  projectorIdentity: string;
  lineExpectations: LineExpectation[];
}
export interface VerifiedPublicationBasis {
  session: StatkeeperReviewSession;
  previousPublicationId: string | null;
  command: PublishStatkeeperCommand;
  projection: ReturnType<typeof projectStatkeeperRevision>;
  result: PublicationResult;
  publishedAt: Date;
}
export interface PublicationTransaction {
  lockCommand(id: string): Promise<void>;
  lockSession(id: string, gameId: string): Promise<{leagueId: string; lifecycleStatus: string; ledgerVersion: number} | null>;
  findReceipt(id: string): Promise<{commandType: string; payloadHash: string; result: PublicationResult} | null>;
  hasAuthority(leagueId: string, accountId: string): Promise<boolean>;
  loadLockedBasis(command: PublishStatkeeperCommand): Promise<{
    session: StatkeeperReviewSession; verification: Verification; previous: PreviousPublication | null;
  }>;
  lockPublicationTargets(gameId: string): Promise<PublicationTarget[]>;
  saveSnapshot(basis: VerifiedPublicationBasis): Promise<void>;
  applyVerifiedProjection(basis: VerifiedPublicationBasis, targets: PublicationTarget[]): Promise<
    {lineId: string; version: number; auditId: string; valueIds: string[]}[]>;
  complete(basis: VerifiedPublicationBasis, payloadHash: string): Promise<void>;
}
export interface PublicationStore {
  transaction<T>(work: (tx: PublicationTransaction) => Promise<T>): Promise<T>;
}

export class PublicationRejected extends Error {
  constructor(error: RuleViolation, command: PublishStatkeeperCommand, currentLedgerVersion?: number) {
    super(error.message);
    const conflict = error.rule === 'command.idempotency';
    this.report = {entityType: conflict ? 'CommandReceipt' : 'CaptureSession',
      entityId: conflict ? command.commandId : command.captureSessionId, requestedMutation: command.type,
      actorAccountId: command.actorAccountId, violatedRule: error.rule, currentLedgerVersion,
      currentStateOrCondition: error.message, authoritativeStatePreserved: true};
  }
  readonly report;
}

function normalize(raw: PublishStatkeeperCommand): PublishStatkeeperCommand {
  const uuid = (id: string) => {
    if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
      throw new RuleViolation('statkeeper.publication.identity', 'Publication identities must be UUIDs');
    }
    return id.toLowerCase();
  };
  if (raw.type !== 'publish_statkeeper_revision' || typeof raw.acceptDiscrepancy !== 'boolean'
    || !Number.isSafeInteger(raw.expectedLedgerVersion) || raw.expectedLedgerVersion < 1 || raw.expectedLedgerVersion >= Number.MAX_SAFE_INTEGER
    || ![raw.expectedLedgerBasisHash, raw.expectedProjectionHash].every(h => typeof h === 'string' && /^[a-f0-9]{64}$/.test(h))
    || (raw.reason != null && (typeof raw.reason !== 'string' || raw.reason.includes('\0')))) {
    throw new RuleViolation('statkeeper.publication.invalid', 'Invalid publication request');
  }
  return {type: raw.type, commandId: uuid(raw.commandId), actorAccountId: uuid(raw.actorAccountId),
    captureSessionId: uuid(raw.captureSessionId), gameId: uuid(raw.gameId), expectedLedgerVersion: raw.expectedLedgerVersion,
    expectedLedgerBasisHash: raw.expectedLedgerBasisHash, expectedProjectionHash: raw.expectedProjectionHash,
    acceptDiscrepancy: raw.acceptDiscrepancy, reason: raw.reason?.normalize('NFC').trim() || null};
}

// A correction can retain a manual line only when the previous publication left its
// unknown DNP history untouched. Every Statkeeper line advanced once at that publication.
function matchesPublication(previous: PreviousPublication | null, playerId: string, line?: PublicationTarget) {
  if (!previous) return !line || (line.sourceKind === 'manual_points' && line.publicationId === null);
  const before = previous.lineExpectations.find(target => target.playerId === playerId);
  const appeared = previous.appearedPlayerIds.includes(playerId);
  if (!before || (before.lineId !== null && before.lineId !== line?.lineId)) return false;
  if (!appeared && before.lineId === null) return !line;
  if (!line) return false;
  if (line.sourceKind === 'manual_points') {
    return !appeared && line.points === null && line.publicationId === null && line.version === before.version;
  }
  return line.sourceKind === 'statkeeper' && line.publicationId === previous.publicationId
    && line.version === (before.version ?? -1) + 1 && (line.values.length > 0) === appeared;
}

function validateTargets(session: StatkeeperReviewSession, expectations: LineExpectation[], targets: PublicationTarget[],
  previous: PreviousPublication | null) {
  const byPlayer = new Map(targets.map(line => [line.playerId, line]));
  const expected = new Map(expectations.map(line => [line.playerId, line]));
  const participants = session.basis.context.participants;
  if (expected.size !== participants.length || targets.some(line => !expected.has(line.playerId))) {
    throw new RuleViolation('statkeeper.publication.stale_lines', 'Player targets changed since verification');
  }
  for (const player of participants) {
    const saved = expected.get(player.playerId), line = byPlayer.get(player.playerId);
    if (!saved || saved.lineId !== (line?.lineId ?? null) || saved.version !== (line?.version ?? null)
      || !matchesPublication(previous, player.playerId, line)
      || (line && (line.rosterMembershipId !== player.rosterMembershipId || line.seasonTeamId !== player.seasonTeamId))) {
      throw new RuleViolation('statkeeper.publication.stale_lines', 'Verify again after resolving changed player statistics');
    }
    if (player.participationStatus === 'did_not_play' && line?.points != null) {
      throw new RuleViolation('statkeeper.publication.dnp_points', 'Resolve known points on a nonparticipant before publication');
    }
  }
}

export function createStatkeeperPublicationService(store: PublicationStore) {
  return async (raw: PublishStatkeeperCommand): Promise<PublicationResult> => {
    let currentLedgerVersion: number | undefined;
    try {
      const command = normalize(raw);
      const payloadHash = statkeeperCanonicalHash(command);
      return await store.transaction(async tx => {
        await tx.lockCommand(command.commandId);
        // Every attempt, including a retry after an ambiguous COMMIT, reconciles both records first.
        const head = await tx.lockSession(command.captureSessionId, command.gameId);
        const receipt = await tx.findReceipt(command.commandId);
        if (receipt) {
          if (receipt.commandType !== command.type || receipt.payloadHash !== payloadHash) {
            throw new RuleViolation('command.idempotency', 'Command identity already used for different content');
          }
          if (!head) throw new Error('Cannot reconcile publication with its session');
          return {...receipt.result, receiptReused: true};
        }
        if (!head || !await tx.hasAuthority(head.leagueId, command.actorAccountId)) {
          throw new RuleViolation('authorization.statkeeper_or_league_admin_required', 'Capture access required');
        }
        currentLedgerVersion = head.ledgerVersion;
        if (head.ledgerVersion !== command.expectedLedgerVersion) {
          throw new RuleViolation('statkeeper.ledger.stale_version', 'Reload the session before publishing');
        }
        if (head.lifecycleStatus !== 'verified') {
          throw new RuleViolation('statkeeper.publication.state', 'Verify the revision before publishing');
        }
        const {session, verification, previous} = await tx.loadLockedBasis(command);
        const projection = projectStatkeeperRevision(session.basis);
        if (!projection.readyForVerification || projection.coverageStale
          || session.basis.occurrences.some(o => o.verificationState !== 'verified')
          || verification.projectorIdentity !== projection.projector_identity
          || verification.ledgerBasisHash !== projection.ledgerBasisHash || verification.projectionHash !== projection.projectionHash
          || command.expectedLedgerBasisHash !== projection.ledgerBasisHash || command.expectedProjectionHash !== projection.projectionHash) {
          throw new RuleViolation(command.acceptDiscrepancy ? 'stale_discrepancy_basis' : 'statkeeper.publication.stale_basis',
            'The verified basis has changed. Review and verify again');
        }
        const discrepancyAccepted = projection.discrepancyAcceptanceRequired;
        if (discrepancyAccepted && (!command.acceptDiscrepancy || !command.reason)) {
          throw new RuleViolation('statkeeper.publication.discrepancy', 'Accept the scoring discrepancy and explain it');
        }
        const targets = await tx.lockPublicationTargets(command.gameId);
        validateTargets(session, verification.lineExpectations, targets, previous);
        const result: PublicationResult = {publicationId: randomUUID(), captureSessionId: command.captureSessionId,
          ledgerVersion: head.ledgerVersion + 1, lifecycleStatus: 'published', discrepancyAccepted,
          reason: discrepancyAccepted ? command.reason! : null, receiptReused: false};
        const basis = {command, session, projection, result, previousPublicationId: previous?.publicationId ?? null,
          publishedAt: new Date()};
        await tx.saveSnapshot(basis);
        await tx.applyVerifiedProjection(basis, targets);
        await tx.complete(basis, payloadHash);
        return result;
      });
    } catch (error) {
      if (error instanceof RuleViolation) throw new PublicationRejected(error, raw, currentLedgerVersion);
      throw error;
    }
  };
}
