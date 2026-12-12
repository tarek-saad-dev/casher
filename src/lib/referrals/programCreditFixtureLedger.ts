import 'server-only';
import type {Transaction} from 'mssql';
import {getPool,sql} from '@/lib/db';
import {assertDisposableReferralTransaction} from './programAllocationFixtureGuard';
import {stagingCreditSpendPilotEnabled} from './programStagingVoucherPilotPolicy';
import {assertRollbackReferralWriterTransaction,disposableDynamicCreditEnabled,enrollDisposableDynamicCreditTransaction,enrollStagingVoucherPilotTransaction} from './programWriterRollbackGuard';
import {parseProgramId} from './programLifecycle';
import {DraftError} from './programDraftContract';
import {assertReferralCheckoutCatalogPrices} from './referralCatalogPriceGuard';
import {priceReferralCredit} from './programCreditPricing';
import {readReferralCreditTotals as totals} from './programCreditBalanceRead';

type Line={proId:number;sPrice:number;qty:number;bonus:number;discountPercent?:number|null;discountValue?:number|null};
type CreditInput={tenantId:string;clientId:number;amountMinor:number;lines:Line[]};
export type RollbackCreditReservation=CreditInput&{branchId:number;grandTotalMinor:number};
const amountValid=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=1&&v<=1000000000;
const fail=(code:string):never=>{throw new DraftError(code,409);};
const id=(v:number)=>Number.isSafeInteger(v)&&v>0&&v<=2147483647;
function units(raw:unknown){
 const n=Number(raw??0);
 if(!Number.isSafeInteger(n)||n<0)fail('CREDIT_LEDGER_INVALID');
 return n;
}
async function lockOwner(tx:Transaction,tenantId:string,clientId:number){
 const r=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('client',sql.Int,clientId).query(`
  SELECT ClientID FROM dbo.TblClient WITH(UPDLOCK,HOLDLOCK)
  WHERE TenantId=@tenant AND ClientID=@client;`);
 if(r.recordset.length!==1)fail('CREDIT_OWNER_NOT_FOUND');
}
/** CI fixture only; no customer-facing balance or production checkout consumer. */
export async function readDisposableReferralCredit(tx:Transaction,input:{tenantId:string;clientId:number}){
 await assertDisposableReferralTransaction(tx);
 const tenantId=parseProgramId(input.tenantId);
 if(!id(input.clientId))fail('CREDIT_OWNER_NOT_FOUND');
 await lockOwner(tx,tenantId,input.clientId);
 return totals(tx,tenantId,input.clientId);
}
/** CI-only purchase orchestration. Lock the owner and check balance BEFORE
 * the invoice writer acquires any invoice/payment locks. The writer must use
 * this transaction and the supplied canonical price; no independent commit.
 * Omitting the writer is allowed only for an already committed replay.
 * Restored invoices remain tombstoned. */
