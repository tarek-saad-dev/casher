import 'server-only';
import { linkVerifiedInvoiceReplacement } from '@/lib/sales/invoiceCorrectionReplacement';
import { resolveCatalogSnapshotKind } from '@/lib/catalog/catalogItemKind';
import { completeProductTargetCapture, type PendingProductTarget } from '@/lib/sales/productTargetCapture';
import {stagingVoucherPilotScopeEnabled} from '@/lib/referrals/programStagingVoucherPilotPolicy';
import {disposableDynamicCheckoutEnabled,enrollDisposableDynamicAwardTransaction,enrollDisposableDynamicVoucherTransaction,enrollDisposableDynamicCreditTransaction,enrollStagingVoucherPilotTransaction} from '@/lib/referrals/programWriterRollbackGuard';
import {ReferralCheckoutError} from '@/lib/referrals/referralCheckoutPolicy';
import {InvoiceAllocatorBusyError,retrySqlDeadlock} from '@/lib/sales/sqlDeadlockRetry';
import { stageVoucherOnNewSale, assertVoucherZeroCollection, assertVoucherInvoiceHasNoCollection, requireCutClubZeroPayment, assertNoCutClubInternalPayment } from '@/lib/cut-club/stagingInvoiceClaim';
import { reserveSaleRequest, completeSaleRequest, type SaleIdempotencyIntent } from '@/lib/sales/saleRequestIdempotency.service';
import { preparePosReferral, finalizePosReferral, type PosReferralSaleFields } from '@/lib/referrals/posReferralTransaction';
import {hasUnsupportedDynamicQuote} from '@/lib/referrals/dynamicPosPreviewContract';
import { requireStagingZeroPayment, assertNoZeroInvoiceCash } from '@/lib/campaigns/december-exam/stagingZeroPayment';
import { quoteDecemberInTransaction, persistDecemberRedemption, DecemberCheckoutError, type DecemberClaim } from '@/lib/campaigns/december-exam/stagingCheckout';
import { confirmStagingDecemberReferral } from '@/lib/campaigns/december-exam/stagingInvoiceReferral';

/**
 * Pre-extraction POST /api/sales transaction.
 *
 * DRVO-008 keeps this copy so manifest rollout=legacy and
 * DRVO_FORCE_POS_PATH=legacy run the previous in-route sale create.
 * It must not call POS createSale. The extracted path is createSale.
 */
import type { Transaction } from 'mssql';
import { getPool, sql, allocateInvID } from '@/lib/db';
import type { SplitPaymentConfig } from '@/lib/clearingMethod';
import { redistributeFromClearing } from '@/lib/splitPaymentService';
import type { InvoiceItemsTotals } from '@/lib/sales/service-line-totals';
import { getCairoInvTimeDotStr, getCairoPayTimeStr } from '@/lib/businessDate';
import { lockOperationalWrite } from '@/lib/branch/operationalGates';
import type { TargetRecalcScope } from '@/lib/payroll/employee-target/employee-target-recalc-scope';
import { runSalePostCommitEffects } from '@/apps/pos/internal/salePostCommitEffects';

type InvoicePaymentAllocationInput = {
  paymentMethodId: number;
  amount: number;
};

type LegacySaleCreateItemInput = {
  proId: number;
  empId: number;
  sPrice: number;
  bonus: number;
  qty: number;
  dis: number;
  disVal: number;
  notes: string;
};

type LegacySaleCreateTransactionInput = PosReferralSaleFields & {
  cutClubVoucherCode?: unknown;
  /** CUT STORE order this invoice hands over (pay at branch). */
  commerceOrderId?: number | null;
  /** CUT PASS visits to use on this invoice (already parsed). */
  cutPassUnitIds?: number[];
  replacementCorrectionEventId?: string;
  items: LegacySaleCreateItemInput[];
  clientId: number | null;
  notes: string;
  notes2?: string;
  payCash: number;
  payVisa: number;
  paymentAllocations: InvoicePaymentAllocationInput[];
  computed: InvoiceItemsTotals;
  decemberClaim?: DecemberClaim;
  branchId: number;
  businessDayId: number;
  shiftMoveID: number;
  invDate: string | Date;
  userID: number;
  splitCfg: SplitPaymentConfig;
  activeAllocations: InvoicePaymentAllocationInput[];
  isSplitPayment: boolean;
  headerPaymentMethodId: number;
};

