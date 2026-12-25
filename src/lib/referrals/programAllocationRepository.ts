import 'server-only';
import {countsAsNewInvitee,lapsedCutoff} from './referralLapsed';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {parseDraftSave,DraftError} from './programDraftContract';
import {parseProgramId} from './programLifecycle';
import type {ReferralProgramVersion,ReferralEvaluationFacts} from './programRules';
import {readReferralProgramUsageDecision} from './programUsageFixtureRepository';
import {stagingAwardUnitAllowed} from './programStagingVoucherPilotPolicy';
import {assertRollbackReferralWriterTransaction,disposableAwardUnitAllowed,isStagingVoucherPilotTransaction} from './programWriterRollbackGuard';
import {priceReferralAtBasisPoints} from './referralCheckoutPolicy';
import {assertReferralCheckoutCatalogPrices} from './referralCatalogPriceGuard';
import {assertDisposableReferralTransaction} from './programAllocationFixtureGuard';
import {postDisposableReferralCoins,postRollbackReferralCoins} from './programCoinFixtureLedger';
import {readCustomerSegmentSnapshot} from './programSegmentFixtureRepository';

type AllocationLine={proId:number;sPrice:number;qty:number;bonus:number;discountPercent?:number|null;discountValue?:number|null};
type AllocationBinding={version:number;lifecycleRevision:number;branchId:number;invoiceId:number;inviteeId:number;unit:string;awardUnits:number;monthKey:string};
type AllocationInput={tenantId:string;programId:string;claimId:number;lines:AllocationLine[];binding?:AllocationBinding};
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
 return recordAllocation(tx,input,false);
}
export async function recordRollbackWriterReferralAllocation(tx:Transaction,input:AllocationInput&{binding:AllocationBinding}){
 const scope={tenantId:input.tenantId,branchId:input.binding.branchId};
 const admitted=isStagingVoucherPilotTransaction(tx)?stagingAwardUnitAllowed(input.binding.unit,scope):disposableAwardUnitAllowed(input.binding.unit);
 await assertRollbackReferralWriterTransaction(tx,admitted,false,false,scope);
 if(!['VOUCHER_BPS','CREDIT_MINOR','COINS'].includes(input.binding.unit))fail('ALLOCATION_UNSUPPORTED_SCOPE');
 return recordAllocation(tx,input,true);
}
async function recordAllocation(tx:Transaction,input:AllocationInput,rollbackWriter:boolean){
 const tenantId=parseProgramId(input.tenantId),programId=parseProgramId(input.programId);
  const postCoins=rollbackWriter?postRollbackReferralCoins:postDisposableReferralCoins;
 if(!Number.isSafeInteger(input.claimId)||input.claimId<1)throw Error('INVALID_ALLOCATION_CLAIM');
 const request=()=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('program',sql.UniqueIdentifier,programId);
 // Serialize every allocation against the exact program across its revisions;
 // same lock ordering as draft and lifecycle management. No separate commit.
 const latest=await request().query(`
  SELECT TOP(1) Version FROM dbo.ReferralProgramDraftVersion WITH(UPDLOCK,HOLDLOCK)
  WHERE TenantId=@tenant AND ProgramId=@program ORDER BY Version DESC;`);
 if(latest.recordset.length!==1)fail('DRAFT_NOT_FOUND');
 const previous=await request().input('claim',sql.BigInt,input.claimId).query(`
  SELECT a.ProgramId,a.ProgramVersion,a.LifecycleRevision,a.InvoiceID,a.RewardUnit,a.AwardUnits,a.MonthKey,v.VoucherID,v.DiscountPercent,
    c.ReferredClientID AS InviteeID,h.BranchID
  FROM dbo.ReferralProgramAllocation a WITH(UPDLOCK,HOLDLOCK)
  LEFT JOIN dbo.TblReferralDiscountVoucher v WITH(HOLDLOCK) ON v.TenantId=a.TenantId AND v.AllocationClaimID=a.ClaimID
  LEFT JOIN dbo.TblReferralVisitClaim c WITH(HOLDLOCK)
    ON c.TenantId=a.TenantId AND c.ClaimID=a.ClaimID AND c.ReferrerClientID=a.ReferrerClientID
    AND c.FirstPaidInvID=a.InvoiceID AND c.FirstPaidInvType=N'مبيعات'
  LEFT JOIN dbo.TblinvServHead h WITH(HOLDLOCK)
    ON h.invID=a.InvoiceID AND h.invType=c.FirstPaidInvType AND h.ClientID=c.ReferredClientID
  WHERE a.TenantId=@tenant AND a.ClaimID=@claim;`);
 const old=previous.recordset[0];
 if(old){
  if(previous.recordset.length!==1||String(old.ProgramId).toLowerCase()!==programId)fail('ALLOCATION_CONFLICT');
  // A replay must prove the same immutable authorization, not merely the
  // same claim ID. Missing invoice evidence (e.g. after a full refund) is
  // deliberately not accepted for a bound writer replay.
  if(input.binding){
   const b=input.binding;
   if(old.InviteeID==null||old.BranchID==null||
     b.version!==integer(old.ProgramVersion)||b.lifecycleRevision!==integer(old.LifecycleRevision)||
     b.invoiceId!==integer(old.InvoiceID)||b.inviteeId!==integer(old.InviteeID)||b.branchId!==integer(old.BranchID)||
     b.unit!==String(old.RewardUnit)||b.awardUnits!==integer(old.AwardUnits)||b.monthKey!==String(old.MonthKey))
    fail('ALLOCATION_SELECTION_CHANGED');
  }
  const voucherId=old.VoucherID==null?null:integer(old.VoucherID);
  if(old.RewardUnit==='VOUCHER_BPS'?(voucherId===null||voucherId<1||Math.round(Number(old.DiscountPercent)*100)!==integer(old.AwardUnits)):voucherId!==null)fail('ALLOCATION_VOUCHER_MISMATCH');
  if(rollbackWriter&&!['VOUCHER_BPS','CREDIT_MINOR','COINS'].includes(String(old.RewardUnit)))fail('ALLOCATION_UNSUPPORTED_SCOPE');
  const coinLedgerId=old.RewardUnit==='COINS'?await postCoins(tx,{tenantId,claimId:input.claimId,replay:true,branchId:input.binding?.branchId}):null;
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
 if(rollbackWriter&&!['VOUCHER_BPS','CREDIT_MINOR','COINS'].includes(program.reward.unit))fail('ALLOCATION_UNSUPPORTED_SCOPE');
 if(program.inviteeAudience!=='NEW'||(!input.binding&&(program.referrerSegments.length||program.inviteeSegments.length)))fail('ALLOCATION_UNSUPPORTED_SCOPE');
 if(input.binding&&(input.binding.version!==version||input.binding.lifecycleRevision!==integer(v.Revision)))fail('ALLOCATION_SELECTION_CHANGED');
 const claim=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('claim',sql.BigInt,input.claimId).query(`
  SELECT c.ReferrerClientID,c.ReferredClientID,c.FirstPaidInvID,c.AppliedAtUtc,h.BranchID,
    CONVERT(BIGINT,h.SubTotal*100) AS InvoiceMinor,CONVERT(BIGINT,h.Dis*100) AS DiscountBps,
    CONVERT(BIGINT,h.DisVal*100) AS DiscountMinor,CONVERT(BIGINT,h.GrandTotal*100) AS PaidMinor
  FROM dbo.TblReferralVisitClaim c WITH(UPDLOCK,HOLDLOCK)
  JOIN dbo.TblReferralCustomerCode code ON code.TenantId=c.TenantId AND code.ReferralCodeID=c.ReferralCodeID AND code.ReferrerClientID=c.ReferrerClientID
  JOIN dbo.TblinvServHead h WITH(HOLDLOCK) ON h.invID=c.FirstPaidInvID AND h.invType=c.FirstPaidInvType AND h.ClientID=c.ReferredClientID
  JOIN dbo.Location l WITH(HOLDLOCK) ON l.TenantId=c.TenantId AND l.LegacyBranchId=h.BranchID AND l.Status=N'active'
  WHERE c.TenantId=@tenant AND c.ClaimID=@claim AND c.Status=N'APPLIED' AND c.AppliedAtUtc IS NOT NULL
   AND code.ActivatedAtUtc IS NOT NULL AND h.invType=N'مبيعات' AND h.GrandTotal>0 AND h.Payment=h.GrandTotal
   AND ISNULL(h.PayDue,0)<=0 AND ISNULL(h.isActive,N'no')=N'no'
   AND NOT EXISTS(SELECT 1 FROM dbo.Location other WITH(HOLDLOCK)
     WHERE other.LegacyBranchId=h.BranchID AND other.TenantId<>@tenant)
   AND NOT EXISTS(SELECT 1 FROM dbo.TblinvServPayment invalidPayment WITH(HOLDLOCK)
     WHERE invalidPayment.invID=h.invID AND invalidPayment.invType=h.invType
       AND (invalidPayment.PayValue IS NULL OR invalidPayment.PayValue<=0))
   AND (SELECT COALESCE(SUM(p.PayValue),0) FROM dbo.TblinvServPayment p WITH(HOLDLOCK) WHERE p.invID=h.invID AND p.invType=h.invType)=h.GrandTotal
   AND NOT EXISTS(SELECT 1 FROM dbo.TblReferralDiscountVoucher legacy WITH(HOLDLOCK) WHERE legacy.TenantId=c.TenantId AND legacy.ClaimID=c.ClaimID);`);
 const c=claim.recordset[0];
 if(claim.recordset.length!==1||!c||integer(c.DiscountBps)!==program.friendDiscountBps)fail('ALLOCATION_PAID_CLAIM_REQUIRED');
 await assertReferralCheckoutCatalogPrices(tx,tenantId,input.lines);
 const price=priceReferralAtBasisPoints(input.lines,{},program.friendDiscountBps);
 if(Math.round(price.subTotal*100)!==integer(c.InvoiceMinor)||Math.round(price.headerDiscountValue*100)!==integer(c.DiscountMinor)||
    Math.round(price.grandTotal*100)!==integer(c.PaidMinor))fail('ALLOCATION_PRICE_MISMATCH');
 const occurredAtUtc=new Date(c.AppliedAtUtc).toISOString(),referrerId=integer(c.ReferrerClientID);
 const inviteeId=integer(c.ReferredClientID),invoiceId=integer(c.FirstPaidInvID),branchId=integer(c.BranchID);
 let referrerSegments:string[]=[],inviteeSegments:string[]=[];
 if(input.binding){
  if(input.binding.branchId!==branchId||input.binding.invoiceId!==invoiceId||input.binding.inviteeId!==inviteeId)fail('ALLOCATION_SELECTION_CHANGED');
  const owner=await readCustomerSegmentSnapshot(tx,{tenantId,clientId:referrerId,keys:program.referrerSegments});
  const invitee=await readCustomerSegmentSnapshot(tx,{tenantId,clientId:inviteeId,keys:program.inviteeSegments,excludeInvoiceId:invoiceId,recentSince:lapsedCutoff(new Date(c.AppliedAtUtc))});
  // A customer away for 5 months before this invoice counts as new (owner rule 2026-12-25).
  if(owner.facts.paidInvoiceCount===0||!countsAsNewInvitee(invitee.facts.paidInvoiceCount,invitee.recentPaidCount??invitee.facts.paidInvoiceCount))fail('ALLOCATION_SELECTION_CHANGED');
  referrerSegments=owner.segments;inviteeSegments=invitee.segments;
 }
 const facts:ReferralEvaluationFacts={tenantId,occurredAtUtc,referrerId,inviteeId,
  referrerHasPaidVisit:true,inviteeHasPaidVisit:false,inviteeDaysSinceLastPaidVisit:null,codeActive:true,alreadyClaimed:false,
  branchId,serviceIds:[...new Set(input.lines.map(l=>l.proId))],referrerSegments,inviteeSegments,invoiceMinor:integer(c.InvoiceMinor)};
 const result=await readReferralProgramUsageDecision(tx,program,facts);
 if(!result.eligible||!result.reward)throw new DraftError(result.reason??'ALLOCATION_NOT_ELIGIBLE',409);
 const reward=result.reward,monthKey=reward.monthKey;
 if(input.binding&&(input.binding.unit!==reward.unit||input.binding.awardUnits!==reward.additionalAward||input.binding.monthKey!==monthKey))fail('ALLOCATION_SELECTION_CHANGED');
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
 const coinLedgerId=reward.unit==='COINS'?await postCoins(tx,{tenantId,claimId:input.claimId,replay:false,branchId:input.binding?.branchId}):null;
 return {replayed:false,programVersion:version,invoiceId,unit:reward.unit,awardUnits:reward.additionalAward,monthKey,voucherId,coinLedgerId};
}
