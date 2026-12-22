import 'server-only';
import type { Transaction } from 'mssql';
import { sql } from '@/lib/db';
import { ReferralCheckoutError } from './referralCheckoutPolicy';
import {creditRefundSchemaPresent,readCreditInvoiceEvidence,type CreditInvoiceEvidence} from './programCreditInvoiceEvidence';
import {stagingCreditSpendPilotEnabled,stagingVoucherPilotScopeEnabled,stagingAwardUnitAllowed} from './programStagingVoucherPilotPolicy';
import {assertRollbackReferralWriterTransaction,disposableDynamicCreditEnabled,disposableDynamicCoinsEnabled,enrollDisposableDynamicCreditTransaction,enrollDisposableDynamicAwardTransaction,enrollStagingVoucherPilotTransaction} from './programWriterRollbackGuard';
import {restoreRollbackReferralCredit} from './programCreditFixtureLedger';
import {reverseReferralCoinsOnSourceRefund} from './programCoinFixtureLedger';

/**
 * Approved commercial policy (issue #235):
 * - Referrer keeps the 20% reward even when the referred sale is fully refunded.
 * - When the invoice on which a 20% reward was redeemed is fully refunded, its
 *   reward is returned to ACTIVE, subject to its original expiry.
 * - Both transitions happen inside the SAME audited invoice-DELETE transaction.
 * - No partial refund or direct voucher write is exposed by this service.
 */
export function referralRefundEnabled(): boolean {
  return process.env.POS_REFERRAL_REVERSAL_ENABLED === 'true';
}

export type ReferralInvoiceRefundRecord = {
  claimId: number | null;
  voucherId: number | null;
  /** A refunded referral does not revoke the already-issued reward. */
  rewardPreserved: boolean;
  /** The refunded purchase restores its used voucher, never duplicates it. */
  voucherRestored: boolean;
  creditRestoredMinor?:number;
  /** Unspent referral coins taken back from the referrer on a source refund. */
  coinsTakenBackMinor?:number;
};

export type ReferralRefundLedgerSnapshot = {
  claimId: number | null;
  claimStatus: string | null;
  issuedRewardId: number | null;
  issuedRewardStatus: string | null;
  redeemedVoucherId: number | null;
  redeemedVoucherStatus: string | null;
  creditSpend?:CreditInvoiceEvidence;
  allocation?:{programId:string;version:number;unit:string;awardUnits:number};
};

async function schemaReady(transaction: Transaction) {
  const r = await new sql.Request(transaction).query(`
    SELECT
      CASE WHEN OBJECT_ID(N'dbo.TblReferralVisitClaim', N'U') IS NOT NULL
        THEN 1 ELSE 0 END AS HasClaims,
      CASE WHEN OBJECT_ID(N'dbo.TblReferralDiscountVoucher', N'U') IS NOT NULL
        THEN 1 ELSE 0 END AS HasVouchers,
      CASE WHEN OBJECT_ID(N'dbo.ReferralProgramAllocation', N'U') IS NOT NULL THEN 1 ELSE 0 END AS HasAllocations,
      CASE WHEN OBJECT_ID(N'dbo.ReferralProgramCreditSpend', N'U') IS NOT NULL THEN 1 ELSE 0 END AS HasCreditSpend,
      CASE WHEN OBJECT_ID(N'dbo.ReferralProgramCreditRestoration', N'U') IS NOT NULL THEN 1 ELSE 0 END AS HasCreditRestoration;
  `);
  const creditReady=creditRefundSchemaPresent(r.recordset[0]);
  const allocationsReady=Number(r.recordset[0]?.HasAllocations??0)===1;
  const claims = Number(r.recordset[0]?.HasClaims);
  const vouchers = Number(r.recordset[0]?.HasVouchers);
  if (claims === 0 && vouchers === 0) {
    if (referralRefundEnabled()||creditReady||allocationsReady) {
      throw new ReferralCheckoutError(
        'REFERRAL_SCHEMA_UNAVAILABLE', 'جداول الإحالات غير جاهزة للاسترجاع', 503,
      );
    }
    return null; // No referral feature installed yet: legacy delete unchanged.
  }
  if (claims !== 1 || vouchers !== 1) {
    throw new ReferralCheckoutError(
      'REFERRAL_SCHEMA_UNAVAILABLE', 'بيانات الإحالات غير مكتملة', 503,
    );
  }
  return {creditReady,allocationsReady};
}

