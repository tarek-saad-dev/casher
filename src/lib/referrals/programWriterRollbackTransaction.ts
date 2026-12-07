import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {DraftError} from './programDraftContract';
import {parseProgramId} from './programLifecycle';
import {assertRollbackReferralWriterTransaction} from './programWriterRollbackGuard';
import {readReferralProgramSelection,type ReferralSelectionInput} from './programSelectionFixtureRepository';
import {recordRollbackWriterReferralAllocation} from './programAllocationRepository';
import {disposableReferralQuote} from './programSaleFixtureTransaction';
export type RollbackWriterReservation={tenantId:string;clientId:number;branchId:number;claimId:number;lines:ReferralSelectionInput['lines'];quote:ReturnType<typeof disposableReferralQuote>};
const fail=(code:string):never=>{throw new DraftError(code,409);};
export async function prepareRollbackWriterReferral(tx:Transaction,input:ReferralSelectionInput,expected:unknown){
 await assertRollbackReferralWriterTransaction(tx);
 const tenantId=parseProgramId(input.tenantId);
 const selected=await readReferralProgramSelection(tx,{...input,tenantId});
 if(selected.kind!=='MATCH')throw new DraftError(selected.kind==='BLOCKED'?selected.reason??'DYNAMIC_PROGRAM_BLOCKED':'DYNAMIC_PROGRAM_UNAVAILABLE',409);
 const quote=disposableReferralQuote(selected);
 if(!expected||typeof expected!=='object'||Object.keys(expected).length!==Object.keys(quote).length||
 Object.keys(quote).some(k=>quote[k as keyof typeof quote]!==(expected as Record<string,unknown>)[k]))fail('DYNAMIC_QUOTE_CHANGED');
 if(!['VOUCHER_BPS','CREDIT_MINOR','COINS'].includes(quote.unit))fail('ALLOCATION_UNSUPPORTED_SCOPE');
 const r=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('client',sql.Int,input.clientId)
  .input('code',sql.NVarChar(32),input.code.trim().toUpperCase()).query(`
  INSERT dbo.TblReferralVisitClaim(TenantId,ReferralCodeID,ReferrerClientID,ReferredClientID,Status)
  OUTPUT INSERTED.ClaimID
  SELECT c.TenantId,c.ReferralCodeID,c.ReferrerClientID,@client,N'PENDING'
  FROM dbo.TblReferralCustomerCode c WITH(UPDLOCK,HOLDLOCK)
  WHERE c.TenantId=@tenant AND c.Code=@code AND c.ActivatedAtUtc IS NOT NULL
   AND c.ReferrerClientID<>@client AND NOT EXISTS(
    SELECT 1 FROM dbo.TblReferralVisitClaim WITH(UPDLOCK,HOLDLOCK) WHERE TenantId=@tenant AND ReferredClientID=@client);`);
 const claimId=Number(r.recordset[0]?.ClaimID);
 if(r.recordset.length!==1||!Number.isSafeInteger(claimId)||claimId<1)fail('DYNAMIC_CLAIM_UNAVAILABLE');
 const reservation:RollbackWriterReservation={tenantId,clientId:input.clientId,branchId:input.branchId,claimId,lines:input.lines,quote};
 return {reservation,pricing:selected.pricing};
}
export async function finalizeRollbackWriterReferral(tx:Transaction,r:RollbackWriterReservation,invoice:{invID:number;invType:string;expectedGrandTotal:number}){
 await assertRollbackReferralWriterTransaction(tx);
 if(invoice.invType!=='مبيعات'||Math.round(invoice.expectedGrandTotal*100)!==r.quote.grandTotalMinor)fail('DYNAMIC_QUOTE_CHANGED');
 const updated=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,r.tenantId).input('claim',sql.BigInt,r.claimId)
  .input('invoice',sql.Int,invoice.invID).query(`
 UPDATE dbo.TblReferralVisitClaim SET Status=N'APPLIED',FirstPaidInvID=@invoice,FirstPaidInvType=N'مبيعات',AppliedAtUtc=SYSUTCDATETIME()
 WHERE TenantId=@tenant AND ClaimID=@claim AND Status=N'PENDING';`);
 if(updated.rowsAffected[0]!==1)fail('DYNAMIC_CLAIM_UNAVAILABLE');
 await recordRollbackWriterReferralAllocation(tx,{tenantId:r.tenantId,programId:r.quote.programId,claimId:r.claimId,lines:r.lines,
  binding:{version:r.quote.version,lifecycleRevision:r.quote.lifecycleRevision,branchId:r.branchId,invoiceId:invoice.invID,inviteeId:r.clientId,
   unit:r.quote.unit,awardUnits:r.quote.awardUnits,monthKey:r.quote.monthKey}});
}
