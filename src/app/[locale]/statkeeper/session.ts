import 'server-only';
import {getRuntimePostgresPool} from '@/courtside/adapters/postgres/runtime-pool';
import {PostgresUserAccountDirectory} from '@/courtside/adapters/postgres/user-account-directory';
import {SupabaseVerifiedIdentityProvider} from '@/courtside/adapters/supabase/identity-provider';
import {createSupabaseServerClient} from '@/courtside/adapters/supabase/server-client';
import {resolveAuthenticatedAccount} from '@/courtside/services/resolve-authenticated-account';

export async function statkeeperActor() {
  const pool = getRuntimePostgresPool();
  const {account} = await resolveAuthenticatedAccount(new SupabaseVerifiedIdentityProvider(await createSupabaseServerClient()), new PostgresUserAccountDirectory(pool));
  return {pool, account};
}
