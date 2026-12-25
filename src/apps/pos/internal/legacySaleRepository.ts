import { assertProductMutationCoordinated } from '@/lib/services/productTargetCorrectionService';
import 'server-only';

/**
 * POS-owned legacy SQL for sale invoice read/update/delete.
 * DRVO-008: application routes must not scatter raw sale SQL.
 */

import { sql } from '@/lib/db';
import { resolveSplitPaymentConfig } from '@/lib/clearingMethod';
import { redistributeFromClearing } from '@/lib/splitPaymentService';
import {
  computeInvoiceItemsTotals,
} from '@/lib/sales/service-line-totals';
import { roundMoney } from '@/lib/reportMonthUtils';
import { getCairoInvTimeDotStr, getCairoPayTimeStr } from '@/lib/businessDate';
import type {
  SaleCashMoveRemover,
  SaleCashMoveReplacer,
  SaleTreasuryOwnershipProbe,
} from '../public/saleCashMoveMutation';

export interface InvoiceItemInput {
  proId: number;
  empId: number;
  serviceId?: number;
  sPrice: number;
  qty: number;
  dis?: number;
  disVal?: number;
  discount?: number;
  sValue?: number;
  total?: number;
  bonus?: number;
  notes?: string;
  sPriceAfterDis?: number;
}

export interface InvoicePaymentAllocationInput {
  paymentMethodId: number;
  amount: number;
}

export interface UpdateInvoiceInput {
  clientId?: number;
  subTotal?: number;
  dis?: number;
  disVal?: number;
  grandTotal?: number;
  totalBonus?: number;
  payCash?: number;
  payVisa?: number;
  paymentMethodId?: number;
  notes?: string;
  items: InvoiceItemInput[];
  paymentAllocations?: InvoicePaymentAllocationInput[];
  /** Internal route proof: existing exact payment/cash rows must stay untouched. */
  preserveCash?: boolean;
  lineKinds?: Record<number,'serv'|'pro'>;
}

export interface InvoiceHeaderSnapshot {
  invID: number;
  invType: string;
  invDate: Date | string;
  ClientID: number | null;
  SubTotal: number;
  Dis: number;
  DisVal: number;
  Tax: number;
  TaxVal: number;
  GrandTotal: number;
  TotalBonus: number;
  PayCash: number;
  PayVisa: number;
  PaymentMethodID: number;
  Notes: string;
  customerName?: string;
  customerPhone?: string;
}

export interface InvoiceDetailSnapshot {
  ProID: number;
  EmpID: number;
  SPrice: number;
  SValue: number;
  SPriceAfterDis: number | null;
  Dis: number | null;
  DisVal: number | null;
  Qty: number;
  Bonus: number;
  Notes: string | null;
  ProName?: string;
  EmpName?: string;
}

export interface InvoicePaymentSnapshot {
  PaymentMethodID: number;
  PaymentMethodName: string;
  PayValue: number;
}

export interface InvoiceCashMoveSnapshot {
  ID: number;
  PaymentMethodID: number;
  GrandTolal: number;
  inOut: string;
  Notes: string | null;
}

export interface InvoiceSnapshot {
  header: InvoiceHeaderSnapshot;
  details: InvoiceDetailSnapshot[];
  payments: InvoicePaymentSnapshot[];
  cashMoves: InvoiceCashMoveSnapshot[];
  loyaltyEntries: unknown[];
}

export interface UpdateInvoiceResult {
  invID: number;
  invType: string;
  updated: true;
  paymentMethodId: number;
  isSplitPayment: boolean;
}

export type SaleTreasuryMutationSeams = {
  replaceSaleCashMove?: SaleCashMoveReplacer | null;
  removeSaleCashMove?: SaleCashMoveRemover | null;
  saleIsTreasuryOwned?: SaleTreasuryOwnershipProbe | null;
};

