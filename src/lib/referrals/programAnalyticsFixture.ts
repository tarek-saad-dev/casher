import 'server-only';
import type {Transaction} from 'mssql';
import {assertDisposableReferralTransaction} from './programAllocationFixtureGuard';
import {readOwnedReferralProgramAnalytics} from './programAnalyticsRead';
export async function readDisposableReferralProgramAnalytics(tx:Transaction,input:{tenantId:string;programId:string;monthKey:string}){
 await assertDisposableReferralTransaction(tx);
 return readOwnedReferralProgramAnalytics(tx,input);
}
