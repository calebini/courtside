import Link from 'next/link';
import {listStatkeeperLeagues} from '@/courtside/adapters/postgres/statkeeper-workbench-store';
import {getRuntimePostgresPool} from '@/courtside/adapters/postgres/runtime-pool';

export async function StatkeeperAccessLink({accountId, locale}: {accountId: string; locale: string}) {
  const leagues = await listStatkeeperLeagues(getRuntimePostgresPool(), accountId);
  return leagues.length ? <Link className="button-link" href={`/${locale}/statkeeper`}>Statkeeper</Link> : null;
}