export async function getInvoiceSnapshot(
  transaction: sql.Transaction,
  invID: number,
): Promise<InvoiceSnapshot | null> {
  const head = await new sql.Request(transaction)
    .input('invID', sql.Int, invID)
    .query(`
      SELECT
        h.invID, h.invType, h.invDate, h.ClientID, h.SubTotal, h.Dis, h.DisVal,
        h.Tax, h.TaxVal, h.GrandTotal, h.TotalBonus, h.PayCash, h.PayVisa,
        h.PaymentMethodID, h.Notes, h.BranchID,
        c.[Name] AS customerName, c.Mobile AS customerPhone
      FROM dbo.TblinvServHead h
      LEFT JOIN dbo.TblClient c ON h.ClientID = c.ClientID
      WHERE h.invID = @invID AND h.invType = N'مبيعات'
    `);

  if (head.recordset.length === 0) return null;

  const details = await new sql.Request(transaction)
    .input('invID', sql.Int, invID)
    .query(`
      SELECT d.ProID, d.EmpID, d.SPrice, d.SValue, d.SPriceAfterDis, d.Dis, d.DisVal, d.Qty, d.Bonus, d.ProType, d.Notes,
             p.ProName, e.EmpName
      FROM dbo.TblinvServDetail d
      LEFT JOIN dbo.TblPro p ON d.ProID = p.ProID
      LEFT JOIN dbo.TblEmp e ON d.EmpID = e.EmpID
      WHERE d.invID = @invID AND d.invType = N'مبيعات'
    `);
  const payments = await new sql.Request(transaction)
    .input('invID', sql.Int, invID)
    .query(`
      SELECT p.PaymentMethodID, pm.PaymentMethod AS PaymentMethodName, p.PayValue
      FROM dbo.TblinvServPayment p
      LEFT JOIN dbo.TblPaymentMethods pm ON p.PaymentMethodID = pm.PaymentID
      WHERE p.invID = @invID AND p.invType = N'مبيعات' AND ISNULL(p.PayValue, 0) > 0
    `);
  const cashMoves = await new sql.Request(transaction)
    .input('invID', sql.Int, invID)
    .query(`
      SELECT ID, PaymentMethodID, GrandTolal, inOut, Notes
      FROM dbo.TblCashMove WHERE invID = @invID AND invType=N'مبيعات'
        AND BranchID=(SELECT BranchID FROM dbo.TblinvServHead WHERE invID=@invID AND invType=N'مبيعات')
    `);
  const loyalty = await new sql.Request(transaction)
    .input('invID', sql.Int, invID)
    .query(`SELECT * FROM dbo.TblLoyaltyPointLedger WHERE SourceInvID = @invID AND (SourceInvType=N'مبيعات' OR SourceInvType IS NULL)`);

  return {
    header: head.recordset[0],
    details: details.recordset,
    payments: payments.recordset,
    cashMoves: cashMoves.recordset,
    loyaltyEntries: loyalty.recordset,
  };
}

/**
 * Delete an invoice. `activeBranchId` must come from the caller's gated
 * session context — never from the request payload — and must match the
 * invoice's own BranchID or the delete is rejected.
 */
