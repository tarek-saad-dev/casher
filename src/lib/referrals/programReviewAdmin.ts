import 'server-only';
import {getPool,sql} from '@/lib/db';
import {programAnalyticsEnabled} from './programAnalyticsAdmin';
import {readOwnedReferralReview} from './programReviewRead';
import type {ReferralReviewThresholds} from './programReviewPolicy';
import {assertReferralReviewThresholds} from './programReviewPolicy';
import {DraftError} from './programDraftContract';
export function programReviewEnabled(){return programAnalyticsEnabled()&&process.env.REFERRAL_PROGRAM_REVIEW_ENABLED==='true';}
export async function readAdminReferralReview(input:{tenantId:string;programId:string;monthKey:string;thresholds:ReferralReviewThresholds}){
 if(!programReviewEnabled())throw new DraftError('REVIEW_DISABLED',503);
 assertReferralReviewThresholds(input.thresholds);
 const tx=new sql.Transaction(await getPool());
 await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
 try{const result=await readOwnedReferralReview(tx,input);await tx.commit();return result;}
 catch(e){await tx.rollback().catch(()=>null);throw e;}
}
