'use server';

import {revalidatePath} from 'next/cache';
import {PostgresStatkeeperPublicationStore} from '@/courtside/adapters/postgres/statkeeper-publication-store';
import {PostgresStatkeeperCorrectionStore} from '@/courtside/adapters/postgres/statkeeper-correction-store';
import {createManageStatkeeperCorrectionService} from '@/courtside/services/manage-statkeeper-correction';
import {createStatkeeperPublicationService, PublicationRejected} from '@/courtside/services/publish-statkeeper-revision';
import {RuleViolation} from '@/courtside/core/errors';
import {loadStatkeeperWorkbench} from '@/courtside/adapters/postgres/statkeeper-workbench-store';
import {PostgresStatkeeperPreflightStore} from '@/courtside/adapters/postgres/statkeeper-preflight-store';
import {PostgresStatkeeperOccurrenceStore} from '@/courtside/adapters/postgres/statkeeper-occurrence-store';
import {PostgresStatkeeperOccurrenceCorrectionStore} from '@/courtside/adapters/postgres/statkeeper-occurrence-correction-store';
import {PostgresStatkeeperPossessionStore} from '@/courtside/adapters/postgres/statkeeper-possession-store';
import {PostgresStatkeeperReviewStore} from '@/courtside/adapters/postgres/statkeeper-review-store';
import {PostgresStatkeeperParticipationStore} from '@/courtside/adapters/postgres/statkeeper-participation-store';
import {createStatkeeperParticipationService, ParticipationInUse, StaleParticipation} from '@/courtside/services/replace-statkeeper-participation';
import {PostgresStatkeeperProgressStore} from '@/courtside/adapters/postgres/statkeeper-progress-store';
import {createStatkeeperSessionStartService} from '@/courtside/services/start-statkeeper-session';
import {createStatkeeperOccurrenceRecordService} from '@/courtside/services/record-statkeeper-occurrence';
import {createStatkeeperOccurrenceCorrectionService} from '@/courtside/services/correct-statkeeper-occurrence';
import {createStatkeeperPossessionService} from '@/courtside/services/set-statkeeper-possession';
import {createStatkeeperReviewService} from '@/courtside/services/review-statkeeper-session';
import {createStatkeeperProgressService} from '@/courtside/services/save-statkeeper-progress';
import type {StatkeeperWorkbenchCommand, WorkbenchActionResponse} from '@/courtside/services/statkeeper-workbench';
import {statkeeperActor} from './session';

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
export async function reloadStatkeeperWorkbench(gameId: string) {
  const {pool, account} = await statkeeperActor();
  if (!account || !validId(gameId)) return null;
  try { return await loadStatkeeperWorkbench(pool, account.id, gameId); } catch { return null; }
}

