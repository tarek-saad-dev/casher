import 'server-only';
import type { Transaction } from 'mssql';
import { sql } from '@/lib/db';
import type { ActorContext } from '@/platform/public';
import type { PostCommand } from '../public/moneyMovement';
import { postMoneyMovement } from './postMovement';
import { findRegistryRowsByTransferGroup, TreasuryIdempotencyConflictError } from './idempotencyStore';

export type TransferPairInput = {
  tenantId: string;
  locationId: number;
  businessDayId: number;
  businessDate?: string | null;
  shiftInstanceId: number | null;
  amount: number;
  sourceRef: string;
  transferGroupKey: string;
  fromPaymentMethodId: number;
  toPaymentMethodId: number;
  expenseCategoryId: number;
  incomeCategoryId: number;
  expenseNotes: string;
  incomeNotes: string;
  invTime?: string | null;
};

export type TransferPairResult = {
  expenseCashMoveId: number;
  incomeCashMoveId: number;
  idempotentReplay: boolean;
};

/** Verify retry input against the stored pair before requiring new funds or categories. */
export async function findMatchingTransferReplay(
  tx: Transaction,
  input: Omit<TransferPairInput, 'expenseCategoryId' | 'incomeCategoryId'>,
): Promise<TransferPairResult | null> {
  const rows = await findRegistryRowsByTransferGroup(tx, input.tenantId, input.transferGroupKey);
  if (rows.length === 0) return null;
  const out = rows.find(row => row.Kind === 'transfer_out');
  const incoming = rows.find(row => row.Kind === 'transfer_in');
  if (rows.length !== 2 || !out || !incoming || out.CashMoveId === incoming.CashMoveId
    || out.SourceRef !== input.sourceRef || incoming.SourceRef !== input.sourceRef
    || out.IdempotencyKey !== input.transferGroupKey + ':out' || incoming.IdempotencyKey !== input.transferGroupKey + ':in') {
    throw new TreasuryIdempotencyConflictError();
  }
  const cash = await new sql.Request(tx)
    .input('outId', sql.Int, out.CashMoveId)
    .input('inId', sql.Int, incoming.CashMoveId)
    .query<{
      ID: number; BranchID: number; BusinessDayID: number | null; ShiftMoveID: number | null;
      BusinessDate: string; PaymentMethodID: number; inOut: string; invType: string; GrandTolal: number; Notes: string;
    }>(`
      SELECT ID, BranchID, BusinessDayID, ShiftMoveID, CONVERT(char(10), invDate, 23) AS BusinessDate,
        PaymentMethodID, inOut, invType, GrandTolal, Notes
      FROM dbo.TblCashMove WITH (UPDLOCK, HOLDLOCK)
      WHERE ID IN (@outId, @inId)
    `);
  const check = (id: number, direction: 'out' | 'in', method: number, notes: string) => cash.recordset.some(row =>
    row.ID === id && row.BranchID === input.locationId && row.BusinessDate === input.businessDate
    && row.BusinessDayID === input.businessDayId && row.ShiftMoveID === input.shiftInstanceId
    && row.PaymentMethodID === method && row.inOut === direction
    && row.invType === (direction === 'out' ? 'مصروفات' : 'ايرادات')
    && Number(row.GrandTolal) === input.amount && row.Notes === notes,
  );
  if (!check(out.CashMoveId, 'out', input.fromPaymentMethodId, input.expenseNotes)
    || !check(incoming.CashMoveId, 'in', input.toPaymentMethodId, input.incomeNotes)) {
    throw new TreasuryIdempotencyConflictError();
  }
  return { expenseCashMoveId: out.CashMoveId, incomeCashMoveId: incoming.CashMoveId, idempotentReplay: true };
}

export async function postTransferPair(
  tx: Transaction,
  actor: ActorContext,
  input: TransferPairInput,
): Promise<TransferPairResult> {
  const existing = await findRegistryRowsByTransferGroup(
    tx,
    input.tenantId,
    input.transferGroupKey,
  );
  if (existing.length >= 2) {
    const outRow = existing.find((r) => r.Kind === 'transfer_out');
    const inRow = existing.find((r) => r.Kind === 'transfer_in');
    if (outRow && inRow) {
      return {
        expenseCashMoveId: outRow.CashMoveId,
        incomeCashMoveId: inRow.CashMoveId,
        idempotentReplay: true,
      };
    }
  }

  const base: Omit<PostCommand, 'direction' | 'reason' | 'idempotencyKey' | 'paymentMethodId' | 'categoryId' | 'notes' | 'invType'> = {
    tenantId: input.tenantId,
    locationId: input.locationId,
    businessDayId: input.businessDayId,
    businessDate: input.businessDate,
    shiftInstanceId: input.shiftInstanceId,
    amount: input.amount,
    sourceRef: input.sourceRef,
    transferGroupKey: input.transferGroupKey,
    invTime: input.invTime,
  };

  const expenseCashMoveId = await postMoneyMovement(tx, actor, {
    ...base,
    direction: 'out',
    reason: 'transfer_out',
    invType: 'expense',
    paymentMethodId: input.fromPaymentMethodId,
    categoryId: input.expenseCategoryId,
    notes: input.expenseNotes,
    idempotencyKey: `${input.transferGroupKey}:out`,
  });

  try {
    const incomeCashMoveId = await postMoneyMovement(tx, actor, {
      ...base,
      direction: 'in',
      reason: 'transfer_in',
      invType: 'income',
      paymentMethodId: input.toPaymentMethodId,
      categoryId: input.incomeCategoryId,
      notes: input.incomeNotes,
      idempotencyKey: `${input.transferGroupKey}:in`,
    });

    return { expenseCashMoveId, incomeCashMoveId, idempotentReplay: false };
  } catch (err) {
    throw err;
  }
}