type LegacySaleCreateTransactionResult = {
  invID: number;
  invType: string;
  targetRecalcScopes: TargetRecalcScope[];
};

/** Internal transaction executor also used by guarded rollback-only staging acceptance. */
export async function executeInRouteSaleCreateTransaction(
  transaction: Transaction,
  input: LegacySaleCreateTransactionInput,
): Promise<LegacySaleCreateTransactionResult> {
  const {
    items,
    clientId,
    notes,
    notes2,
    payCash,
    payVisa,
    computed,
    branchId,
    businessDayId,
    shiftMoveID,
    invDate,
    userID,
    splitCfg,
    activeAllocations,
    isSplitPayment,
    headerPaymentMethodId,
  } = input;

  const subTotal = computed.subTotal;
  const disPercent = computed.headerDiscountPercent;
  const disVal = computed.headerDiscountValue;
  const grandTotal = computed.grandTotal;
  const totalBonus = computed.totalBonus;
  const totalQty = computed.totalQty;

  await lockOperationalWrite(transaction, {
    branchId,
    businessDayId,
    shiftSessionId: shiftMoveID,
    requireShift: true,
  });

  const hasCutClubVoucher=input.cutClubVoucherCode!==undefined&&input.cutClubVoucherCode!==null&&input.cutClubVoucherCode!=='';
  // Reject stacking at both authoritative writers, even if called without HTTP.
  if(hasCutClubVoucher&&(hasUnsupportedDynamicQuote(input)||input.decemberClaim||input.referralCode!=null||input.referralVoucherId!=null||
    input.notes2?.includes('[groomPackage]')||computed.headerDiscountPercent!==0||computed.headerDiscountValue!==0))
    throw Error('CUT_CLUB_VOUCHER_DISCOUNT_CONFLICT');
  if (hasCutClubVoucher) assertVoucherZeroCollection({
    grandTotal, payCash, payVisa, isSplitPayment, activeAllocations,
    paymentAllocations: input.paymentAllocations,
    headerPaymentMethodId, clearingMethodId: splitCfg.clearingMethodId,
  });
  await assertNoCutClubInternalPayment(transaction,hasCutClubVoucher ? undefined : headerPaymentMethodId,
    [...(input.paymentAllocations ?? []),...activeAllocations]);
  if (hasCutClubVoucher &&
      (await requireCutClubZeroPayment(transaction, input.tenantId ?? '', branchId)) !== headerPaymentMethodId)
    throw Error('CUT_CLUB_ZERO_PAYMENT_NOT_READY');
  const referral = hasCutClubVoucher ? null : await preparePosReferral(transaction, input);
  const decemberQuote = input.decemberClaim ? await quoteDecemberInTransaction(transaction, {
    tenantId: input.decemberClaim.tenantId, branchId, clientId, items,
  }) : null;
  if (decemberQuote && (decemberQuote.discountPiasters !== input.decemberClaim!.expectedDiscountMinor ||
    decemberQuote.discountPiasters !== Math.round(disVal * 100) ||
    decemberQuote.payablePiasters !== Math.round(grandTotal * 100) ||
    decemberQuote.subtotalMinor !== Math.round(subTotal * 100) ||
    decemberQuote.percent !== disPercent)) {
    throw new DecemberCheckoutError('DECEMBER_QUOTE_CHANGED');
  }

  const decemberZero = !!decemberQuote && decemberQuote.payablePiasters === 0;
  if (decemberZero && ((await requireStagingZeroPayment(transaction)) !== headerPaymentMethodId ||
      activeAllocations.length !== 0 || isSplitPayment || payCash !== 0 || payVisa !== 0)) {
    throw new DecemberCheckoutError('DECEMBER_ZERO_PAYMENT_NOT_READY');
  }

  const newInvID = await allocateInvID(transaction, 'TblinvServHead', 'مبيعات', 5000);
  console.log(`[pos-api]   Generated invID=${newInvID} for invType=مبيعات`);

  const now = new Date();
  const invTime = getCairoInvTimeDotStr(now);
  const invType = 'مبيعات';
  const notesText = notes || 'مبيعات';
  const payTimeStr = getCairoPayTimeStr(now);

  const headReq = new sql.Request(transaction);
  headReq
    .input('invID', sql.Int, newInvID)
    .input('invType', sql.NVarChar(20), invType)
    .input('invDate', sql.Date, invDate)
    .input('invTime', sql.NVarChar(50), invTime)
    .input('ClientID', sql.Int, clientId || null)
    .input('UserID', sql.Int, userID)
    .input('TotalQty', sql.Decimal(10, 2), totalQty)
    .input('SubTotal', sql.Decimal(10, 2), subTotal)
    .input('Dis', sql.Decimal(6, 2), disPercent)
    .input('DisVal', sql.Decimal(10, 2), disVal)
    .input('Tax', sql.Decimal(6, 2), 0)
    .input('TaxVal', sql.Decimal(10, 2), 0)
    .input('GrandTotal', sql.Decimal(10, 2), grandTotal)
    .input('invNotes', sql.NVarChar(50), notesText.substring(0, 50))
    .input('TotalBonus', sql.Decimal(10, 2), decemberQuote ? 0 : totalBonus)
    .input('ShiftMoveID', sql.Int, shiftMoveID)
    .input('Notes', sql.NVarChar(100), notesText.substring(0, 100))
    .input('isActive', sql.NVarChar(5), 'no')
    .input(
      'Notes2',
      sql.NVarChar(sql.MAX),
      String(notes2 || '').substring(0, 4000),
    )
    .input('Payment', sql.Decimal(10, 2), grandTotal)
    .input('PayDue', sql.Decimal(10, 2), 0)
    .input('PayCash', sql.Decimal(10, 2), payCash)
    .input('PayVisa', sql.Decimal(10, 2), payVisa)
    .input('PaymentMethodID', sql.Int, headerPaymentMethodId)
    .input('BranchID', sql.Int, branchId)
    .input('BusinessDayID', sql.Int, businessDayId);

  await headReq.query(`
    INSERT INTO [dbo].[TblinvServHead] (
      invID, invType, invDate, invTime, ClientID, UserID,
      TotalQty, SubTotal, Dis, DisVal, Tax, TaxVal, GrandTotal,
      invNotes, TotalBonus, ShiftMoveID,
      ReservDate, ReservTime, Notes,
      PayCash, PayVisa, isActive, Notes2, Payment, PayDue, PaymentMethodID,
      BranchID, BusinessDayID
    ) VALUES (
      @invID, @invType, @invDate, @invTime, @ClientID, @UserID,
      @TotalQty, @SubTotal, @Dis, @DisVal, @Tax, @TaxVal, @GrandTotal,
      @invNotes, @TotalBonus, @ShiftMoveID,
      NULL, NULL, @Notes,
      @PayCash, @PayVisa, @isActive, @Notes2, @Payment, @PayDue, @PaymentMethodID,
      @BranchID, @BusinessDayID
    )
  `);
  console.log(
    `[pos-api]   ✅ TblinvServHead inserted: invID=${newInvID}, ClientID=${clientId || 'NULL'}, GrandTotal=${grandTotal}, PaymentMethodID=${headerPaymentMethodId} (${isSplitPayment ? 'CLEARING' : 'DIRECT'}), UserID=${userID}`,
  );

  let detailCount = 0;
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    const line = computed.lines[i]!;
    const qty = item.qty > 0 ? item.qty : 1;
    const retailEmp = item.empId == null || Number(item.empId) <= 0;
    const costRes = await new sql.Request(transaction)
      .input('ProID', sql.Int, item.proId)
      .input('branchId', sql.Int, branchId)
      .input('tenantId', sql.UniqueIdentifier, input.tenantId || null)
      .query(`
        SELECT ISNULL(p.PPrice, 0) AS unitCost, p.ProType, c.CatType
        FROM dbo.TblPro p LEFT JOIN dbo.TblCat c ON c.CatID=p.CatID AND c.TenantId=p.TenantId
        WHERE p.ProID=@ProID AND (@tenantId IS NULL OR p.TenantId=@tenantId)
          AND EXISTS (SELECT 1 FROM dbo.Location l WHERE l.LegacyBranchId=@branchId AND l.TenantId=p.TenantId)
      `);
    const unitCost = Number(costRes.recordset[0]?.unitCost ?? 0);
    const itemKind = costRes.recordset.length === 1
      ? resolveCatalogSnapshotKind(costRes.recordset[0]?.ProType, costRes.recordset[0]?.CatType) : null;

    await new sql.Request(transaction)
      .input('invID', sql.Int, newInvID)
      .input('invType', sql.NVarChar(20), invType)
      .input('EmpID', sql.Int, retailEmp ? null : item.empId)
      .input('ProID', sql.Int, item.proId)
      .input('Dis', sql.Decimal(8, 2), line.discountPercent)
      .input('DisVal', sql.Decimal(8, 2), line.discountValue)
      .input('SPrice', sql.Decimal(10, 2), item.sPrice)
      .input('SValue', sql.Decimal(10, 2), line.grossAmount)
      .input('SPriceAfterDis', sql.Decimal(10, 2), line.netAmount)
      .input('PPrice', sql.Decimal(10, 2), unitCost)
      .input('PValue', sql.Decimal(10, 2), unitCost * qty)
      .input('Qty', sql.Decimal(8, 2), qty)
      .input('ProType', sql.NVarChar(20), itemKind)
      .input('Notes', sql.NVarChar(50), (item.notes || '').substring(0, 50))
      .input('Bonus', sql.Decimal(8, 2), decemberQuote || retailEmp ? 0 : item.bonus)
      .input('ReservDate', sql.Date, null)
      .input('unitCost', sql.Decimal(10, 2), unitCost)
      .query(`
        INSERT INTO [dbo].[TblinvServDetail] (
          invID, invType, EmpID, ProID,
          Dis, DisVal, SPrice, SValue, SPriceAfterDis,
          PPrice, PValue, Qty, ProType, Notes, Bonus, ReservDate
        ) VALUES (
          @invID, @invType, @EmpID, @ProID,
          @Dis, @DisVal, @SPrice, @SValue, @SPriceAfterDis,
          @PPrice, @PValue, @Qty, CASE WHEN @ProType IS NOT NULL AND (COL_LENGTH(N'dbo.TblinvServDetail', N'ProType') = -1 OR LEN(@ProType) * 2 <= COL_LENGTH(N'dbo.TblinvServDetail', N'ProType')) THEN @ProType ELSE NULL END, @Notes, @Bonus, @ReservDate
        );

        IF COL_LENGTH(N'dbo.TblinvServDetail', N'UnitCostSnapshot') IS NOT NULL
        BEGIN
          UPDATE TOP (1) dbo.TblinvServDetail
          SET UnitCostSnapshot = @unitCost
          WHERE invID = @invID AND invType = @invType AND ProID = @ProID
            AND UnitCostSnapshot IS NULL;
        END
      `);
    detailCount++;
  }
  console.log(
    `[pos-api]   ✅ TblinvServDetail inserted: ${detailCount} row(s)`,
  );

  {
    const { applySaleStockDecrements, InventoryDomainError } = await import(
      '@/lib/inventory/inventoryMutation.service'
    );
    try {
      await applySaleStockDecrements(transaction, {
        branchId,
        invId: newInvID,
        invType,
        businessDayId,
        shiftMoveId: shiftMoveID,
        userId: userID,
        lines: items.map((item, idx) => ({
          proId: item.proId,
          qty: item.qty > 0 ? item.qty : 1,
          lineKey: `${idx}:${item.proId}`,
        })),
      });
    } catch (stockErr) {
      if (stockErr instanceof InventoryDomainError) {
        throw stockErr;
      }
      throw stockErr;
    }
  }

  {
    // CUT STORE: a pay-at-branch pickup closes on this invoice; the stock above already left the shelf.
    const { applyCommerceOrderOnNewSale } = await import('@/lib/commerce/posPickup.service');
    await applyCommerceOrderOnNewSale(transaction, {
      tenantId: String(input.tenantId ?? ''), branchId, invId: newInvID, invType, userId: userID ?? null,
      orderId: input.commerceOrderId ?? null,
      items: items.map((item) => ({ proId: item.proId, qty: item.qty > 0 ? item.qty : 1 })),
    });
  }

  const existingPayRows = await new sql.Request(transaction)
    .input('chkInvID', sql.Int, newInvID)
    .input('chkInvType', sql.NVarChar(20), invType)
    .query(`
      SELECT COUNT(*) AS cnt FROM [dbo].[TblinvServPayment]
      WHERE invID = @chkInvID AND invType = @chkInvType
    `);
  if (existingPayRows.recordset[0].cnt === 0) {
    for (const alloc of activeAllocations) {
      const payReq = new sql.Request(transaction);
      payReq
        .input('invID', sql.Int, newInvID)
        .input('invType', sql.NVarChar(20), invType)
        .input('PayDate', sql.Date, invDate)
        .input('PayTime', sql.NVarChar(50), payTimeStr)
        .input('PayValue', sql.Decimal(10, 2), Number(alloc.amount))
        .input('Notes', sql.NVarChar(4000), notesText.substring(0, 4000))
        .input('PaymentMethodID', sql.Int, alloc.paymentMethodId)
        .input('ShiftMoveID', sql.Int, shiftMoveID);

      await payReq.query(`
        INSERT INTO [dbo].[TblinvServPayment] (
          invID, invType, PayDate, PayTime, PayValue, Notes, PaymentMethodID, ShiftMoveID
        ) VALUES (
          @invID, @invType, @PayDate, @PayTime, @PayValue, @Notes, @PaymentMethodID, @ShiftMoveID
        )
      `);
      console.log(
        `[pos-api]   ✅ TblinvServPayment inserted: PayValue=${alloc.amount}, PaymentMethodID=${alloc.paymentMethodId}`,
      );
    }
  } else {
    console.log(`[pos-api]   ⚠️  TblinvServPayment rows already exist for invID=${newInvID} — skipping (idempotency)`);
  }

  console.log(
    `[pos-api]   ℹ️  TblCashMove initial entry created by trigger InsCashMoveSales (paymentMethodId=${headerPaymentMethodId})`,
  );

  if (isSplitPayment) {
    console.log(`[pos-api]   � Redistributing clearing account to real payment methods...`);

    const existingSplitTransfers = await new sql.Request(transaction)
      .input('chkInvID2', sql.Int, newInvID)
      .input('chkCatId', sql.Int, splitCfg.expenseCatId)
      .query(`
        SELECT COUNT(*) AS cnt FROM [dbo].[TblCashMove]
        WHERE ExpINID = @chkCatId
          AND Notes LIKE N'%فاتورة ' + CAST(@chkInvID2 AS NVARCHAR) + N'%'
      `);
    if (existingSplitTransfers.recordset[0].cnt === 0) {
      await redistributeFromClearing({
        transaction,
        branchId,
        businessDayId,
        clearingMethodId: splitCfg.clearingMethodId,
        allocations: activeAllocations.map((a) => ({
          paymentMethodId: a.paymentMethodId,
          amount: Number(a.amount),
        })),
        invDate,
        invTime,
        clientId: clientId || null,
        shiftMoveId: shiftMoveID,
        invoiceId: newInvID,
        expenseCatId: splitCfg.expenseCatId,
        incomeCatId: splitCfg.incomeCatId,
      });
      console.log(`[pos-api]   ✅ Split payment redistribution complete`);
    } else {
      console.log(`[pos-api]   ⚠️  Split transfers already exist for invID=${newInvID} — skipping (idempotency)`);
    }
  }

  let targetRecalcScopes: TargetRecalcScope[] = [];
  try {
    const { enqueueTargetRecalcFromInvoiceSnapshots } = await import(
      '@/lib/payroll/employee-target/employee-target-invoice-sync'
    );
    const workDateStr = String(invDate).slice(0, 10);
    targetRecalcScopes = await enqueueTargetRecalcFromInvoiceSnapshots({
      transaction,
      beforeSnapshot: null,
      afterSnapshot: {
        header: { invDate: workDateStr, BranchID: branchId },
        details: items.map((it) => ({ empId: it.empId })),
      },
      reason: 'invoice_create',
      sourceType: 'TblinvServHead',
      sourceRef: String(newInvID),
    });
  } catch (enqueueErr) {
    console.error(
      '[pos-api] target recalc enqueue failed — rolling back sale:',
      enqueueErr instanceof Error ? enqueueErr.message : enqueueErr,
    );
    throw enqueueErr;
  }

  {
    // CUT PASS: create cards sold on this invoice and use the chosen visits, or roll the sale back.
    const { applyCutPassOnNewSale } = await import('@/lib/cut-pass/saleTransaction');
    await applyCutPassOnNewSale(transaction, {
      tenantId: String(input.tenantId ?? ''),
      branchId,
      clientId: clientId || null,
      invId: newInvID,
      invType,
      items: items.map((it) => ({ proId: it.proId, qty: it.qty > 0 ? it.qty : 1 })),
      lineNets: computed.lines.map((l) => l.netAmount),
      headerDiscountValue: computed.headerDiscountValue,
      headerDiscountPercent: computed.headerDiscountPercent,
      unitIds: input.cutPassUnitIds ?? [],
    });
  }

  if (decemberZero) await assertNoZeroInvoiceCash(transaction, newInvID);
  if (decemberQuote) await persistDecemberRedemption(transaction, decemberQuote, newInvID);
  if (hasCutClubVoucher) await assertVoucherInvoiceHasNoCollection(transaction, newInvID);
  const voucherClaimed = await stageVoucherOnNewSale(transaction, {
    trustedTenantId: input.tenantId??'',
    trustedBranchId: branchId,
    trustedClientId: clientId,
    invoiceId: newInvID,
    voucherCode: input.cutClubVoucherCode,
  });
  // Voucher invoices do not generate an automatic referral in either program.
  if(!voucherClaimed){
    await confirmStagingDecemberReferral(transaction, { invoiceId: newInvID, clientId, branchId });
    await finalizePosReferral(transaction, referral, { invID: newInvID, invType, expectedGrandTotal: grandTotal });
  }
  if(input.replacementCorrectionEventId)await linkVerifiedInvoiceReplacement(transaction,{
    correctionEventId:input.replacementCorrectionEventId,tenantId:String(input.tenantId??''),branchId,
    newInvoiceId:newInvID,newInvoiceType:invType,businessDayId,shiftMoveId:shiftMoveID,actorUserId:userID,
  });
  return { invID: newInvID, invType, targetRecalcScopes };
}