export async function spendDisposableReferralCredit(tx:Transaction,input:{tenantId:string;clientId:number;invoiceId:number;amountMinor:number;lines:Line[]},
 persistPaidInvoice?:(totals:ReturnType<typeof priceReferralCredit>)=>Promise<void>){
 await assertDisposableReferralTransaction(tx);
 const tenantId=parseProgramId(input.tenantId),{clientId,invoiceId,amountMinor}=input;
 if(!id(clientId)||!id(invoiceId)||!Number.isSafeInteger(amountMinor)||amountMinor<1||amountMinor>1000000000)fail('CREDIT_INVALID_INPUT');
 await lockOwner(tx,tenantId,clientId);
 const q=()=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('client',sql.Int,clientId).input('invoice',sql.Int,invoiceId);
 const old=await q().query(`
  SELECT s.ClientID,s.AmountMinor,CASE WHEN EXISTS(
   SELECT 1 FROM dbo.ReferralProgramCreditRestoration r WITH(HOLDLOCK) WHERE r.TenantId=s.TenantId AND r.InvoiceID=s.InvoiceID
  ) THEN 1 ELSE 0 END AS Restored
  FROM dbo.ReferralProgramCreditSpend s WITH(UPDLOCK,HOLDLOCK)
  WHERE s.TenantId=@tenant AND s.InvoiceID=@invoice;`);
 if(old.recordset.length){
  if(old.recordset.length!==1||Number(old.recordset[0].ClientID)!==clientId||units(old.recordset[0].AmountMinor)!==amountMinor)fail('CREDIT_REPLAY_CONFLICT');
  if(Number(old.recordset[0].Restored)!==0)fail('CREDIT_INVOICE_REFUNDED');
  return {invoiceId,amountMinor,replayed:true};
 }
 if(!persistPaidInvoice)throw new DraftError('CREDIT_INVOICE_WRITER_REQUIRED',409);
 const balance=await totals(tx,tenantId,clientId);
 if(balance.availableMinor<amountMinor)fail('CREDIT_INSUFFICIENT');
 await assertReferralCheckoutCatalogPrices(tx,tenantId,input.lines);
 const expected=priceReferralCredit(input.lines,{},amountMinor);
 await persistPaidInvoice(expected);
 return recordPaidCreditSpend(tx,{tenantId,clientId,invoiceId,amountMinor,lines:input.lines},expected);
}
async function recordPaidCreditSpend(tx:Transaction,input:CreditInput&{invoiceId:number},expected:ReturnType<typeof priceReferralCredit>,branchId?:number){
 const {tenantId,clientId,invoiceId,amountMinor}=input;
 const q=()=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('client',sql.Int,clientId).input('invoice',sql.Int,invoiceId);
 const paid=await q().query(`
  SELECT h.BranchID,h.SubTotal,h.Dis,h.DisVal,h.GrandTotal FROM dbo.TblinvServHead h WITH(UPDLOCK,HOLDLOCK)
  JOIN dbo.Location l ON l.TenantId=@tenant AND l.LegacyBranchId=h.BranchID AND l.Status=N'active'
  WHERE h.invID=@invoice AND h.invType=N'مبيعات' AND h.ClientID=@client
   AND h.GrandTotal>0 AND h.Payment=h.GrandTotal AND ISNULL(h.PayDue,0)<=0 AND ISNULL(h.isActive,N'no')=N'no'
   AND NOT EXISTS(SELECT 1 FROM dbo.Location other WITH(HOLDLOCK)
    WHERE other.LegacyBranchId=h.BranchID AND other.TenantId<>@tenant)
   AND NOT EXISTS(SELECT 1 FROM dbo.TblinvServPayment invalidPayment WITH(HOLDLOCK)
    WHERE invalidPayment.invID=h.invID AND invalidPayment.invType=h.invType
      AND (invalidPayment.PayValue IS NULL OR invalidPayment.PayValue<=0))
   AND (SELECT COALESCE(SUM(p.PayValue),0) FROM dbo.TblinvServPayment p WHERE p.invID=h.invID AND p.invType=h.invType)=h.GrandTotal
   AND NOT EXISTS(SELECT 1 FROM dbo.TblReferralVisitClaim c WITH(HOLDLOCK) WHERE c.TenantId=@tenant AND c.FirstPaidInvID=@invoice AND c.FirstPaidInvType=N'مبيعات')
   AND NOT EXISTS(SELECT 1 FROM dbo.TblReferralDiscountVoucher v WITH(HOLDLOCK) WHERE v.TenantId=@tenant AND v.UsedInvID=@invoice AND v.UsedInvType=N'مبيعات');`);
 const p=paid.recordset[0],minor=(x:unknown)=>Math.round(Number(x)*100);
 if(paid.recordset.length!==1)fail('CREDIT_PAID_INVOICE_REQUIRED');
 if(branchId!==undefined&&Number(p.BranchID)!==branchId)fail('CREDIT_PRICE_MISMATCH');
 if(minor(p.SubTotal)!==minor(expected.subTotal)||minor(p.DisVal)!==amountMinor||
   minor(p.GrandTotal)!==minor(expected.grandTotal)||minor(p.Dis)!==minor(expected.headerDiscountPercent))fail('CREDIT_PRICE_MISMATCH');
 const saved=await q().input('amount',sql.BigInt,amountMinor).query(`
  INSERT dbo.ReferralProgramCreditSpend(TenantId,InvoiceID,ClientID,AmountMinor)
  VALUES(@tenant,@invoice,@client,@amount);`);
 if(saved.rowsAffected[0]!==1)fail('CREDIT_WRITE_FAILED');
 return {invoiceId,amountMinor,replayed:false};
}

/** Disposable fixture only: call immediately before the enclosing FULL refund
 * deletes the original paid invoice and payment. Never commit independently.
 * Production must bind a staff session, refund authorization, audit and
 * invoice/treasury/stock reversal before this operation is released.
 * No partial refund, expiry changes or source-award revocation.
 */
