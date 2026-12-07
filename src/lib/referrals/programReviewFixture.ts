import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {assertDisposableReferralTransaction} from './programAllocationFixtureGuard';
import {parseProgramId} from './programLifecycle';
import {DraftError} from './programDraftContract';
import {assertReferralReviewThresholds,classifyReferralReview,type ReferralReviewThresholds} from './programReviewPolicy';

const fail=(code:string,status=409):never=>{throw new DraftError(code,status);};
const n=(v:unknown)=>{if(v==null||!Number.isSafeInteger(Number(v))||Number(v)<0)fail('REVIEW_INVALID_LEDGER');return Number(v);};
/** Disposable fixture only. One tenant-owned program and stored business month.
 * Day buckets are UTC dates (not rolling 24h or Cairo days). Return counts and
 * internal IDs only; no phone, name, invitee identity or automatic sanctions.
 * Thresholds are explicit diagnostic inputs, not adopted business policy. */
export async function readDisposableReferralReview(tx:Transaction,input:{tenantId:string;programId:string;monthKey:string;thresholds:ReferralReviewThresholds}){
 await assertDisposableReferralTransaction(tx);
 const tenantId=parseProgramId(input.tenantId),programId=parseProgramId(input.programId);
 const month=input.monthKey,t=input.thresholds;
 if(typeof month!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||month.startsWith('0000'))fail('REVIEW_INVALID_MONTH',400);
 assertReferralReviewThresholds(t);
 const request=()=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('program',sql.UniqueIdentifier,programId);
 const owner=await request().query(`SELECT TOP(1) Version FROM dbo.ReferralProgramDraftVersion WITH(HOLDLOCK)
  WHERE TenantId=@tenant AND ProgramId=@program ORDER BY Version DESC;`);
 if(owner.recordset.length!==1)fail('REVIEW_PROGRAM_NOT_FOUND',404);
 const result=await request().input('month',sql.Char(7),month).query(`
  WITH Daily AS(
   SELECT a.ReferrerClientID,CONVERT(date,a.OccurredAtUtc) AS UtcDay,COUNT_BIG(*) AS Claims,
    SUM(CONVERT(bigint,CASE WHEN c.Status=N'REVERSED' THEN 1 ELSE 0 END)) AS Reversed,
    SUM(CONVERT(bigint,CASE WHEN c.ClaimID IS NULL OR c.Status NOT IN(N'APPLIED',N'REVERSED')
      OR c.FirstPaidInvID IS NULL OR c.FirstPaidInvID<>a.InvoiceID OR c.FirstPaidInvType IS NULL
      OR c.FirstPaidInvType<>N'مبيعات' THEN 1 ELSE 0 END)) AS Invalid
   FROM dbo.ReferralProgramAllocation a WITH(HOLDLOCK)
   LEFT JOIN dbo.TblReferralVisitClaim c WITH(HOLDLOCK)
    ON c.TenantId=a.TenantId AND c.ClaimID=a.ClaimID AND c.ReferrerClientID=a.ReferrerClientID
   WHERE a.TenantId=@tenant AND a.ProgramId=@program AND a.MonthKey=@month
   GROUP BY a.ReferrerClientID,CONVERT(date,a.OccurredAtUtc)
  )
  SELECT TOP(1001) ReferrerClientID,SUM(Claims) AS GrossClaims,SUM(Reversed) AS ReversedClaims,
   MAX(Claims) AS PeakUtcDayClaims,SUM(Invalid) AS InvalidClaims
  FROM Daily GROUP BY ReferrerClientID ORDER BY ReferrerClientID;`);
 // Do not silently truncate a diagnostic cohort.
 if(result.recordset.length>1000)fail('REVIEW_COHORT_TOO_LARGE');
 const reviewed=result.recordset.map(r=>{
  const referrerId=n(r.ReferrerClientID);
  if(referrerId<1||referrerId>2147483647||n(r.InvalidClaims)!==0)fail('REVIEW_INVALID_LEDGER');
  return {referrerId,...classifyReferralReview({grossClaims:n(r.GrossClaims),reversedClaims:n(r.ReversedClaims),peakUtcDayClaims:n(r.PeakUtcDayClaims)},t)};
 });
 return {programId,monthKey:month,reviewedReferrers:reviewed.length,flagged:reviewed.filter(r=>r.signals.length>0),
  reviewOnly:true as const,financiallyEnabled:false as const};
}