async function findLedger(
  transaction: Transaction,
  tenantId: string,
  invoiceId: number,
  lock: boolean,
  schema:{creditReady:boolean;allocationsReady:boolean},
) {
  const hint = lock ? ' WITH (UPDLOCK, HOLDLOCK)' : '';
  const linked = await new sql.Request(transaction)
    .input('tenantId', sql.UniqueIdentifier, tenantId)
    .input('invId', sql.Int, invoiceId)
    .query(`
      SELECT c.ClaimID, c.Status
      FROM dbo.TblReferralVisitClaim c${hint}
      WHERE c.TenantId = @tenantId AND c.FirstPaidInvID = @invId
        AND c.FirstPaidInvType = N'مبيعات';
    `);
  const redeemed = await new sql.Request(transaction)
    .input('tenantId', sql.UniqueIdentifier, tenantId)
    .input('invId', sql.Int, invoiceId)
    .query(`
      SELECT v.VoucherID, v.Status
      FROM dbo.TblReferralDiscountVoucher v${hint}
      WHERE v.TenantId = @tenantId AND v.UsedInvID = @invId
        AND v.UsedInvType = N'مبيعات';
    `);
  const credit=schema.creditReady?await readCreditInvoiceEvidence(transaction,tenantId,invoiceId,lock):null;
  if (linked.recordset.length > 1 || redeemed.recordset.length > 1 || (credit&&(linked.recordset.length||redeemed.recordset.length)) ||
      (linked.recordset.length && redeemed.recordset.length)) {
    throw new ReferralCheckoutError('REFERRAL_NOT_ELIGIBLE',
      'الفاتورة مرتبطة بأكثر من حركة إحالة؛ راجع الإدارة قبل الاسترجاع', 409);
  }
  const claim = linked.recordset[0] as { ClaimID: number; Status: string } | undefined;
  const voucher = redeemed.recordset[0] as { VoucherID: number; Status: string } | undefined;
  return { claim, voucher, credit };
}

async function readAllocation(transaction:Transaction,tenantId:string,claimId:number,invoiceId:number){
 const r=await new sql.Request(transaction).input('tenantId',sql.UniqueIdentifier,tenantId).input('claimId',sql.BigInt,claimId).query(`
  SELECT ProgramId,ProgramVersion,RewardUnit,AwardUnits,InvoiceID FROM dbo.ReferralProgramAllocation WITH(HOLDLOCK)
  WHERE TenantId=@tenantId AND ClaimID=@claimId;`);
 if(!r.recordset.length)return null;
 const v=r.recordset[0],version=Number(v.ProgramVersion),awardUnits=Number(v.AwardUnits),unit=String(v.RewardUnit);
 if(r.recordset.length!==1||Number(v.InvoiceID)!==invoiceId||!Number.isSafeInteger(version)||version<1||version>10000||
 !Number.isSafeInteger(awardUnits)||awardUnits<0||awardUnits>1000000000||!['VOUCHER_BPS','CREDIT_MINOR','COINS'].includes(unit))
 throw new ReferralCheckoutError('REFERRAL_NOT_ELIGIBLE','بيانات تخصيص المكافأة غير متطابقة',409);
 return {programId:String(v.ProgramId).toLowerCase(),version,unit,awardUnits};
}

/**
 * Enrich an existing audited-invoice oldData snapshot with referral source
 * IDs and voucher state. These values are recorded by executeAuditedAction
 * with staff user, reason and old invoice snapshot in the same audit.
 */