export async function restoreDisposableReferralCredit(tx:Transaction,input:{tenantId:string;clientId:number;invoiceId:number;actorUserId:number}){
 await assertDisposableReferralTransaction(tx);
 return restoreCredit(tx,input);
}
async function restoreCredit(tx:Transaction,input:{tenantId:string;clientId:number;invoiceId:number;actorUserId:number;branchId?:number}){
 const tenantId=parseProgramId(input.tenantId),{clientId,invoiceId,actorUserId}=input;
 if(!id(clientId)||!id(invoiceId)||!id(actorUserId))fail('CREDIT_INVALID_INPUT');
 // Same owner -> spend -> invoice lock sequence as the spend operation.
 await lockOwner(tx,tenantId,clientId);
 const q=()=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('client',sql.Int,clientId).input('invoice',sql.Int,invoiceId);
 const original=await q().query(`
  SELECT s.AmountMinor,CASE WHEN EXISTS(
   SELECT 1 FROM dbo.ReferralProgramCreditRestoration r WITH(UPDLOCK,HOLDLOCK)
    WHERE r.TenantId=s.TenantId AND r.InvoiceID=s.InvoiceID
  ) THEN 1 ELSE 0 END AS Restored
  FROM dbo.ReferralProgramCreditSpend s WITH(UPDLOCK,HOLDLOCK)
  WHERE s.TenantId=@tenant AND s.ClientID=@client AND s.InvoiceID=@invoice;`);
 if(original.recordset.length!==1)fail('CREDIT_SPEND_NOT_FOUND');
 const amountMinor=units(original.recordset[0].AmountMinor);
 if(amountMinor<1||amountMinor>1000000000)fail('CREDIT_LEDGER_INVALID');
 if(Number(original.recordset[0].Restored)!==0)fail('CREDIT_ALREADY_RESTORED');
 // Do not allow restoration of another customer's invoice, an unpaid invoice,
 // or a mismatched discount. This is not proof of actual treasury reversal.
 const invoice=await q().input('amount',sql.BigInt,amountMinor).input('branch',sql.Int,input.branchId??null).query(`
  SELECT h.invID FROM dbo.TblinvServHead h WITH(UPDLOCK,HOLDLOCK)
  JOIN dbo.Location l ON l.TenantId=@tenant AND l.LegacyBranchId=h.BranchID
  WHERE h.invID=@invoice AND h.invType=N'مبيعات' AND h.ClientID=@client
   AND h.GrandTotal>0 AND h.Payment=h.GrandTotal AND ISNULL(h.PayDue,0)<=0 AND ISNULL(h.isActive,N'no')=N'no'
   AND (@branch IS NULL OR h.BranchID=@branch)
   AND CONVERT(BIGINT,h.DisVal*100)=@amount
   AND NOT EXISTS(SELECT 1 FROM dbo.Location other WITH(HOLDLOCK)
    WHERE other.LegacyBranchId=h.BranchID AND other.TenantId<>@tenant)
   AND NOT EXISTS(SELECT 1 FROM dbo.TblinvServPayment invalidPayment WITH(HOLDLOCK)
    WHERE invalidPayment.invID=h.invID AND invalidPayment.invType=h.invType
      AND (invalidPayment.PayValue IS NULL OR invalidPayment.PayValue<=0))
   AND (SELECT COALESCE(SUM(p.PayValue),0) FROM dbo.TblinvServPayment p WHERE p.invID=h.invID AND p.invType=h.invType)=h.GrandTotal;`);
 if(invoice.recordset.length!==1)fail('CREDIT_REFUND_INVOICE_REQUIRED');
 const before=await totals(tx,tenantId,clientId);
 if(before.spentMinor<amountMinor)fail('CREDIT_LEDGER_INVALID');
 const inserted=await q().input('actor',sql.Int,actorUserId).query(`
  INSERT dbo.ReferralProgramCreditRestoration(TenantId,InvoiceID,ActorUserID)
   VALUES(@tenant,@invoice,@actor);`);
 if(inserted.rowsAffected[0]!==1)fail('CREDIT_RESTORE_FAILED');
 const after=await totals(tx,tenantId,clientId);
 if(after.earnedMinor!==before.earnedMinor||after.spentMinor!==before.spentMinor-amountMinor||
    after.availableMinor!==before.availableMinor+amountMinor)fail('CREDIT_LEDGER_INVALID');
 return {invoiceId,restoredMinor:amountMinor,availableMinor:after.availableMinor};
}

