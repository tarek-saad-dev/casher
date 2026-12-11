import 'server-only';
import type {Transaction} from 'mssql';
import {assertDisposableReferralTransaction} from './programAllocationFixtureGuard';
import {readOwnedUnifiedRewards} from './programUnifiedRewardsRead';

/** Preserve the isolated fixture boundary for SQL acceptance. */
export async function readDisposableUnifiedRewards(tx:Transaction,input:{tenantId:string;clientId:number}){
 await assertDisposableReferralTransaction(tx);
 return readOwnedUnifiedRewards(tx,input);
}
