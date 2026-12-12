import 'server-only';
import type {Transaction} from 'mssql';
import {assertDisposableReferralTransaction} from './programAllocationFixtureGuard';
import {readOwnedReferralReview} from './programReviewRead';
import type {ReferralReviewThresholds} from './programReviewPolicy';
export async function readDisposableReferralReview(tx:Transaction,input:{tenantId:string;programId:string;monthKey:string;thresholds:ReferralReviewThresholds}){
 await assertDisposableReferralTransaction(tx);
 return readOwnedReferralReview(tx,input);
}