export async function deleteInvoice(
  transaction: sql.Transaction,
  invID: number,
  activeBranchId: number,
  treasuryMutation?: SaleTreasuryMutationSeams | null,
  preserveCash = false,
): Promise<void> {
  const head = await new sql.Request(transaction)
    .input('invID', sql.Int, invID)
    .query(`
      SELECT BranchID, BusinessDayID, ClientID
      FROM dbo.TblinvServHead
      WHERE invID = @invID AND invType = N'مبيعات'
    `);
  const headRow = head.recordset[0] as
    | { BranchID: number; BusinessDayID: number | null; ClientID: number | null }
    | undefined;
  if (!headRow) {
    throw new Error('الفاتورة غير موجودة');
  }
  if (Number(headRow.BranchID) !== Number(activeBranchId)) {
    throw new Error('الفاتورة لا تنتمي للفرع النشط — لا يمكن حذفها');
  }

  await assertProductMutationCoordinated(transaction,activeBranchId,invID);

  const { reverseSaleStockMovements } = await import(
    '@/lib/inventory/inventoryMutation.service'
  );
  await reverseSaleStockMovements(transaction, {
    branchId: activeBranchId,
    invId: invID,
    invType: 'مبيعات',
  });

  if(!preserveCash){
  const treasuryRemove = treasuryMutation?.removeSaleCashMove ?? null;
  if (treasuryRemove) {
    const splitCfg = await resolveSplitPaymentConfig(transaction);
    const oldPayments = await new sql.Request(transaction)
      .input('invID', sql.Int, invID)
      .query(`
        SELECT PaymentMethodID, ISNULL(PayValue, 0) AS PayValue
        FROM dbo.TblinvServPayment
        WHERE invID = @invID AND invType = N'مبيعات' AND ISNULL(PayValue, 0) > 0
      `);
    const realAllocations = oldPayments.recordset.filter(
      (row: { PaymentMethodID: number }) => row.PaymentMethodID !== splitCfg.clearingMethodId,
    );
    if (realAllocations.length > 1) {
      const now = new Date();
      const { reverseSplitPaymentTransfers } = await import('@/lib/splitPaymentService');
      await reverseSplitPaymentTransfers({
        transaction,
        branchId: activeBranchId,
        businessDayId: headRow.BusinessDayID == null ? null : Number(headRow.BusinessDayID),
        invoiceId: invID,
        invoiceType: 'مبيعات',
        clearingMethodId: splitCfg.clearingMethodId,
        invDate: now,
        invTime: getCairoInvTimeDotStr(now),
        clientId: headRow.ClientID ?? null,
        shiftMoveId: null,
        expenseCatId: splitCfg.expenseCatId,
        incomeCatId: splitCfg.incomeCatId,
      });
    }

    const removed = await treasuryRemove(transaction, { saleInvId: invID, invType: 'مبيعات' });
    if (!removed.treasuryOwned) {
      // A zero-total replace already reversed the sale row and deleted the Kind=sale
      // registry, so this delete is not treasury-owned. Keep that reversal pair:
      // FK_TblCashMove_ReversalOf is NO ACTION, and dropping only the original would
      // leave its offset in the payment-method balance. Live rows (IsReversed = 0 and
      // not themselves a reversal child) are still removed.
      await new sql.Request(transaction)
        .input('id', sql.Int, invID)
        .input('branch', sql.Int, activeBranchId)
        .query(`
          DELETE FROM dbo.TblCashMove
          WHERE InvID = @id AND invType=N'مبيعات' AND BranchID=@branch
            AND ISNULL(IsReversed, 0) = 0
            AND ReversalOfCashMoveId IS NULL
        `);
    }
  } else {
    await new sql.Request(transaction)
      .input('id', sql.Int, invID)
        .input('branch', sql.Int, activeBranchId)
      .query(`DELETE FROM dbo.TblCashMove WHERE InvID = @id AND invType=N'مبيعات' AND BranchID=@branch`);
  }
  }
  await new sql.Request(transaction)
    .input('id', sql.Int, invID)
    .query(`DELETE FROM dbo.TblLoyaltyPointLedger WHERE SourceInvID = @id AND (SourceInvType=N'مبيعات' OR SourceInvType IS NULL) AND ISNULL(IdempotencyKey, N'') NOT LIKE N'REFERRAL-ALLOC-%' AND ISNULL(IdempotencyKey, N'') NOT LIKE N'REFERRAL-REV-ALLOC-%'`);
  await new sql.Request(transaction)
    .input('id', sql.Int, invID)
    .query(`DELETE FROM dbo.TblinvServDetail WHERE invID = @id AND invType = N'مبيعات'`);
  await new sql.Request(transaction)
    .input('id', sql.Int, invID)
    .query(`DELETE FROM dbo.TblinvServPayment WHERE invID = @id AND invType = N'مبيعات'`);
  await new sql.Request(transaction)
    .input('id', sql.Int, invID)
    .input('branch', sql.Int, activeBranchId)
    .query(`DELETE FROM dbo.TblinvServHead WHERE invID = @id AND invType=N'مبيعات' AND BranchID=@branch`);
}

