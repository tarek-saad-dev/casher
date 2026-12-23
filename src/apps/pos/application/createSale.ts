import 'server-only';
import { completeProductTargetCapture, type PendingProductTarget } from '@/lib/sales/productTargetCapture';
import {hasUnsupportedDynamicQuote} from '@/lib/referrals/dynamicPosPreviewContract';
import {stagingVoucherPilotScopeEnabled} from '@/lib/referrals/programStagingVoucherPilotPolicy';
import {disposableDynamicCheckoutEnabled,enrollDisposableDynamicAwardTransaction,enrollDisposableDynamicVoucherTransaction,enrollDisposableDynamicCreditTransaction,enrollStagingVoucherPilotTransaction} from '@/lib/referrals/programWriterRollbackGuard';
import {ReferralCheckoutError} from '@/lib/referrals/referralCheckoutPolicy';
import {InvoiceAllocatorBusyError,retrySqlDeadlock} from '@/lib/sales/sqlDeadlockRetry';
import { reserveSaleRequest, completeSaleRequest, type SaleIdempotencyIntent } from '@/lib/sales/saleRequestIdempotency.service';

import { getPool, sql } from '@/lib/db';
import {
  buildPosPortsForStaffUser,
} from '@/lib/posComposition';
import { buildSaleCashMovePoster } from '@/lib/posSaleTreasuryComposition';
import {
  executeLegacySaleCreateTransaction,
  type LegacySaleCreateTransactionInput,
} from '../internal/legacySaleCreateAdapter';
import { isPosSaleTreasuryPostingEnabled } from '../internal/posSaleTreasuryFlag';
import { runSalePostCommitEffects } from '../internal/salePostCommitEffects';

export type CreateSaleInput = LegacySaleCreateTransactionInput & {
  productTarget?: PendingProductTarget;
  branchName: string;
  idempotency?: SaleIdempotencyIntent | null;
};

export type CreateSaleResult = {
  invID: number;
  invType: string;
  replayed?: true;
};

export async function createSale(input: CreateSaleInput): Promise<CreateSaleResult> {
  return retrySqlDeadlock(markCommitStarted=>createSaleAttempt(input,markCommitStarted),{enabled:!!input.idempotency,retryAllocatorBusy:true});
}

async function createSaleAttempt(input: CreateSaleInput,markCommitStarted:()=>void) {
  const db = await getPool();
  const transaction = new sql.Transaction(db);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  console.log(`[pos-api]   Transaction started (SERIALIZABLE)`);

  const { branchName, ...txInput } = input;
  try {
    const reservation = await reserveSaleRequest(transaction, input.idempotency ?? null);
    if (reservation?.kind === 'replay') {
      markCommitStarted();
    await transaction.commit();
      return reservation.result;
    }
    let postSaleCashMove = null;
    if (isPosSaleTreasuryPostingEnabled()) {
      const ports = await buildPosPortsForStaffUser(input.userID);
      postSaleCashMove = buildSaleCashMovePoster(ports.tenantId, ports.actor);
    }
    const pilot=hasUnsupportedDynamicQuote(txInput)&&stagingVoucherPilotScopeEnabled(txInput);
    if(hasUnsupportedDynamicQuote(txInput)&&(pilot||disposableDynamicCheckoutEnabled())){
      if(!reservation||(txInput.referralCode!=null&&txInput.referralVoucherId!=null))
        throw new ReferralCheckoutError('REFERRALS_DISABLED','العرض الديناميكي غير متاح',503);
      if(pilot){
        await enrollStagingVoucherPilotTransaction(transaction,txInput,txInput.referralVoucherId!=null?'spend':txInput.referralCode!=null?'award':'credit');
      }else if(txInput.referralVoucherId!=null)await enrollDisposableDynamicVoucherTransaction(transaction);
      else if(txInput.referralCode!=null)await enrollDisposableDynamicAwardTransaction(transaction);
      else await enrollDisposableDynamicCreditTransaction(transaction);
    }
    const { invID, invType, targetRecalcScopes } = await executeLegacySaleCreateTransaction(
      transaction,
      { ...txInput, postSaleCashMove },
    );

    await completeProductTargetCapture(transaction, input, { invID, invType });
    await completeSaleRequest(transaction, reservation, { invID, invType });
    markCommitStarted();
    await transaction.commit();
    console.log(
      `[pos-api]   ✅ COMMITTED — invID=${invID}, invType=${invType}`,
    );
    console.log(`[pos-api] ──── SAVE SALE COMPLETE ────`);

    runSalePostCommitEffects({
      invID,
      invType,
      clientId: input.clientId,
      userID: input.userID,
      grandTotal: input.computed.grandTotal,
      cutClubVoucherRedeemed:typeof input.cutClubVoucherCode==='string'&&input.cutClubVoucherCode.length>0,
      isSplitPayment: input.isSplitPayment,
      headerPaymentMethodId: input.headerPaymentMethodId,
      activeAllocations: input.activeAllocations,
      branchId: input.branchId,
      branchName,
      targetRecalcScopes,
    });

    return { invID, invType };
  } catch (err) {
    const rollbackReason = err instanceof Error ? err.message : String(err);
    console.error(`[pos-api]   ❌ ROLLING BACK — reason: ${rollbackReason}`);
    try {
      await transaction.rollback();
      if(err instanceof InvoiceAllocatorBusyError){
        err.confirmRollback();
        console.warn('[pos-api] allocator contention rolled back', {lockResult:err.lockResult});
      }
      console.log(`[pos-api]   Rollback successful`);
    } catch (rbErr) {
      console.error(
        `[pos-api]   Rollback also failed: ${rbErr instanceof Error ? rbErr.message : rbErr}`,
      );
    }
    throw err;
  }
}