export async function getReferralRefundAuditSnapshot(
  transaction: Transaction,
  tenantId: string,
  invoiceId: number,
): Promise<ReferralRefundLedgerSnapshot | null> {
  const schema=await schemaReady(transaction);if(!schema)return null;
  const { claim, voucher, credit } = await findLedger(transaction, tenantId, invoiceId, false,schema);
  if (!claim && !voucher && !credit) return null;
  const allocation=claim&&schema.allocationsReady?await readAllocation(transaction,tenantId,claim.ClaimID,invoiceId):null;
  let rewardId: number | null = null;
  let rewardStatus: string | null = null;
  if (claim) {
    const r = await new sql.Request(transaction)
      .input('tenantId', sql.UniqueIdentifier, tenantId)
      .input('claimId', sql.BigInt, claim.ClaimID)
      .query(`
        SELECT VoucherID, Status
        FROM dbo.TblReferralDiscountVoucher
        WHERE TenantId = @tenantId AND ClaimID = @claimId;
      `);
    const expectedCount=allocation&&allocation.unit!=='VOUCHER_BPS'?0:1;
    if (r.recordset.length !== expectedCount) {
      throw new ReferralCheckoutError('REFERRAL_NOT_ELIGIBLE',
        'تعذر توثيق المكافأة المرتبطة بالإحالة', 409);
    }
    if(expectedCount===1){rewardId = Number(r.recordset[0].VoucherID);
    rewardStatus = String(r.recordset[0].Status);}
  }
  return {
    claimId: claim ? Number(claim.ClaimID) : null,
    claimStatus: claim?.Status ?? null,
    issuedRewardId: rewardId,
    issuedRewardStatus: rewardStatus,
    redeemedVoucherId: voucher ? Number(voucher.VoucherID) : null,
    redeemedVoucherStatus: voucher?.Status ?? null,
    ...(credit?{creditSpend:credit}:{}),...(allocation?{allocation}:{}),
  };
}

/**
 * Called in the audited DELETE's execute callback immediately before the
 * existing branch-scoped invoice delete (which reverses stock/treasury).
 * AuditedAction writes the old snapshot and refund reason before COMMIT.
 * Any failure rolls back all referral changes and invoice deletion together.
 */
