import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {parseDraftSave,DraftError} from './programDraftContract';
import {parseProgramId} from './programLifecycle';
import {referralMonthKey,simulateBudgetedReferral,type ReferralProgramVersion,type ReferralEvaluationFacts} from './programRules';
import {budgetUnit,type ReferralBudgetUsage} from './programBudget';
import {priceReferralAtBasisPoints} from './referralCheckoutPolicy';
import {assertReferralCheckoutCatalogPrices} from './referralCatalogPriceGuard';
import {assertDisposableReferralTransaction} from './programAllocationFixtureGuard';
import {postDisposableReferralCoins} from './programCoinFixtureLedger';

type AllocationLine={proId:number;sPrice:number;qty:number;bonus:number;discountPercent?:number|null;discountValue?:number|null};
type AllocationInput={tenantId:string;programId:string;claimId:number;lines:AllocationLine[]};
const integer=(n:unknown):number=>{
 const v=Number(n);
 if(!Number.isSafeInteger(v)||v<0)throw Error('INVALID_ALLOCATION_NUMBER');
 return v;
};
const fail=(code:string)=>{throw new DraftError(code,409);};

/** Only the existing disposable localhost CI fixture may exercise this adapter.
 * No production caller or public HTTP endpoint. Percent vouchers and existing
 * loyalty point ledger are exercised here; EGP credit remains evidence only.
 * Future POS integration must replace this fixture guard and derive authoritative
 * visit, service, segment, pricing and payment facts in its own transaction.
 */
