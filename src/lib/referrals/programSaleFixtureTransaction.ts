import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {DraftError} from './programDraftContract';
import {parseProgramId} from './programLifecycle';
import {assertDisposableReferralTransaction} from './programAllocationFixtureGuard';
import {previewDisposableReferralProgram} from './programSelectionFixtureRepository';
import {recordDisposableReferralAllocation} from './programAllocationRepository';
import {createSaleIdempotencyIntent,reserveSaleRequest,completeSaleRequest} from '@/lib/sales/saleRequestIdempotency.service';

type Selection=Extract<Awaited<ReturnType<typeof previewDisposableReferralProgram>>,{kind:'MATCH'}>;
type PreviewInput=Parameters<typeof previewDisposableReferralProgram>[1];
type Quote={programId:string;version:number;lifecycleRevision:number;friendDiscountBps:number;grandTotalMinor:number;unit:string;awardUnits:number;monthKey:string};
export function disposableReferralQuote(s:Selection):Quote{
 return {programId:s.programId,version:s.version,lifecycleRevision:s.lifecycleRevision,friendDiscountBps:s.friendDiscountBps,
  grandTotalMinor:Math.round(s.pricing.grandTotal*100),unit:s.reward.unit,awardUnits:s.reward.additionalAward,monthKey:s.reward.monthKey};
}
const fail=(code:string):never=>{throw new DraftError(code,409);};
const id=(v:number)=>Number.isSafeInteger(v)&&v>0&&v<=2147483647;
/** End-to-end disposable SQL orchestration ONLY. Serializes fixture sales per
 * tenant before any invoice/claim locks. Production needs narrower reviewed
 * locking compatible with both existing POS writers, stock and cash movement.
 * Callback must persist using the caller's transaction, never commit itself.
 */
export async function executeDisposableDynamicReferralSale(tx:Transaction,input:PreviewInput&{
 actorUserId:number;requestId:string;invoiceId:number;expected:Quote;
},persist:(price:Selection['pricing'])=>Promise<void>){
 await assertDisposableReferralTransaction(tx);
 const tenantId=parseProgramId(input.tenantId);
 if(!id(input.actorUserId)||!id(input.invoiceId)||!id(input.clientId)||!id(input.branchId))fail('INVALID_DYNAMIC_SALE');
 const tenantLock=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).query(`
  SELECT TenantId FROM dbo.Tenant WITH(UPDLOCK,HOLDLOCK) WHERE TenantId=@tenant AND Status=N'active';`);
 if(tenantLock.recordset.length!==1)fail('INVALID_DYNAMIC_SALE');
 const intent=createSaleIdempotencyIntent({tenantId,userId:input.actorUserId,branchId:input.branchId,rawRequestId:input.requestId,
  payload:{kind:'DISPOSABLE_DYNAMIC_REFERRAL',clientId:input.clientId,invoiceId:input.invoiceId,code:input.code,lines:input.lines,expected:input.expected}});
 if(!intent)throw new DraftError('IDEMPOTENCY_REQUIRED',503);
 const reservation=await reserveSaleRequest(tx,intent);
 if(!reservation)throw new DraftError('IDEMPOTENCY_REQUIRED',503);
 if(reservation.kind==='replay')return {invoiceId:reservation.result.invID,replayed:true};
 const selected=await previewDisposableReferralProgram(tx,input);
 if(selected.kind!=='MATCH')fail(selected.kind==='BLOCKED'?selected.reason??'DYNAMIC_PROGRAM_BLOCKED':'DYNAMIC_PROGRAM_UNAVAILABLE');
 if(selected.kind!=='MATCH')throw Error('UNREACHABLE');
 const quote=disposableReferralQuote(selected);
 if(!input.expected||Object.keys(quote).some(k=>quote[k as keyof Quote]!==input.expected[k as keyof Quote]))fail('DYNAMIC_QUOTE_CHANGED');
 // A fresh quote is recomputed from locked database facts; expected is only
 // an equality guard and cannot authorize a discount or determine a winner.
 const claim=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('client',sql.Int,input.clientId)
  .input('code',sql.NVarChar(32),input.code.trim().toUpperCase()).query(`
  INSERT dbo.TblReferralVisitClaim(TenantId,ReferralCodeID,ReferrerClientID,ReferredClientID,Status)
  OUTPUT INSERTED.ClaimID
  SELECT c.TenantId,c.ReferralCodeID,c.ReferrerClientID,@client,N'PENDING'
  FROM dbo.TblReferralCustomerCode c WITH(UPDLOCK,HOLDLOCK)
  WHERE c.TenantId=@tenant AND c.Code=@code AND c.ActivatedAtUtc IS NOT NULL
   AND c.ReferrerClientID<>@client AND NOT EXISTS(
    SELECT 1 FROM dbo.TblReferralVisitClaim WITH(UPDLOCK,HOLDLOCK) WHERE TenantId=@tenant AND ReferredClientID=@client);`);
 const claimId=Number(claim.recordset[0]?.ClaimID);
 if(claim.recordset.length!==1||!Number.isSafeInteger(claimId)||claimId<1)fail('DYNAMIC_CLAIM_UNAVAILABLE');
 await persist(selected.pricing);
 const applied=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('claim',sql.BigInt,claimId)
  .input('invoice',sql.Int,input.invoiceId).query(`
  UPDATE dbo.TblReferralVisitClaim SET Status=N'APPLIED',FirstPaidInvID=@invoice,FirstPaidInvType=N'مبيعات',AppliedAtUtc=SYSUTCDATETIME()
  WHERE TenantId=@tenant AND ClaimID=@claim AND Status=N'PENDING';`);
 if(applied.rowsAffected[0]!==1)fail('DYNAMIC_CLAIM_UNAVAILABLE');
 await recordDisposableReferralAllocation(tx,{tenantId,programId:quote.programId,claimId,lines:input.lines,
  binding:{version:quote.version,lifecycleRevision:quote.lifecycleRevision,branchId:input.branchId,invoiceId:input.invoiceId,inviteeId:input.clientId,
   unit:quote.unit,awardUnits:quote.awardUnits,monthKey:quote.monthKey}});
 await completeSaleRequest(tx,reservation,{invID:input.invoiceId,invType:'مبيعات'});
 return {invoiceId:input.invoiceId,replayed:false};
}
