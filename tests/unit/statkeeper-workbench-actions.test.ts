import {beforeEach, describe, expect, it, vi} from 'vitest';
import {RuleViolation} from '@/courtside/core/errors';
import {executeStatkeeperAction} from '@/app/[locale]/statkeeper/actions';
import type {StatkeeperWorkbenchCommand} from '@/courtside/services/statkeeper-workbench';

const mocks = vi.hoisted(() => ({actor: vi.fn(), load: vi.fn(), save: vi.fn(), publish: vi.fn(), correct: vi.fn(), invalidate: vi.fn()}));
vi.mock('next/cache', () => ({revalidatePath: mocks.invalidate}));
vi.mock('@/courtside/services/publish-statkeeper-revision', async importOriginal => ({
  ...await importOriginal<typeof import('@/courtside/services/publish-statkeeper-revision')>(),
  createStatkeeperPublicationService: () => mocks.publish
}));
vi.mock('@/app/[locale]/statkeeper/session', () => ({statkeeperActor: mocks.actor}));
vi.mock('@/courtside/adapters/postgres/statkeeper-workbench-store', () => ({loadStatkeeperWorkbench: mocks.load}));
vi.mock('@/courtside/services/save-statkeeper-progress', () => ({createStatkeeperProgressService: () => mocks.save}));
vi.mock('@/courtside/services/manage-statkeeper-correction', () => ({createManageStatkeeperCorrectionService: () => mocks.correct}));