export async function updateInvoice(
  transaction: sql.Transaction,
  invID: number,
  input: UpdateInvoiceInput,
  userID: number,
  treasuryMutation?: SaleTreasuryMutationSeams | null,
): Promise<UpdateInvoiceResult> {
  const existing = await new sql.Request(transaction)
    .input('invID', sql.Int, invID)
    .query(`
      SELECT invID, BranchID, BusinessDayID, Dis, DisVal, SubTotal, GrandTotal
      FROM dbo.TblinvServHead
      WHERE invID = @invID AND invType = N'مبيعات'
    `);

  if (existing.recordset.length === 0) {
    throw new Error('الفاتورة غير موجودة');
  }

  const existingHead = existing.recordset[0] as {
    BranchID: number;
    BusinessDayID: number | null;
    Dis: number | null;
    DisVal: number | null;
  };

  // Ownership is always read from the existing head — never accepted from the payload.
  const headBranchId: number = Number(existingHead.BranchID);
  await assertProductMutationCoordinated(transaction,headBranchId,invID);
  const headBusinessDayId: number | null =
    existingHead.BusinessDayID == null ? null : Number(existingHead.BusinessDayID);

  const computed = computeInvoiceItemsTotals(
    input.items.map((item) => ({
      sPrice: item.sPrice,
      qty: item.qty,
      discountPercent: item.dis ?? item.discount,
      discountValue: item.disVal,
      bonus: item.bonus,
    })),
    {
      discountPercent: input.dis,
      discountValue: input.disVal,
    },
  );

  const subTotal = computed.subTotal;
  const headerDis = computed.headerDiscountPercent;
  const headerDisVal = computed.headerDiscountValue;
  const grandTotal = computed.grandTotal;
  const totalBonus = computed.totalBonus;

  // Phase 1J: reverse prior SALE stock effects before replacing lines
  const { reverseSaleStockMovements, applySaleStockDecrements } = await import(
    '@/lib/inventory/inventoryMutation.service'
  );
  const { nextGeneration } = await reverseSaleStockMovements(transaction, {
    branchId: headBranchId,
    invId: invID,
    invType: 'مبيعات',
    userId: userID,
  });

  const treasuryReplace = treasuryMutation?.replaceSaleCashMove ?? null;
  const splitCfg = await resolveSplitPaymentConfig(transaction);

  if (treasuryReplace && !input.preserveCash) {
    const oldPayments = await new sql.Request(transaction)
      .input('invID', sql.Int, invID)
      .query(`
        SELECT PaymentMethodID, ISNULL(PayValue, 0) AS PayValue
        FROM dbo.TblinvServPayment
        WHERE invID = @invID AND invType = N'مبيعات' AND ISNULL(PayValue, 0) > 0
      `);
    const realAllocations = oldPayments.recordset.filter(
      (row: { PaymentMethodID: number }) => row.PaymentMethodID !== splitCfg.clearingMethodId,
    );
    if (realAllocations.length > 1) {
      const now = new Date();
      const { reverseSplitPaymentTransfers } = await import('@/lib/splitPaymentService');
      await reverseSplitPaymentTransfers({
        transaction,
        branchId: headBranchId,
        businessDayId: headBusinessDayId,
        invoiceId: invID,
        invoiceType: 'مبيعات',
        clearingMethodId: splitCfg.clearingMethodId,
        invDate: now,
        invTime: getCairoInvTimeDotStr(now),
        clientId: input.clientId ?? null,
        shiftMoveId: null,
        expenseCatId: splitCfg.expenseCatId,
        incomeCatId: splitCfg.incomeCatId,
      });
    }
  }

  // 1. Delete old children
  await new sql.Request(transaction)
    .input('invID', sql.Int, invID)
    .query(`DELETE FROM dbo.TblinvServDetail WHERE invID = @invID AND invType = N'مبيعات'`);
  if(!input.preserveCash) await new sql.Request(transaction)
    .input('invID', sql.Int, invID)
    .query(`DELETE FROM dbo.TblinvServPayment WHERE invID = @invID AND invType = N'مبيعات'`);
  await new sql.Request(transaction)
    .input('invID', sql.Int, invID)
    .query(`DELETE FROM dbo.TblLoyaltyPointLedger WHERE SourceInvID = @invID AND (SourceInvType=N'مبيعات' OR SourceInvType IS NULL) AND ISNULL(IdempotencyKey, N'') NOT LIKE N'REFERRAL-ALLOC-%' AND ISNULL(IdempotencyKey, N'') NOT LIKE N'REFERRAL-REV-ALLOC-%'`);
  let treasuryOwned = false;
  if (treasuryReplace) {
    const probe = treasuryMutation?.saleIsTreasuryOwned;
    if (!probe) {
      throw new Error('Treasury sale replace requires saleIsTreasuryOwned');
    }
    treasuryOwned = await probe(transaction, { saleInvId: invID, invType: 'مبيعات' });
  }
  if (!input.preserveCash && !treasuryOwned) {
    if (treasuryReplace) {
      // Drop only the live legacy sale row. A prior treasury reversal stays so its
      // counter-entry is not left without the movement it reversed.
      await new sql.Request(transaction)
        .input('invID', sql.Int, invID)
        .input('branch', sql.Int, headBranchId)
        .query(`
          DELETE FROM dbo.TblCashMove
          WHERE invID = @invID AND invType = N'مبيعات' AND BranchID=@branch AND ISNULL(IsReversed, 0) = 0
        `);
    } else {
      await new sql.Request(transaction)
        .input('invID', sql.Int, invID)
        .input('branch', sql.Int, headBranchId)
        .query(`DELETE FROM dbo.TblCashMove WHERE invID = @invID AND invType=N'مبيعات' AND BranchID=@branch`);
    }
  }

  // 2. Update header
  await new sql.Request(transaction)
    .input('invID', sql.Int, invID)
    .input('ClientID', sql.Int, input.clientId || null)
    .input('SubTotal', sql.Decimal(10, 2), subTotal)
    .input('Dis', sql.Decimal(5, 2), headerDis)
    .input('DisVal', sql.Decimal(10, 2), headerDisVal)
    .input('GrandTotal', sql.Decimal(10, 2), grandTotal)
    .input('TotalBonus', sql.Decimal(10, 2), totalBonus)
    .input('preserveCash', sql.Bit, !!input.preserveCash)
    .input('PayCash', sql.Decimal(10, 2), input.payCash || 0)
    .input('PayVisa', sql.Decimal(10, 2), input.payVisa || 0)
    .input('PaymentMethodID', sql.Int, input.paymentMethodId || 1)
    .input('Notes', sql.NVarChar(sql.MAX), input.notes || 'مبيعات')
    .input('UserID', sql.Int, userID)
    .query(`
      UPDATE dbo.TblinvServHead SET
        ClientID = @ClientID,
        SubTotal = @SubTotal,
        Dis = @Dis,
        DisVal = @DisVal,
        GrandTotal = @GrandTotal,
        TotalBonus = @TotalBonus,
        PayCash = CASE WHEN @preserveCash=1 THEN PayCash ELSE @PayCash END,
        PayVisa = CASE WHEN @preserveCash=1 THEN PayVisa ELSE @PayVisa END,
        PaymentMethodID = CASE WHEN @preserveCash=1 THEN PaymentMethodID ELSE @PaymentMethodID END,
        Notes = @Notes,
        UserID = CASE WHEN @preserveCash=1 THEN UserID ELSE @UserID END
      WHERE invID = @invID AND invType = N'مبيعات'
    `);

  // 3. Insert new details — same price/discount columns as create
  for (let i = 0; i < input.items.length; i++) {
    const item = input.items[i]!;
    const line = computed.lines[i]!;
    const empId = Number(item.empId) || 0;
    await new sql.Request(transaction)
      .input('invID', sql.Int, invID)
      .input('invType', sql.NVarChar(20), 'مبيعات')
      .input('ProID', sql.Int, item.proId)
      .input('EmpID', sql.Int, empId)
      .input('Dis', sql.Decimal(8, 2), line.discountPercent)
      .input('DisVal', sql.Decimal(8, 2), line.discountValue)
      .input('SPrice', sql.Decimal(10, 2), item.sPrice || 0)
      .input('SValue', sql.Decimal(10, 2), line.grossAmount)
      .input('SPriceAfterDis', sql.Decimal(10, 2), line.netAmount)
      .input('PPrice', sql.Decimal(10, 2), 0)
      .input('PValue', sql.Decimal(10, 2), 0)
      .input('Qty', sql.Decimal(8, 2), item.qty > 0 ? item.qty : 1)
      .input('ProType', sql.NVarChar(20), input.lineKinds?.[item.proId]??null)
      .input('Notes', sql.NVarChar(50), (item.notes || '').substring(0, 50))
      .input('Bonus', sql.Decimal(8, 2), item.bonus || 0)
      .query(`
        INSERT INTO dbo.TblinvServDetail (
          invID, invType, EmpID, ProID,
          Dis, DisVal, SPrice, SValue, SPriceAfterDis,
          PPrice, PValue, Qty, ProType, Notes, Bonus, ReservDate
        ) VALUES (
          @invID, @invType, @EmpID, @ProID,
          @Dis, @DisVal, @SPrice, @SValue, @SPriceAfterDis,
          @PPrice, @PValue, @Qty, CASE WHEN @ProType IS NOT NULL AND (COL_LENGTH(N'dbo.TblinvServDetail', N'ProType') = -1 OR LEN(@ProType) * 2 <= COL_LENGTH(N'dbo.TblinvServDetail', N'ProType')) THEN @ProType ELSE NULL END, @Notes, @Bonus, NULL
        )
      `);
  }

  await applySaleStockDecrements(transaction, {
    branchId: headBranchId,
    invId: invID,
    invType: 'مبيعات',
    businessDayId: headBusinessDayId,
    userId: userID,
    generation: nextGeneration,
    lines: input.items.map((item, idx) => ({
      proId: item.proId,
      qty: item.qty > 0 ? item.qty : 1,
      lineKey: `${idx}:${item.proId}`,
    })),
  });

  if(input.preserveCash) {
    return { invID, invType:'مبيعات', updated:true, paymentMethodId:Number(input.paymentMethodId??1), isSplitPayment:false };
  }
  const rawAllocations = input.paymentAllocations || [];
  const activeAllocations = rawAllocations.filter(
    (pa: InvoicePaymentAllocationInput) => {
      const amt = Number(pa.amount);
      return isFinite(amt) && amt > 0 && pa.paymentMethodId !== splitCfg.clearingMethodId;
    },
  );

  const isSplitPayment = activeAllocations.length > 1;
  const headerPaymentMethodId = isSplitPayment
    ? splitCfg.clearingMethodId
    : (activeAllocations[0]?.paymentMethodId || input.paymentMethodId || 1);

  await new sql.Request(transaction)
    .input('invID', sql.Int, invID)
    .input('PaymentMethodID', sql.Int, headerPaymentMethodId)
    .query(`UPDATE dbo.TblinvServHead SET PaymentMethodID = @PaymentMethodID WHERE invID = @invID AND invType = N'مبيعات'`);

  // 6. Insert payment allocations (Cairo wall-clock — not server-local TZ)
  const now = new Date();
  const payTimeStr = getCairoPayTimeStr(now);
  const editInvDate = now;
  const editInvTime = getCairoInvTimeDotStr(now);

  for (const alloc of activeAllocations) {
    await new sql.Request(transaction)
      .input('invID', sql.Int, invID)
      .input('invType', sql.NVarChar(20), 'مبيعات')
      .input('PayDate', sql.Date, editInvDate)
      .input('PayTime', sql.NVarChar(50), payTimeStr)
      .input('PayValue', sql.Decimal(10, 2), Number(alloc.amount))
      .input('Notes', sql.NVarChar(4000), (input.notes || 'مبيعات').substring(0, 4000))
      .input('PaymentMethodID', sql.Int, alloc.paymentMethodId)
      .input('ShiftMoveID', sql.Int, null)
      .query(`
        INSERT INTO dbo.TblinvServPayment (invID, invType, PayDate, PayTime, PayValue, Notes, PaymentMethodID, ShiftMoveID)
        VALUES (@invID, @invType, @PayDate, @PayTime, @PayValue, @Notes, @PaymentMethodID, @ShiftMoveID)
      `);
  }

  // 7. Re-insert cash movement — ownership always stamped from the invoice head
  if (treasuryReplace) {
    await treasuryReplace(transaction, {
        saleInvId: invID,
        invType: 'مبيعات',
        invDate: editInvDate,
        invTime: editInvTime,
        clientId: input.clientId ?? null,
        amount: grandTotal,
        shiftMoveId: null,
        paymentMethodId: headerPaymentMethodId,
        branchId: headBranchId,
        businessDayId: headBusinessDayId,
        notes: input.notes || 'مبيعات',
      });

    if (isSplitPayment && grandTotal > 0) {
      await redistributeFromClearing({
        transaction,
        branchId: headBranchId,
        businessDayId: headBusinessDayId,
        clearingMethodId: splitCfg.clearingMethodId,
        allocations: activeAllocations.map((a) => ({
          paymentMethodId: a.paymentMethodId,
          amount: Number(a.amount),
        })),
        invDate: editInvDate,
        invTime: editInvTime,
        clientId: input.clientId || null,
        shiftMoveId: null,
        invoiceId: invID,
        expenseCatId: splitCfg.expenseCatId,
        incomeCatId: splitCfg.incomeCatId,
      });
    }
  } else if (!isSplitPayment) {
    if (grandTotal > 0) {
      await new sql.Request(transaction)
        .input('invID', sql.Int, invID)
        .input('invType', sql.NVarChar(20), 'مبيعات')
        .input('GrandTotal', sql.Decimal(10, 2), grandTotal)
        .input('PaymentMethodID', sql.Int, headerPaymentMethodId)
        .input('Notes', sql.NVarChar(sql.MAX), input.notes || 'مبيعات')
        .input('ShiftMoveID', sql.Int, null)
        .input('BranchID', sql.Int, headBranchId)
        .input('BusinessDayID', sql.Int, headBusinessDayId)
        .query(`
          INSERT INTO dbo.TblCashMove (invID, invType, invDate, invTime, GrandTolal, PaymentMethodID, inOut, Notes, ShiftMoveID, BranchID, BusinessDayID)
          VALUES (@invID, @invType, CONVERT(date, GETDATE()), CONVERT(varchar(5), GETDATE(), 8),
                  @GrandTotal, @PaymentMethodID, N'in', @Notes, @ShiftMoveID, @BranchID, @BusinessDayID)
        `);
    }
  } else {
    if (grandTotal > 0) {
      await new sql.Request(transaction)
        .input('invID', sql.Int, invID)
        .input('invType', sql.NVarChar(20), 'مبيعات')
        .input('GrandTotal', sql.Decimal(10, 2), grandTotal)
        .input('PaymentMethodID', sql.Int, splitCfg.clearingMethodId)
        .input('Notes', sql.NVarChar(sql.MAX), input.notes || 'مبيعات')
        .input('ShiftMoveID', sql.Int, null)
        .input('BranchID', sql.Int, headBranchId)
        .input('BusinessDayID', sql.Int, headBusinessDayId)
        .query(`
          INSERT INTO dbo.TblCashMove (invID, invType, invDate, invTime, GrandTolal, PaymentMethodID, inOut, Notes, ShiftMoveID, BranchID, BusinessDayID)
          VALUES (@invID, @invType, CONVERT(date, GETDATE()), CONVERT(varchar(5), GETDATE(), 8),
                  @GrandTotal, @PaymentMethodID, N'in', @Notes, @ShiftMoveID, @BranchID, @BusinessDayID)
        `);
    }

    await redistributeFromClearing({
      transaction,
      branchId: headBranchId,
      businessDayId: headBusinessDayId,
      clearingMethodId: splitCfg.clearingMethodId,
      allocations: activeAllocations.map((a) => ({
        paymentMethodId: a.paymentMethodId,
        amount: Number(a.amount),
      })),
      invDate: editInvDate,
      invTime: editInvTime,
      clientId: input.clientId || null,
      shiftMoveId: null,
      invoiceId: invID,
      expenseCatId: splitCfg.expenseCatId,
      incomeCatId: splitCfg.incomeCatId,
    });
  }

  return {
    invID,
    invType: 'مبيعات',
    updated: true,
    paymentMethodId: headerPaymentMethodId,
    isSplitPayment,
  };
}
