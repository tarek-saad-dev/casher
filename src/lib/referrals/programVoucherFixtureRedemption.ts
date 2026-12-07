import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {assertDisposableReferralTransaction} from './programAllocationFixtureGuard';
import {parseProgramId} from './programLifecycle';
import {DraftError} from './programDraftContract';
import {assertReferralCheckoutCatalogPrices} from './referralCatalogPriceGuard';
import {priceReferralAtBasisPoints} from './referralCheckoutPolicy';

type Line={proId:number;sPrice:number;qty:number;bonus:number;discountPercent?:number|null;discountValue?:number|null};
const validId=(v:number,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(v)&&v>0&&v<=max;
const fail=(code:string)=>{throw new DraftError(code,409);};

/** Test-only adapter using the existing voucher row; not a public checkout endpoint.
 * Requires an already persisted paid synthetic invoice in the enclosing transaction.
 * Future real POS must reserve before computing payment and derive persisted lines.
 */
export async function redeemDisposableProgramVoucher(tx:Transaction,input:{tenantId:string;clientId:number;voucherId:number;invoiceId:number;lines:Line[]}){
 await assertDisposableReferralTransaction(tx);
 const tenantId=parseProgramId(input.tenantId);
 if(!validId(input.clientId,2147483647)||!validId(input.invoiceId,2147483647)||!validId(input.voucherId))fail('INVALID_VOUCHER_INPUT');
 const request=()=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('client',sql.Int,input.clientId).input('invoice',sql.Int,input.invoiceId);
 // Lock the actual invoice first so another voucher cannot be applied to it.
 const paid=await request().query(`
  SELECT h.SubTotal,h.Dis,h.DisVal,h.GrandTotal FROM dbo.TblinvServHead h WITH(UPDLOCK,HOLDLOCK)
  JOIN dbo.Location l ON l.TenantId=@tenant AND l.LegacyBranchId=h.BranchID AND l.Status=N'active'
  WHERE h.invID=@invoice AND h.invType=N'مبيعات' AND h.ClientID=@client
   AND h.GrandTotal>0 AND h.Payment>=h.GrandTotal AND ISNULL(h.PayDue,0)<=0 AND ISNULL(h.isActive,N'no')=N'no'
   AND (SELECT COALESCE(SUM(p.PayValue),0) FROM dbo.TblinvServPayment p WHERE p.invID=h.invID AND p.invType=h.invType)=h.GrandTotal
   AND NOT EXISTS(SELECT 1 FROM dbo.ReferralProgramCreditSpend s WITH(HOLDLOCK) WHERE s.TenantId=@tenant AND s.InvoiceID=@invoice)
   AND NOT EXISTS(SELECT 1 FROM dbo.TblReferralVisitClaim c WITH(HOLDLOCK) WHERE c.TenantId=@tenant AND c.FirstPaidInvID=@invoice AND c.FirstPaidInvType=N'مبيعات')
   AND NOT EXISTS(SELECT 1 FROM dbo.TblReferralDiscountVoucher v WITH(HOLDLOCK) WHERE v.TenantId=@tenant AND v.UsedInvID=@invoice AND v.UsedInvType=N'مبيعات');`);
 if(paid.recordset.length!==1)fail('VOUCHER_PAID_INVOICE_REQUIRED');
 const voucher=await request().input('voucher',sql.BigInt,input.voucherId).query(`
  SELECT v.DiscountPercent,a.AwardUnits FROM dbo.TblReferralDiscountVoucher v WITH(UPDLOCK,HOLDLOCK)
  JOIN dbo.ReferralProgramAllocation a ON a.TenantId=v.TenantId AND a.ClaimID=v.AllocationClaimID AND a.ReferrerClientID=v.ReferrerClientID
  JOIN dbo.TblReferralVisitClaim c ON c.TenantId=v.TenantId AND c.ClaimID=v.ClaimID AND c.ReferrerClientID=v.ReferrerClientID
  WHERE v.TenantId=@tenant AND v.ReferrerClientID=@client AND v.VoucherID=@voucher AND v.Status=N'ACTIVE'
   AND v.UsedInvID IS NULL AND (v.ExpiresAtUtc IS NULL OR v.ExpiresAtUtc>SYSUTCDATETIME())
   AND c.Status IN(N'APPLIED',N'REVERSED') AND a.RewardUnit=N'VOUCHER_BPS';`);
 const v=voucher.recordset[0];
 const bps=Number(v?.AwardUnits);
 if(voucher.recordset.length!==1||!validId(bps,9999)||Math.round(Number(v.DiscountPercent)*100)!==bps)fail('PROGRAM_VOUCHER_UNAVAILABLE');
 await assertReferralCheckoutCatalogPrices(tx,tenantId,input.lines);
 const expected=priceReferralAtBasisPoints(input.lines,{},bps),p=paid.recordset[0];
 const minor=(x:unknown)=>Math.round(Number(x)*100);
 if(minor(p.SubTotal)!==minor(expected.subTotal)||minor(p.DisVal)!==minor(expected.headerDiscountValue)||
   minor(p.GrandTotal)!==minor(expected.grandTotal)||minor(p.Dis)!==bps)fail('PROGRAM_VOUCHER_PRICE_MISMATCH');
 const updated=await request().input('voucher',sql.BigInt,input.voucherId).query(`
  UPDATE dbo.TblReferralDiscountVoucher SET Status=N'USED',UsedInvID=@invoice,UsedInvType=N'مبيعات',UsedAtUtc=SYSUTCDATETIME()
  WHERE TenantId=@tenant AND ReferrerClientID=@client AND VoucherID=@voucher AND Status=N'ACTIVE' AND UsedInvID IS NULL
   AND (ExpiresAtUtc IS NULL OR ExpiresAtUtc>SYSUTCDATETIME());`);
 if(updated.rowsAffected[0]!==1)fail('PROGRAM_VOUCHER_UNAVAILABLE');
 return {voucherId:input.voucherId,discountBps:bps,invoiceId:input.invoiceId};
}
