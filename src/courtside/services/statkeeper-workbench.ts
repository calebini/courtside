import type {StatkeeperProfileDefinition} from '@/courtside/core/statkeeper-profile';
import type {StatkeeperClockAnnotation, StatkeeperEvidenceWindow, StatkeeperPeriod} from '@/courtside/core/statkeeper-event-ledger';
import type {StatkeeperPossessionSequence} from '@/courtside/core/statkeeper-possession';
import type {StatkeeperCoverageDeclaration} from '@/courtside/core/statkeeper-coverage';
import type {projectStatkeeperRevision} from '@/courtside/core/statkeeper-projection';
import type {RecordStatkeeperOccurrenceCommand} from './record-statkeeper-occurrence';
import type {CorrectStatkeeperOccurrenceCommand} from './correct-statkeeper-occurrence';
import type {SetStatkeeperPossessionCommand} from './set-statkeeper-possession';
import type {ParticipationConflict, ReplaceStatkeeperParticipationCommand} from './replace-statkeeper-participation';
import type {ReviewStatkeeperCommand} from './review-statkeeper-session';
import type {SaveStatkeeperProgressCommand, StatkeeperProgress} from './save-statkeeper-progress';
import type {StartStatkeeperSessionCommand} from './start-statkeeper-session';
import type {PublishStatkeeperCommand} from './publish-statkeeper-revision';
import type {ManageStatkeeperCorrectionCommand} from './manage-statkeeper-correction';

// The selected Game is bound separately by the server action.
type BrowserCommand<T> = T extends {type: 'verify_statkeeper_revision' | 'publish_statkeeper_revision' | ManageStatkeeperCorrectionCommand['type']}
  ? Omit<T, 'actorAccountId' | 'gameId'>
  : T extends unknown ? Omit<T, 'actorAccountId'> : never;
export type StatkeeperWorkbenchCommand = BrowserCommand<RecordStatkeeperOccurrenceCommand | CorrectStatkeeperOccurrenceCommand
  | ReplaceStatkeeperParticipationCommand | SetStatkeeperPossessionCommand | ReviewStatkeeperCommand | PublishStatkeeperCommand
  | ManageStatkeeperCorrectionCommand | SaveStatkeeperProgressCommand | StartStatkeeperSessionCommand>;
export interface WorkbenchOccurrence {
  occurrenceId: string; revisionId: string; revisionNumber: number; disposition: 'active' | 'void'; actionKey: string | null;
  publishedEvidence: boolean;
  evidenceTimestampMs: number; evidenceWindow: StatkeeperEvidenceWindow | null; period: StatkeeperPeriod; clock: StatkeeperClockAnnotation;
  participantSelections: {roleKey: string; playerId: string}[]; operatorNote: string | null;
}
export interface StatkeeperWorkbench {
  game: {id: string; leagueId: string; seasonName: string; homeTeamId: string; homeTeamName: string; awayTeamId: string; awayTeamName: string;
    homeScore: number; awayScore: number; eligibilityAt: string};
  profileVersionId: string | null; profileVersionNumber: number | null; profile: StatkeeperProfileDefinition | null;
  participants: {rosterMembershipId: string; playerId: string; displayName: string; seasonTeamId: string; participationStatus: 'appeared' | 'did_not_play'}[];
  session: null | {
    id: string; status: string; ledgerVersion: number; progressVersion: number; progress: StatkeeperProgress; videoId: string;
    recoveryKey: string;
    workingRevisionId: string;
    publicationId: string | null;
    verification: {ledgerBasisHash: string; projectionHash: string} | null;
    possession: readonly StatkeeperPossessionSequence[]; previousPossession: readonly StatkeeperPossessionSequence[] | null;
    occurrences: WorkbenchOccurrence[]; coverage: readonly StatkeeperCoverageDeclaration[];
    preview: Pick<ReturnType<typeof projectStatkeeperRevision>, 'playerLines' | 'teams' | 'warnings' | 'coverageStale' | 'readyForVerification' | 'discrepancyAcceptanceRequired'>;
  };
}
export type WorkbenchActionResponse = {status: 'accepted'; data: StatkeeperWorkbench | null; commandId: string; publicationId?: string}
  | {status: 'rejected'; rule: string; currentLedgerVersion?: number; participationConflict?: ParticipationConflict} | {status: 'retryable'; commandId?: string};