/** Enrolled rollback runner only; no live checkout or audited API consumer. */
export async function readRollbackReferralCredit(tx:Transaction,input:{tenantId:string;clientId:number}){
 await assertRollbackReferralWriterTransaction(tx,false,false,true);
 const tenantId=parseProgramId(input.tenantId);
 if(!id(input.clientId))fail('CREDIT_OWNER_NOT_FOUND');
 await lockOwner(tx,tenantId,input.clientId);
 return totals(tx,tenantId,input.clientId);
}
export async function prepareRollbackReferralCredit(tx:Transaction,input:Omit<CreditInput,'amountMinor'>&{branchId:number},quote:unknown){
 await assertRollbackReferralWriterTransaction(tx,false,false,true,input);
 const tenantId=parseProgramId(input.tenantId);
 if(!id(input.clientId)||!id(input.branchId)||!quote||typeof quote!=='object'||Array.isArray(quote)||
 Object.keys(quote).length!==2||!Object.prototype.hasOwnProperty.call(quote,'kind')||!Object.prototype.hasOwnProperty.call(quote,'amountMinor'))fail('CREDIT_INVALID_INPUT');
 const q=quote as Record<string,unknown>,amountMinor=q.amountMinor;
 if(q.kind!=='CREDIT_REDEMPTION'||!amountValid(amountMinor))return fail('CREDIT_INVALID_INPUT');
 await lockOwner(tx,tenantId,input.clientId);
 const balance=await totals(tx,tenantId,input.clientId);
 if(balance.availableMinor<amountMinor)fail('CREDIT_INSUFFICIENT');
 await assertReferralCheckoutCatalogPrices(tx,tenantId,input.lines);
 const pricing=priceReferralCredit(input.lines,{},amountMinor);
 const reservation:RollbackCreditReservation={...input,tenantId,amountMinor,grandTotalMinor:Math.round(pricing.grandTotal*100)};
 return {reservation,pricing};
}
export async function finalizeRollbackReferralCredit(tx:Transaction,r:RollbackCreditReservation,invoice:{invID:number;invType:string;expectedGrandTotal:number}){
 await assertRollbackReferralWriterTransaction(tx,false,false,true,r);
 if(!id(invoice.invID)||invoice.invType!=='مبيعات'||!amountValid(r.amountMinor)||Math.round(invoice.expectedGrandTotal*100)!==r.grandTotalMinor)fail('CREDIT_PRICE_MISMATCH');
 await lockOwner(tx,r.tenantId,r.clientId);
 const balance=await totals(tx,r.tenantId,r.clientId);
 if(balance.availableMinor<r.amountMinor)fail('CREDIT_INSUFFICIENT');
 const expected=priceReferralCredit(r.lines,{},r.amountMinor);
 if(Math.round(expected.grandTotal*100)!==r.grandTotalMinor)fail('CREDIT_PRICE_MISMATCH');
 await recordPaidCreditSpend(tx,{...r,invoiceId:invoice.invID},expected,r.branchId);
}
/** Only called before actual invoice deletion in the enrolled test transaction. */
export async function restoreRollbackReferralCredit(tx:Transaction,input:{tenantId:string;clientId:number;invoiceId:number;actorUserId:number;branchId?:number}){
 if(input.branchId!==undefined)await assertRollbackReferralWriterTransaction(tx,false,false,true,input);
 else await assertRollbackReferralWriterTransaction(tx,false,false,true);
 return restoreCredit(tx,input);
}

/** Preflight only. Credit is a fixed discount; the writer re-locks the owner
 * and recomputes spendable balance under its own transaction. */
export async function readDisposableCreditPricing(input:Omit<CreditInput,'amountMinor'>&{branchId:number},quote:unknown){
 const pilot=stagingCreditSpendPilotEnabled(input);
 if(!pilot&&!disposableDynamicCreditEnabled())throw new DraftError('REFERRALS_DISABLED',503);
 const tx=new sql.Transaction(await getPool());
 await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
 try{
  if(pilot)await enrollStagingVoucherPilotTransaction(tx,input,'credit');
  else await enrollDisposableDynamicCreditTransaction(tx);
  const {pricing}=await prepareRollbackReferralCredit(tx,input,quote);
  await tx.commit();return pricing;
 }catch(e){await tx.rollback().catch(()=>null);throw e;}
}
