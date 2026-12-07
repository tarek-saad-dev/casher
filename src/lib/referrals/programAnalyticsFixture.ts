import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {assertDisposableReferralTransaction} from './programAllocationFixtureGuard';
import {parseProgramId} from './programLifecycle';
import {DraftError} from './programDraftContract';

const fail=(code:string,status=409):never=>{throw new DraftError(code,status);};
function count(raw:unknown){
 if(raw==null||!Number.isSafeInteger(Number(raw))||Number(raw)<0)fail('ANALYTICS_LEDGER_INVALID');
 return Number(raw);
}
const units=['CREDIT_MINOR','COINS','VOUCHER_BPS'] as const;
type Unit=typeof units[number];

/** Read-only, disposable SQL program report. Cohort is the stored business
 * month, not a UTC calendar approximation. Current source status is NOT
 * historical as-of status. No aggregate of incompatible reward units.
 * Caller must own the fixture transaction; no member/admin API yet. */
export async function readDisposableReferralProgramAnalytics(tx:Transaction,input:{tenantId:string;programId:string;monthKey:string}){
 await assertDisposableReferralTransaction(tx);
 const tenantId=parseProgramId(input.tenantId),programId=parseProgramId(input.programId),monthKey=input.monthKey;
 if(typeof monthKey!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)||monthKey.startsWith('0000'))fail('ANALYTICS_INVALID_MONTH',400);
 const request=()=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('program',sql.UniqueIdentifier,programId);
 const owner=await request().query(`
  SELECT TOP(1) Version FROM dbo.ReferralProgramDraftVersion WITH(HOLDLOCK)
  WHERE TenantId=@tenant AND ProgramId=@program ORDER BY Version DESC;`);
 if(owner.recordset.length!==1)fail('ANALYTICS_PROGRAM_NOT_FOUND',404);
 const found=await request().input('month',sql.Char(7),monthKey).query(`
  SELECT TOP(101) a.ProgramVersion,a.RewardUnit,COUNT_BIG(*) AS GrossClaims,
   COUNT_BIG(DISTINCT a.ReferrerClientID) AS DistinctReferrers,
   SUM(CONVERT(bigint,CASE WHEN c.Status=N'APPLIED' THEN 1 ELSE 0 END)) AS AppliedClaims,
   SUM(CONVERT(bigint,CASE WHEN c.Status=N'REVERSED' THEN 1 ELSE 0 END)) AS ReversedClaims,
   SUM(CONVERT(bigint,CASE WHEN a.AwardUnits>0 THEN 1 ELSE 0 END)) AS PositiveAwards,
   SUM(CASE WHEN a.RewardUnit=N'VOUCHER_BPS' THEN CONVERT(bigint,0) ELSE a.AwardUnits END) AS GrossUnits,
   SUM(CONVERT(bigint,CASE WHEN c.ClaimID IS NULL OR c.Status NOT IN(N'APPLIED',N'REVERSED')
    OR c.FirstPaidInvID IS NULL OR c.FirstPaidInvID<>a.InvoiceID OR c.FirstPaidInvType IS NULL
    OR c.FirstPaidInvType<>N'مبيعات' THEN 1 ELSE 0 END)) AS InvalidClaims
  FROM dbo.ReferralProgramAllocation a WITH(HOLDLOCK)
  LEFT JOIN dbo.TblReferralVisitClaim c WITH(HOLDLOCK)
   ON c.TenantId=a.TenantId AND c.ClaimID=a.ClaimID AND c.ReferrerClientID=a.ReferrerClientID
  WHERE a.TenantId=@tenant AND a.ProgramId=@program AND a.MonthKey=@month
  GROUP BY a.ProgramVersion,a.RewardUnit ORDER BY a.ProgramVersion,a.RewardUnit;`);
 if(found.recordset.length>100)fail('ANALYTICS_TOO_MANY_GROUPS');
 const groups=found.recordset.map(r=>{
  const version=count(r.ProgramVersion),grossClaims=count(r.GrossClaims),distinctReferrers=count(r.DistinctReferrers);
  const appliedClaims=count(r.AppliedClaims),reversedClaims=count(r.ReversedClaims),positiveAwards=count(r.PositiveAwards);
  const grossUnits=count(r.GrossUnits),unit=String(r.RewardUnit) as Unit;
  if(!units.includes(unit)||version<1||version>10000||grossClaims<1||distinctReferrers<1||distinctReferrers>grossClaims||
     appliedClaims+reversedClaims!==grossClaims||positiveAwards>grossClaims||count(r.InvalidClaims)!==0||
     (unit==='VOUCHER_BPS'&&(positiveAwards!==grossClaims||grossUnits!==0))||
     (unit!=='VOUCHER_BPS'&&((positiveAwards===0)!==(grossUnits===0))))fail('ANALYTICS_LEDGER_INVALID');
  return {version,unit,grossClaims,distinctReferrers,appliedClaims,reversedClaims,positiveAwards,
   grossRewardMinor:unit==='CREDIT_MINOR'?grossUnits:null,grossCoins:unit==='COINS'?grossUnits:null,
   voucherAllocations:unit==='VOUCHER_BPS'?positiveAwards:null};
 });
 // Totals only across compatible counts. Distinct referrers are NOT additive
 // across versions. Credit spends are owner-wide and not attributed here.
 const grossClaims=count(groups.reduce((n,r)=>n+r.grossClaims,0));
 const reversedClaims=count(groups.reduce((n,r)=>n+r.reversedClaims,0));
 return {programId,monthKey,grossClaims,appliedClaims:grossClaims-reversedClaims,reversedClaims,groups,
  reversalRateBps:grossClaims?Math.round(reversedClaims/grossClaims*10000):null,financiallyEnabled:false as const};
}
