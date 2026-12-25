import 'server-only';
import { createHash } from 'node:crypto';
import type { Transaction } from 'mssql';
import { sql } from '@/lib/db';
import { insertCashMoveRow } from './cashMoveInsert';
import { insertRegistryRow } from './idempotencyStore';

const diffRef = (invoiceId: number) => 'pos-correction-diff:' + invoiceId;

/**
 * Owner rule (2026-12-25): an edit that lowers or raises a paid invoice's total keeps the original
 * collection and posts the difference as its own cash move (negative income for a refund, income for an
 * extra collection) on an open shift of the invoice's branch and day. The invoice's payment rows are set
 * to the new total so invoice, payments and net cash stay equal.
 */
export async function postSaleCorrectionDifference(tx: Transaction, args: {
  tenantId: string; branchId: number; businessDayId: number; invoiceId: number;
  direction: 'refund' | 'collect'; amount: number; newTotal: number; paymentMethodId: number; shiftMoveId: number;
}): Promise<number> {
  if (!(args.amount > 0) || !(args.newTotal > 0)) throw new Error('فرق تعديل غير صالح');
  const req = () => new sql.Request(tx).input('invoice', sql.Int, args.invoiceId).input('branch', sql.Int, args.branchId)
    .input('tenant', sql.UniqueIdentifier, args.tenantId).input('ref', sql.NVarChar(256), diffRef(args.invoiceId))
    .input('newTotal', sql.Decimal(10, 2), args.newTotal).input('method', sql.Int, args.paymentMethodId);
  const pay = await req().query(`
    UPDATE dbo.TblinvServPayment SET PayValue=@newTotal
     WHERE invID=@invoice AND invType=N'مبيعات' AND PaymentMethodID=@method AND PayValue>0;
    UPDATE dbo.TblinvServHead
       SET PayCash=CASE WHEN ISNULL(PayCash,0)<>0 THEN @newTotal ELSE PayCash END,
           PayVisa=CASE WHEN ISNULL(PayCash,0)=0 AND ISNULL(PayVisa,0)<>0 THEN @newTotal ELSE PayVisa END
     WHERE invID=@invoice AND invType=N'مبيعات' AND BranchID=@branch;
    SELECT COUNT(*) AS n FROM dbo.TreasuryMovementRegistry WITH (UPDLOCK,HOLDLOCK) WHERE TenantId=@tenant AND SourceRef=@ref;
    SELECT CONVERT(char(10),invDate,23) AS NewDay FROM dbo.TblinvServHead WHERE invID=@invoice AND invType=N'مبيعات' AND BranchID=@branch;
  `);
  if (pay.rowsAffected[0] !== 1) throw new Error('تعذر تحديث سطر الدفع للفاتورة');
  const sets = pay.recordsets as unknown as any[][];
  const seq = Number(sets[0]?.[0]?.n ?? 0) + 1;
  const key = `${diffRef(args.invoiceId)}:${seq}`;
  const cashMoveId = await insertCashMoveRow(tx, {
    tenantId: args.tenantId, locationId: args.branchId, businessDayId: args.businessDayId, shiftInstanceId: args.shiftMoveId,
    businessDate: sets[1]?.[0]?.NewDay ? String(sets[1][0].NewDay).slice(0, 10) : undefined,
    amount: args.amount, direction: 'in', reason: 'sale_correction_difference', sourceRef: diffRef(args.invoiceId),
    paymentMethodId: args.paymentMethodId, idempotencyKey: key, invType: 'income',
    notes: args.direction === 'refund' ? `رد فرق تعديل فاتورة مبيعات #${args.invoiceId}` : `تحصيل فرق تعديل فاتورة مبيعات #${args.invoiceId}`,
    negateAmount: args.direction === 'refund',
  });
  await insertRegistryRow(tx, {
    tenantId: args.tenantId, idempotencyKey: key, kind: 'sale_adjust', cashMoveId, sourceRef: diffRef(args.invoiceId),
    fingerprint: createHash('sha256').update(JSON.stringify(args)).digest('hex'),
  });
  return cashMoveId;
}

/** Reverse an invoice's live edit-difference cash moves when the invoice itself is cancelled, on the shift
 * that records the cancel's refund, so the whole net collection goes back. */
export async function reverseSaleCorrectionDifferences(tx: Transaction, args: {
  tenantId: string; branchId: number; businessDayId: number; invoiceId: number; cashMoveIds: number[]; shiftMoveId: number;
}): Promise<number[]> {
  const out: number[] = [];
  for (const id of args.cashMoveIds) {
    const r = await new sql.Request(tx).input('id', sql.Int, id).input('branch', sql.Int, args.branchId)
      .input('day', sql.Int, args.businessDayId).input('tenant', sql.UniqueIdentifier, args.tenantId)
      .input('ref', sql.NVarChar(256), diffRef(args.invoiceId)).query(`
        SELECT c.ID,c.GrandTolal,c.PaymentMethodID,CONVERT(char(10),c.invDate,23) AS invDate FROM dbo.TblCashMove c WITH (UPDLOCK,HOLDLOCK)
         WHERE c.ID=@id AND c.BranchID=@branch AND c.BusinessDayID=@day AND ISNULL(c.IsReversed,0)=0
           AND EXISTS(SELECT 1 FROM dbo.TreasuryMovementRegistry r WHERE r.CashMoveId=c.ID AND r.TenantId=@tenant AND r.SourceRef=@ref)`);
    const row = r.recordset[0];
    if (!row) throw new Error('حركة فرق التعديل تغيرت أثناء الإلغاء');
    const stored = Number(row.GrandTolal);
    const key = `${diffRef(args.invoiceId)}:reverse:${id}`;
    const reversalId = await insertCashMoveRow(tx, {
      tenantId: args.tenantId, locationId: args.branchId, businessDayId: args.businessDayId, shiftInstanceId: args.shiftMoveId,
      businessDate: row.invDate ? String(row.invDate).slice(0, 10) : undefined, amount: Math.abs(stored), direction: 'in', reason: 'sale_correction_difference_reversal', sourceRef: diffRef(args.invoiceId),
      paymentMethodId: Number(row.PaymentMethodID), idempotencyKey: key, invType: 'income',
      notes: `عكس فرق تعديل فاتورة مبيعات #${args.invoiceId}`, reversalOfCashMoveId: id, negateAmount: stored > 0,
    });
    const u = await new sql.Request(tx).input('id', sql.Int, id).query(`UPDATE dbo.TblCashMove SET IsReversed=1 WHERE ID=@id AND ISNULL(IsReversed,0)=0`);
    if (u.rowsAffected[0] !== 1) throw new Error('حركة فرق التعديل تغيرت أثناء الإلغاء');
    await insertRegistryRow(tx, { tenantId: args.tenantId, idempotencyKey: key, kind: 'reverse', cashMoveId: reversalId,
      originalIdempotencyKey: null, sourceRef: diffRef(args.invoiceId) + ':reverse',
      fingerprint: createHash('sha256').update(JSON.stringify({ id, stored })).digest('hex') });
    out.push(reversalId);
  }
  return out;
}