export async function executeStatkeeperAction(gameId: string, raw: StatkeeperWorkbenchCommand): Promise<WorkbenchActionResponse> {
  const {pool, account} = await statkeeperActor();
  if (!account && raw?.type === 'publish_statkeeper_revision') return {status: 'retryable', commandId: raw.commandId};
  if (!account) return {status: 'rejected', rule: 'authorization.statkeeper_or_league_admin_required'};
  if (!validId(gameId) || !raw || !validId(raw.commandId)) return {status: 'rejected', rule: 'statkeeper.command.invalid'};
  let publicationId: string | undefined;
  try {
    if (raw.type === 'publish_statkeeper_revision') {
      const result = await createStatkeeperPublicationService(new PostgresStatkeeperPublicationStore(pool))(
        {...raw, gameId, actorAccountId: account.id});
      publicationId = result.publicationId;
    } else if (raw.type === 'begin_statkeeper_correction' || raw.type === 'discard_statkeeper_correction') {
      // The service binds the selected Game on a fresh write and in the receipt hash.
      await createManageStatkeeperCorrectionService(new PostgresStatkeeperCorrectionStore(pool))(
        {...raw, gameId, actorAccountId: account.id});
    } else if (raw.type === 'start_statkeeper_session') {
      await loadStatkeeperWorkbench(pool, account.id, gameId);
      if (raw.gameId !== gameId || !raw.confirmedProfileVersionId || !Array.isArray(raw.confirmedRosterMembershipIds)) throw new RuleViolation('statkeeper.session.preflight_changed', 'Confirm preflight');
      await createStatkeeperSessionStartService(new PostgresStatkeeperPreflightStore(pool))({...raw, actorAccountId: account.id});
    } else if (raw.type === 'verify_statkeeper_revision') {
      await createStatkeeperReviewService(new PostgresStatkeeperReviewStore(pool))({...raw, gameId, actorAccountId: account.id});
    } else if (raw.type === 'replace_statkeeper_participation') {
      // The service binds the selected Game under the session lock, including on receipt-only replay.
      await createStatkeeperParticipationService(new PostgresStatkeeperParticipationStore(pool))(
        gameId, {...raw, actorAccountId: account.id});
    } else {
      const current = await loadStatkeeperWorkbench(pool, account.id, gameId);
      if (!current.session || raw.captureSessionId !== current.session.id) throw new RuleViolation('authorization.statkeeper_or_league_admin_required', 'Session does not match game');
      const command = {...raw, actorAccountId: account.id};
      switch (command.type) {
        case 'record_statkeeper_occurrence': await createStatkeeperOccurrenceRecordService(new PostgresStatkeeperOccurrenceStore(pool))(command); break;
        case 'revise_statkeeper_occurrence': case 'void_statkeeper_occurrence': await createStatkeeperOccurrenceCorrectionService(new PostgresStatkeeperOccurrenceCorrectionStore(pool))(command); break;
        case 'set_statkeeper_possession': await createStatkeeperPossessionService(new PostgresStatkeeperPossessionStore(pool))(command); break;
        case 'submit_statkeeper_for_review': case 'replace_statkeeper_coverage': await createStatkeeperReviewService(new PostgresStatkeeperReviewStore(pool))(command); break;
        case 'save_statkeeper_progress': await createStatkeeperProgressService(new PostgresStatkeeperProgressStore(pool))(command); break;
        default: return {status: 'rejected', rule: 'statkeeper.command.invalid'};
      }
    }
  } catch (error) {
    if (raw.type === 'publish_statkeeper_revision') {
      if (error instanceof PublicationRejected) return {status: 'rejected', rule: error.report.violatedRule,
        currentLedgerVersion: error.report.currentLedgerVersion};
      return {status: 'retryable', commandId: raw.commandId};
    }
    if (error instanceof StaleParticipation) return {status: 'rejected', rule: error.rule, currentLedgerVersion: error.currentLedgerVersion};
    if (error instanceof ParticipationInUse) return {status: 'rejected', rule: error.rule, participationConflict: error.conflict};
    if (error instanceof RuleViolation) return {status: 'rejected', rule: error.rule};
    if (raw.type === 'begin_statkeeper_correction' || raw.type === 'discard_statkeeper_correction') {
      return {status: 'retryable', commandId: raw.commandId};
    }
    if (error instanceof Error && 'report' in error) {
      const report = error.report as {violatedRule?: string; currentLedgerVersion?: number};
      return {status: 'rejected', rule: report.violatedRule ?? 'statkeeper.command.invalid', currentLedgerVersion: report.currentLedgerVersion};
    }
    if (error instanceof TypeError) return {status: 'rejected', rule: 'statkeeper.command.invalid'};
    return {status: 'retryable'};
  }
  if (publicationId) {
    // Replayed receipts repeat only this idempotent invalidation, never publication writes.
    try {
      revalidatePath('/[locale]/stats', 'page');
      revalidatePath('/[locale]/admin/games', 'page');
      revalidatePath('/[locale]/statkeeper', 'page');
    } catch { return {status: 'retryable', commandId: raw.commandId}; }
  }
  // A failed follow-up read cannot turn an acknowledged commit into a rejected command.
  let data = null;
  try { data = await loadStatkeeperWorkbench(pool, account.id, gameId); } catch { /* UI requests a refresh before further writes. */ }
  return {status: 'accepted', commandId: raw.commandId, data, ...(publicationId ? {publicationId} : {})};
}