const id = (n: number) => `ed000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const command: StatkeeperWorkbenchCommand = {type:'save_statkeeper_progress',commandId:id(1),captureSessionId:id(2),expectedProgressVersion:0,
  playbackOffsetMs:42125,period:{kind:'regulation',ordinal:1},clock:{state:'exact',remainingMs:500000},selectedSeasonTeamId:null};

describe('Statkeeper browser command boundary', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.actor.mockResolvedValue({pool:{},account:{id:id(3)}});
    mocks.load.mockResolvedValue({session:{id:id(2)}});
    mocks.save.mockResolvedValue({receiptReused:false});
  });

  it('injects trusted identity, ignoring a forged browser actor', async () => {
    const forged = {...command,actorAccountId:id(99)};
    expect(await executeStatkeeperAction(id(4),forged)).toMatchObject({status:'accepted',commandId:id(1)});
    expect(mocks.load).toHaveBeenCalledWith({},id(3),id(4));
    expect(mocks.save).toHaveBeenCalledWith({...command,actorAccountId:id(3)});
  });

  it('rejects anonymous, denied, and cross-game session requests without dispatching writes', async () => {
    mocks.actor.mockResolvedValueOnce({pool:{},account:null});
    expect(await executeStatkeeperAction(id(4),command)).toMatchObject({status:'rejected'});
    mocks.load.mockRejectedValueOnce(new RuleViolation('authorization.statkeeper_or_league_admin_required','Denied'));
    expect(await executeStatkeeperAction(id(4),command)).toMatchObject({status:'rejected'});
    expect(await executeStatkeeperAction(id(4),{...command,captureSessionId:id(5)})).toMatchObject({status:'rejected'});
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('keeps an accepted write accepted when its follow-up read fails', async () => {
    mocks.load.mockResolvedValueOnce({session:{id:id(2)}}).mockRejectedValueOnce(new Error('Read disconnected'));
    expect(await executeStatkeeperAction(id(4),command)).toEqual({status:'accepted',commandId:id(1),data:null});
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });

  it.each(['begin_statkeeper_correction', 'discard_statkeeper_correction'] as const)(
    'binds %s to the trusted actor and selected game and refreshes only with current access', async (type) => {
      const request = {type, commandId: id(1), captureSessionId: id(2), expectedLedgerVersion: 8,
        expectedPublicationId: id(5), reason: 'Wrong scorer'};
      mocks.actor.mockResolvedValueOnce({pool: {}, account: null});
      expect(await executeStatkeeperAction(id(4), request)).toMatchObject({status: 'rejected'});
      expect(mocks.correct).not.toHaveBeenCalled();

      const forged = {...request, actorAccountId: id(98), gameId: id(99)};
      mocks.correct.mockRejectedValueOnce(new TypeError('Lost acknowledgement'))
        .mockResolvedValueOnce({publicationId: id(5), receiptReused: true});
      expect(await executeStatkeeperAction(id(4), forged)).toEqual({status: 'retryable', commandId: id(1)});
      expect(mocks.load).not.toHaveBeenCalled();
      mocks.load.mockRejectedValueOnce(new RuleViolation('authorization.statkeeper_or_league_admin_required', 'Revoked'));
      expect(await executeStatkeeperAction(id(4), forged)).toEqual({status: 'accepted', commandId: id(1), data: null});
      expect(mocks.correct).toHaveBeenCalledTimes(2);
      for (const [command] of mocks.correct.mock.calls) expect(command).toEqual({...request, actorAccountId: id(3), gameId: id(4)});
      expect(mocks.load).toHaveBeenCalledWith({}, id(3), id(4));
      expect(mocks.publish).not.toHaveBeenCalled();
      expect(mocks.invalidate).not.toHaveBeenCalled();
    });

  it('rejects a stale published basis before returning any workbench data', async () => {
    mocks.correct.mockRejectedValueOnce(new RuleViolation('statkeeper.correction.stale_publication', 'Stale publication'));
    expect(await executeStatkeeperAction(id(4), {type: 'begin_statkeeper_correction', commandId: id(1),
      captureSessionId: id(2), expectedLedgerVersion: 9, expectedPublicationId: id(5)}))
      .toEqual({status: 'rejected', rule: 'statkeeper.correction.stale_publication'});
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.invalidate).not.toHaveBeenCalled();
  });

  it('keeps publication pending across read and cache failures, then replays with only an acknowledgement after revocation', async () => {
    const request = {type: 'publish_statkeeper_revision' as const, captureSessionId: id(2), commandId: id(1),
      expectedLedgerVersion: 6, expectedLedgerBasisHash: 'a'.repeat(64), expectedProjectionHash: 'b'.repeat(64),
      acceptDiscrepancy: true, reason: 'Missing video'};
    mocks.publish.mockRejectedValueOnce(new TypeError('Canonical read unavailable'))
      .mockResolvedValueOnce({publicationId: id(5)}).mockResolvedValueOnce({publicationId: id(5), receiptReused: true});
    mocks.invalidate.mockImplementationOnce(() => { throw new Error('Cache unavailable'); });
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await executeStatkeeperAction(id(4), request)).toEqual({status: 'retryable', commandId: id(1)});
      expect(mocks.load).not.toHaveBeenCalled();
    }
    mocks.load.mockRejectedValueOnce(new RuleViolation('authorization.statkeeper_or_league_admin_required', 'Revoked'));
    expect(await executeStatkeeperAction(id(4), request)).toEqual({status: 'accepted', commandId: id(1), publicationId: id(5), data: null});
    expect(mocks.publish).toHaveBeenCalledTimes(3);
    for (const call of mocks.publish.mock.calls) expect(call[0]).toEqual({...request, actorAccountId: id(3), gameId: id(4)});
    expect(mocks.invalidate).toHaveBeenCalledWith('/[locale]/stats', 'page');
    expect(mocks.invalidate).toHaveBeenCalledWith('/[locale]/admin/games', 'page');
  });

  it('distinguishes definite validation rejection from an uncertain write outcome', async () => {
    mocks.save.mockRejectedValueOnce(new RuleViolation('statkeeper.progress.stale_progress_version','Stale'));
    expect(await executeStatkeeperAction(id(4),command)).toEqual({status:'rejected',rule:'statkeeper.progress.stale_progress_version'});
    mocks.save.mockRejectedValueOnce(new Error('Connection lost during commit'));
    expect(await executeStatkeeperAction(id(4),command)).toEqual({status:'retryable'});
  });
});