export async function reverseReferralInvoiceOnFullRefund(
  transaction: Transaction,
  input: { tenantId: string; invoiceId: number; actorUserId?:number; branchId?:number },
): Promise<ReferralInvoiceRefundRecord> {
  const noChange: ReferralInvoiceRefundRecord = {
    claimId: null, voucherId: null, rewardPreserved: false, voucherRestored: false,
  };
  if (!Number.isSafeInteger(input.invoiceId) || input.invoiceId <= 0 || !input.tenantId) {
    throw new ReferralCheckoutError('REFERRAL_NOT_ELIGIBLE', 'فاتورة غير صالحة', 400);
  }
  const schema=await schemaReady(transaction);if(!schema)return noChange;
  const { claim, voucher, credit } = await findLedger(transaction, input.tenantId, input.invoiceId, true,schema);
  if (!claim && !voucher && !credit) return noChange;
  if (!referralRefundEnabled()) {
    throw new ReferralCheckoutError('REFERRAL_NOT_ELIGIBLE',
      'الاسترجاع المرتبط بإحالة يحتاج تفعيل ومراجعة سياسة المكافآت', 409);
  }

  if(credit){
    // Only explicit disposable or synthetic-staging credit redemption refunds.
    // Source-award refund policy remains separate and unchanged.
    const pilot=stagingCreditSpendPilotEnabled(input);
    if(pilot){
      await enrollStagingVoucherPilotTransaction(transaction,input,'credit');
      await assertRollbackReferralWriterTransaction(transaction,false,false,true,input);
    }else{
      if(disposableDynamicCreditEnabled())await enrollDisposableDynamicCreditTransaction(transaction);
      await assertRollbackReferralWriterTransaction(transaction,false,false,true);
    }
    if(credit.restored||!Number.isSafeInteger(input.actorUserId)||Number(input.actorUserId)<1||Number(input.actorUserId)>2147483647)
      throw new ReferralCheckoutError('REFERRAL_NOT_ELIGIBLE','لا يمكن استعادة رصيد الإحالة مرة أخرى أو بدون مسؤول',409);
    const result=await restoreRollbackReferralCredit(transaction,{tenantId:input.tenantId,clientId:credit.clientId,invoiceId:input.invoiceId,actorUserId:input.actorUserId!,...(pilot?{branchId:input.branchId}: {})});
    if(result.restoredMinor!==credit.amountMinor)throw new ReferralCheckoutError('REFERRAL_NOT_ELIGIBLE','قيمة استرجاع الرصيد غير متطابقة',409);
    return {...noChange,creditRestoredMinor:result.restoredMinor};
  }
  // The tenant comes from the staff session; require the invoice's branch to
  // belong to this tenant too. An ownership mismatch never mutates ledger.
  const ownership = await new sql.Request(transaction)
    .input('tenantId', sql.UniqueIdentifier, input.tenantId)
    .input('invId', sql.Int, input.invoiceId)
    .input('claimId', sql.BigInt, claim?.ClaimID ?? null)
    .input('voucherId', sql.BigInt, voucher?.VoucherID ?? null)
    .query(`
      SELECT h.invID
      FROM dbo.TblinvServHead h WITH (UPDLOCK, HOLDLOCK)
      INNER JOIN dbo.Location l WITH (HOLDLOCK)
        ON l.LegacyBranchId = h.BranchID AND l.TenantId = @tenantId
      WHERE h.invID = @invId AND h.invType = N'مبيعات'
        AND NOT EXISTS (
          SELECT 1 FROM dbo.Location other WITH (HOLDLOCK)
          WHERE other.LegacyBranchId = h.BranchID AND other.TenantId <> @tenantId
        )
        AND (
          (@claimId IS NOT NULL AND EXISTS (
            SELECT 1 FROM dbo.TblReferralVisitClaim c WITH (HOLDLOCK)
            WHERE c.TenantId = @tenantId AND c.ClaimID = @claimId
              AND c.FirstPaidInvID = h.invID AND c.FirstPaidInvType = h.invType
              AND c.ReferredClientID = h.ClientID
          ))
          OR (@voucherId IS NOT NULL AND EXISTS (
            SELECT 1 FROM dbo.TblReferralDiscountVoucher v WITH (HOLDLOCK)
            WHERE v.TenantId = @tenantId AND v.VoucherID = @voucherId
              AND v.UsedInvID = h.invID AND v.UsedInvType = h.invType
              AND v.ReferrerClientID = h.ClientID
          ))
        );
    `);
  if (ownership.recordset.length !== 1) {
    throw new ReferralCheckoutError('REFERRAL_NOT_ELIGIBLE',
      'الفاتورة غير تابعة للمنشأة أو لم تعد موجودة', 404);
  }

  if (claim) {
    const allocation=schema.allocationsReady?await readAllocation(transaction,input.tenantId,claim.ClaimID,input.invoiceId):null;
    const live=stagingVoucherPilotScopeEnabled(input);
    if(allocation&&allocation.unit!=='VOUCHER_BPS'){
      if(live){
        // Live scope (staging pilot or production): the reward unit must still be admitted.
        if(!stagingAwardUnitAllowed(allocation.unit,input))
          throw new ReferralCheckoutError('REFERRAL_NOT_ELIGIBLE','استرجاع مكافأة الإحالة غير مفعّل لهذا الفرع',409);
        await enrollStagingVoucherPilotTransaction(transaction,input,'award');
        await assertRollbackReferralWriterTransaction(transaction,true,false,false,input);
      }else if(allocation.unit==='CREDIT_MINOR'){
        if(disposableDynamicCreditEnabled())await enrollDisposableDynamicCreditTransaction(transaction);
        await assertRollbackReferralWriterTransaction(transaction,false,false,true);
      }else{
        if(!disposableDynamicCoinsEnabled())throw new ReferralCheckoutError('REFERRAL_NOT_ELIGIBLE','استرجاع مكافأة النقاط يحتاج مراجعة',409);
        await enrollDisposableDynamicAwardTransaction(transaction);
      }
    }
    if (claim.Status !== 'APPLIED') {
      throw new ReferralCheckoutError('REFERRAL_NOT_ELIGIBLE',
        'حركة الإحالة سبق استرجاعها أو غير قابلة للاسترجاع', 409);
    }
    // Voucher stays ACTIVE or USED. Only source claim history is reversed.
    const reversed = await new sql.Request(transaction)
      .input('tenantId', sql.UniqueIdentifier, input.tenantId)
      .input('invId', sql.Int, input.invoiceId)
      .input('claimId', sql.BigInt, claim.ClaimID)
      .query(`
        UPDATE dbo.TblReferralVisitClaim
        SET Status = N'REVERSED', ReversedAtUtc = SYSUTCDATETIME()
        WHERE TenantId = @tenantId AND ClaimID = @claimId
          AND FirstPaidInvID = @invId AND FirstPaidInvType = N'مبيعات'
          AND Status = N'APPLIED' AND ReversedAtUtc IS NULL;
      `);
    if (reversed.rowsAffected?.[0] !== 1) {
      throw new ReferralCheckoutError('REFERRAL_NOT_ELIGIBLE',
        'الاسترجاع اتنفذ قبل كده أو حالة الإحالة تغيرت', 409);
    }
    if(allocation?.unit==='COINS'){
      // Approved policy: unspent referral coins are taken back, never below zero.
      const coins=await reverseReferralCoinsOnSourceRefund(transaction,{tenantId:input.tenantId,claimId:Number(claim.ClaimID),invoiceId:input.invoiceId,...(live?{branchId:input.branchId}:{})});
      return {claimId:Number(claim.ClaimID),voucherId:null,rewardPreserved:false,voucherRestored:false,coinsTakenBackMinor:coins.takenMinor};
    }
    return {
      claimId: Number(claim.ClaimID), voucherId: null,
      rewardPreserved: true, voucherRestored: false,
    };
  }

  if (voucher) {
    if (voucher.Status !== 'USED') {
      throw new ReferralCheckoutError('REFERRAL_VOUCHER_UNAVAILABLE',
        'المكافأة مش قابلة للاستعادة أو سبق استرجاعها', 409);
    }
    // Refund of the invoice where reward was USED: return the SINGLE original
    // voucher to wallet, keep original ExpiresAtUtc, and clear usage pointers.
    // No new voucher issuance (so no inflation on retries).
    const restored = await new sql.Request(transaction)
      .input('tenantId', sql.UniqueIdentifier, input.tenantId)
      .input('invId', sql.Int, input.invoiceId)
      .input('voucherId', sql.BigInt, voucher.VoucherID)
      .query(`
        UPDATE dbo.TblReferralDiscountVoucher
        SET Status = N'ACTIVE', UsedAtUtc = NULL,
            UsedInvID = NULL, UsedInvType = NULL
        WHERE TenantId = @tenantId AND VoucherID = @voucherId
          AND UsedInvID = @invId AND UsedInvType = N'مبيعات'
          AND Status = N'USED' AND EXISTS (
            SELECT 1 FROM dbo.TblReferralVisitClaim c
            WHERE c.TenantId = dbo.TblReferralDiscountVoucher.TenantId
              AND c.ClaimID = dbo.TblReferralDiscountVoucher.ClaimID
              AND c.ReferrerClientID = dbo.TblReferralDiscountVoucher.ReferrerClientID
              AND c.Status IN (N'APPLIED', N'REVERSED')
          );
      `);
    if (restored.rowsAffected?.[0] !== 1) {
      throw new ReferralCheckoutError('REFERRAL_VOUCHER_UNAVAILABLE',
        'المكافأة سبق استرجاعها أو تغيرت حالتها', 409);
    }
    return {
      claimId: null, voucherId: Number(voucher.VoucherID),
      rewardPreserved: false, voucherRestored: true,
    };
  }
  return noChange;
}