export async function recordDisposableReferralAllocation(tx:Transaction,input:AllocationInput){
 await assertDisposableReferralTransaction(tx);
 const tenantId=parseProgramId(input.tenantId),programId=parseProgramId(input.programId);
 if(!Number.isSafeInteger(input.claimId)||input.claimId<1)throw Error('INVALID_ALLOCATION_CLAIM');
 const request=()=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('program',sql.UniqueIdentifier,programId);
 // Serialize every allocation against the exact program across its revisions;
 // same lock ordering as draft and lifecycle management. No separate commit.
 const latest=await request().query(`
  SELECT TOP(1) Version FROM dbo.ReferralProgramDraftVersion WITH(UPDLOCK,HOLDLOCK)
  WHERE TenantId=@tenant AND ProgramId=@program ORDER BY Version DESC;`);
 if(latest.recordset.length!==1)fail('DRAFT_NOT_FOUND');
 const previous=await request().input('claim',sql.BigInt,input.claimId).query(`
  SELECT a.ProgramId,a.ProgramVersion,a.InvoiceID,a.RewardUnit,a.AwardUnits,a.MonthKey,v.VoucherID,v.DiscountPercent
  FROM dbo.ReferralProgramAllocation a WITH(UPDLOCK,HOLDLOCK)
  LEFT JOIN dbo.TblReferralDiscountVoucher v WITH(HOLDLOCK) ON v.TenantId=a.TenantId AND v.AllocationClaimID=a.ClaimID
  WHERE a.TenantId=@tenant AND a.ClaimID=@claim;`);
 const old=previous.recordset[0];
 if(old){
  if(String(old.ProgramId).toLowerCase()!==programId)fail('ALLOCATION_CONFLICT');
  const voucherId=old.VoucherID==null?null:integer(old.VoucherID);
  if(old.RewardUnit==='VOUCHER_BPS'?(voucherId===null||voucherId<1||Math.round(Number(old.DiscountPercent)*100)!==integer(old.AwardUnits)):voucherId!==null)fail('ALLOCATION_VOUCHER_MISMATCH');
  const coinLedgerId=old.RewardUnit==='COINS'?await postDisposableReferralCoins(tx,{tenantId,claimId:input.claimId,replay:true}):null;
  return {replayed:true,programVersion:integer(old.ProgramVersion),invoiceId:integer(old.InvoiceID),
   unit:String(old.RewardUnit),awardUnits:integer(old.AwardUnits),monthKey:String(old.MonthKey),voucherId,coinLedgerId};
 }
 const lifecycle=await request().query(`
  SELECT TOP(1) e.Revision,e.ProgramVersion,e.State,d.Name,d.RulesJson
  FROM dbo.ReferralProgramLifecycleEvent e WITH(UPDLOCK,HOLDLOCK)
  JOIN dbo.ReferralProgramDraftVersion d ON d.TenantId=e.TenantId AND d.ProgramId=e.ProgramId AND d.Version=e.ProgramVersion
  WHERE e.TenantId=@tenant AND e.ProgramId=@program ORDER BY e.Revision DESC;`);
 const v=lifecycle.recordset[0];
 if(!v||v.State!=='APPROVED')fail('PROGRAM_NOT_APPROVED');
 const version=integer(v.ProgramVersion);
 const draft=parseDraftSave({programId,expectedVersion:Math.min(version,9999),name:v.Name,rules:JSON.parse(v.RulesJson)});
 const program:ReferralProgramVersion={...draft.rules,tenantId,programId,version,enabled:true};
 // Fixture supports only first-visit claims and no segment targeting. Never
 // fabricate segment facts or use this path for reactivation.
 if(program.inviteeAudience!=='NEW'||program.referrerSegments.length||program.inviteeSegments.length)fail('ALLOCATION_UNSUPPORTED_SCOPE');
 const claim=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('claim',sql.BigInt,input.claimId).query(`
  SELECT c.ReferrerClientID,c.ReferredClientID,c.FirstPaidInvID,c.AppliedAtUtc,h.BranchID,
    CONVERT(BIGINT,h.SubTotal*100) AS InvoiceMinor,CONVERT(BIGINT,h.Dis*100) AS DiscountBps,
    CONVERT(BIGINT,h.DisVal*100) AS DiscountMinor,CONVERT(BIGINT,h.GrandTotal*100) AS PaidMinor
  FROM dbo.TblReferralVisitClaim c WITH(UPDLOCK,HOLDLOCK)
  JOIN dbo.TblReferralCustomerCode code ON code.TenantId=c.TenantId AND code.ReferralCodeID=c.ReferralCodeID AND code.ReferrerClientID=c.ReferrerClientID
  JOIN dbo.TblinvServHead h ON h.invID=c.FirstPaidInvID AND h.invType=c.FirstPaidInvType AND h.ClientID=c.ReferredClientID
  JOIN dbo.Location l ON l.TenantId=c.TenantId AND l.LegacyBranchId=h.BranchID AND l.Status=N'active'
  WHERE c.TenantId=@tenant AND c.ClaimID=@claim AND c.Status=N'APPLIED' AND c.AppliedAtUtc IS NOT NULL
   AND code.ActivatedAtUtc IS NOT NULL AND h.invType=N'مبيعات' AND h.GrandTotal>0 AND h.Payment>=h.GrandTotal
   AND ISNULL(h.PayDue,0)<=0 AND ISNULL(h.isActive,N'no')=N'no'
   AND (SELECT COALESCE(SUM(p.PayValue),0) FROM dbo.TblinvServPayment p WHERE p.invID=h.invID AND p.invType=h.invType)=h.GrandTotal
   AND NOT EXISTS(SELECT 1 FROM dbo.TblReferralDiscountVoucher legacy WITH(HOLDLOCK) WHERE legacy.TenantId=c.TenantId AND legacy.ClaimID=c.ClaimID);`);
 const c=claim.recordset[0];
 if(!c||integer(c.DiscountBps)!==program.friendDiscountBps)fail('ALLOCATION_PAID_CLAIM_REQUIRED');
 await assertReferralCheckoutCatalogPrices(tx,tenantId,input.lines);
 const price=priceReferralAtBasisPoints(input.lines,{},program.friendDiscountBps);
 if(Math.round(price.subTotal*100)!==integer(c.InvoiceMinor)||Math.round(price.headerDiscountValue*100)!==integer(c.DiscountMinor)||
    Math.round(price.grandTotal*100)!==integer(c.PaidMinor))fail('ALLOCATION_PRICE_MISMATCH');
 const occurredAtUtc=new Date(c.AppliedAtUtc).toISOString(),referrerId=integer(c.ReferrerClientID);
 const facts:ReferralEvaluationFacts={tenantId,occurredAtUtc,referrerId,inviteeId:integer(c.ReferredClientID),
  referrerHasPaidVisit:true,inviteeHasPaidVisit:false,inviteeDaysSinceLastPaidVisit:null,codeActive:true,alreadyClaimed:false,
  branchId:integer(c.BranchID),serviceIds:[...new Set(input.lines.map(l=>l.proId))],referrerSegments:[],inviteeSegments:[],invoiceMinor:integer(c.InvoiceMinor)};
 const monthKey=referralMonthKey(occurredAtUtc,program.timeZone);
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
 const result=simulateBudgetedReferral(program,facts,{
  tenantId,programId,version,referrerId,monthKey,qualifyingCount:n(t.VersionClaims),alreadyAwarded:n(t.VersionUnits)},usage);
 if(!result.eligible||!result.reward)throw new DraftError(result.reason??'ALLOCATION_NOT_ELIGIBLE',409);
 const reward=result.reward,invoiceId=integer(c.FirstPaidInvID);
 await request().input('claim',sql.BigInt,input.claimId).input('referrer',sql.Int,referrerId).input('version',sql.Int,version)
  .input('revision',sql.Int,integer(v.Revision)).input('invoice',sql.Int,invoiceId).input('occurred',sql.DateTime2,new Date(occurredAtUtc))
  .input('month',sql.Char(7),monthKey).input('unit',sql.NVarChar(16),reward.unit).input('award',sql.BigInt,reward.additionalAward).query(`
  INSERT dbo.ReferralProgramAllocation(TenantId,ClaimID,ReferrerClientID,ProgramId,ProgramVersion,LifecycleRevision,InvoiceID,OccurredAtUtc,MonthKey,RewardUnit,AwardUnits)
  VALUES(@tenant,@claim,@referrer,@program,@version,@revision,@invoice,@occurred,@month,@unit,@award);`);
 let voucherId:number|null=null;
 if(reward.unit==='VOUCHER_BPS'){
  const issued=await request().input('claim',sql.BigInt,input.claimId).input('owner',sql.Int,referrerId)
   .input('percent',sql.Decimal(5,2),reward.additionalAward/100).query(`
    INSERT dbo.TblReferralDiscountVoucher(TenantId,ClaimID,ReferrerClientID,AllocationClaimID,DiscountPercent,Status)
    OUTPUT INSERTED.VoucherID VALUES(@tenant,@claim,@owner,@claim,@percent,N'ACTIVE');`);
  voucherId=integer(issued.recordset[0]?.VoucherID);
  if(voucherId<1)fail('ALLOCATION_VOUCHER_MISMATCH');
 }
 const coinLedgerId=reward.unit==='COINS'?await postDisposableReferralCoins(tx,{tenantId,claimId:input.claimId,replay:false}):null;
 return {replayed:false,programVersion:version,invoiceId,unit:reward.unit,awardUnits:reward.additionalAward,monthKey,voucherId,coinLedgerId};
}
