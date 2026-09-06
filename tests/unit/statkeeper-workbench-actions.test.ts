import {beforeEach, describe, expect, it, vi} from 'vitest';
import {RuleViolation} from '@/courtside/core/errors';
import {executeStatkeeperAction} from '@/app/[locale]/statkeeper/actions';
import type {StatkeeperWorkbenchCommand} from '@/courtside/services/statkeeper-workbench';

const mocks = vi.hoisted(() => ({actor: vi.fn(), load: vi.fn(), save: vi.fn()}));
vi.mock('@/app/[locale]/statkeeper/session', () => ({statkeeperActor: mocks.actor}));
vi.mock('@/courtside/adapters/postgres/statkeeper-workbench-store', () => ({loadStatkeeperWorkbench: mocks.load}));
vi.mock('@/courtside/services/save-statkeeper-progress', () => ({createStatkeeperProgressService: () => mocks.save}));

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

  it('distinguishes definite validation rejection from an uncertain write outcome', async () => {
    mocks.save.mockRejectedValueOnce(new RuleViolation('statkeeper.progress.stale_progress_version','Stale'));
    expect(await executeStatkeeperAction(id(4),command)).toEqual({status:'rejected',rule:'statkeeper.progress.stale_progress_version'});
    mocks.save.mockRejectedValueOnce(new Error('Connection lost during commit'));
    expect(await executeStatkeeperAction(id(4),command)).toEqual({status:'retryable'});
  });
});
