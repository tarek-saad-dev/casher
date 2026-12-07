import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {DraftError} from './programDraftContract';
import {referralMonthKey,simulateBudgetedReferral,type ReferralProgramVersion,type ReferralEvaluationFacts} from './programRules';
import {budgetUnit,type ReferralBudgetUsage} from './programBudget';
import {assertDisposableReferralTransaction} from './programAllocationFixtureGuard';
const integer=(n:unknown)=>{const v=Number(n);if(!Number.isSafeInteger(v)||v<0)throw Error('INVALID_ALLOCATION_NUMBER');return v;};
const fail=(code:string):never=>{throw new DraftError(code,409);};
/** Read-only aggregate evaluation after loading the immutable rule version.
 * This does not reserve a reward. */
export async function readReferralProgramUsageDecision(tx:Transaction,program:ReferralProgramVersion,facts:ReferralEvaluationFacts){
 const {tenantId,programId,version}=program,referrerId=facts.referrerId;
 const request=()=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('program',sql.UniqueIdentifier,programId);
 const monthKey=referralMonthKey(facts.occurredAtUtc,program.timeZone);
 const totals=await request().input('referrer',sql.Int,referrerId).input('month',sql.Char(7),monthKey)
  .input('version',sql.Int,version).input('unit',sql.NVarChar(16),program.reward.unit).query(`
  SELECT COUNT_BIG(*) AS ProgramClaims,
   SUM(CONVERT(BIGINT,CASE WHEN ReferrerClientID=@referrer AND MonthKey=@month THEN 1 ELSE 0 END)) AS MemberClaims,
   SUM(CASE WHEN RewardUnit=@unit THEN CASE WHEN @unit=N'VOUCHER_BPS' THEN CONVERT(BIGINT,1) ELSE AwardUnits END ELSE CONVERT(BIGINT,0) END) AS ProgramUnits,
   SUM(CASE WHEN RewardUnit=@unit AND ReferrerClientID=@referrer AND MonthKey=@month THEN CASE WHEN @unit=N'VOUCHER_BPS' THEN CONVERT(BIGINT,1) ELSE AwardUnits END ELSE CONVERT(BIGINT,0) END) AS MemberUnits,
   SUM(CONVERT(BIGINT,CASE WHEN ReferrerClientID=@referrer AND MonthKey=@month AND ProgramVersion=@version THEN 1 ELSE 0 END)) AS VersionClaims,
   SUM(CASE WHEN ReferrerClientID=@referrer AND MonthKey=@month AND ProgramVersion=@version THEN AwardUnits ELSE CONVERT(BIGINT,0) END) AS VersionUnits
  FROM dbo.ReferralProgramAllocation WITH(HOLDLOCK) WHERE TenantId=@tenant AND ProgramId=@program;`);
 const t=totals.recordset[0];
 const n=(x:unknown)=>integer(x??0);
 const usage:ReferralBudgetUsage={tenantId,programId,referrerId,monthKey,unit:budgetUnit(program.reward.unit),
  programClaims:n(t.ProgramClaims),referrerMonthClaims:n(t.MemberClaims),programRewardUnits:n(t.ProgramUnits),referrerMonthRewardUnits:n(t.MemberUnits)};
 // Until migration policy is decided, fail closed on a mid-month version
 // change for tiers rather than paying the first tier twice.
 if(program.reward.kind==='MONTHLY_TIERS'&&usage.referrerMonthClaims!==n(t.VersionClaims))fail('ALLOCATION_MIXED_VERSION_MONTH');
 return simulateBudgetedReferral(program,facts,{
  tenantId,programId,version,referrerId,monthKey,qualifyingCount:n(t.VersionClaims),alreadyAwarded:n(t.VersionUnits)},usage);

}

export async function evaluateDisposableProgramUsage(tx:Transaction,program:ReferralProgramVersion,facts:ReferralEvaluationFacts){
 await assertDisposableReferralTransaction(tx);
 return readReferralProgramUsageDecision(tx,program,facts);
}