export type LegacyRouteSaleCreateInput = LegacySaleCreateTransactionInput & {
  productTarget?: PendingProductTarget;
  branchName: string;
  idempotency?: SaleIdempotencyIntent | null;
};

/**
 * Legacy route sale create. Owns its SERIALIZABLE transaction.
 * Does not delegate to the extracted POS createSale command.
 */
export async function createSaleLegacyFromRoute(
  input: LegacyRouteSaleCreateInput,
): Promise<{ invID: number; invType: string; replayed?: true }> {
  return retrySqlDeadlock(markCommitStarted=>createSaleAttempt(input,markCommitStarted),{enabled:!!input.idempotency,retryAllocatorBusy:true});
}

async function createSaleAttempt(input: LegacyRouteSaleCreateInput,markCommitStarted:()=>void) {
  const db = await getPool();
  const transaction = new sql.Transaction(db);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  console.log('[pos-api]   Transaction started (SERIALIZABLE) [legacy route]');

  const { branchName, ...txInput } = input;

  try {
    const reservation = await reserveSaleRequest(transaction, input.idempotency ?? null);
    if (reservation?.kind === 'replay') {
      markCommitStarted();
    await transaction.commit();
      return reservation.result;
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
    const { invID, invType, targetRecalcScopes } = await executeInRouteSaleCreateTransaction(
      transaction,
      txInput,
    );
    await completeProductTargetCapture(transaction, input, { invID, invType });
    await completeSaleRequest(transaction, reservation, { invID, invType });
    markCommitStarted();
    await transaction.commit();
    console.log(`[pos-api]   ✅ COMMITTED — invID=${invID}, invType=${invType} [legacy route]`);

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
    console.error(`[pos-api]   ❌ ROLLING BACK [legacy route] — reason: ${rollbackReason}`);
    try {
      await transaction.rollback();
      if(err instanceof InvoiceAllocatorBusyError){
        err.confirmRollback();
        console.warn('[pos-api] allocator contention rolled back', {lockResult:err.lockResult});
      }
    } catch (rbErr) {
      console.error(
        `[pos-api]   Rollback also failed: ${rbErr instanceof Error ? rbErr.message : rbErr}`,
      );
    }
    throw err;
  }
}
