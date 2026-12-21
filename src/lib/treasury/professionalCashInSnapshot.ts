import type { TreasuryIncomeGroup } from './incomeBreakdown';

type GroupedIncomeRow = TreasuryIncomeGroup & {
  CashMoveCount?: number | string;
  CashMoveIdMin?: number | string;
  CashMoveIdMax?: number | string;
  CashMoveIdSum?: number | string;
};

type Stats = { cents: number; count: number; min: number; max: number; idsSum: number };

/** Reassemble any split introduced by proof into its exact legacy bucket identity. */
function legacyBucketSnapshot(rows: GroupedIncomeRow[]): Map<string, Stats> | null {
  const groups = new Map<string, Stats>();
  for (const row of rows) {
    const cents = Math.round(Number(row.Inflow) * 100);
    const count = Number(row.CashMoveCount);
    const min = Number(row.CashMoveIdMin);
    const max = Number(row.CashMoveIdMax);
    const idsSum = Number(row.CashMoveIdSum);
    if (![cents, count, min, max, idsSum].every(Number.isSafeInteger)
      || count <= 0 || min <= 0 || max < min || idsSum <= 0) return null;
    const key = JSON.stringify([
      row.InvoiceType ?? null, row.InvoiceId ?? null, row.CategoryId ?? null, row.CategoryName ?? null,
      Number(row.PayrollIncome ?? 0), row.EmployeeTxnKind ?? null,
      Number(row.OperationalSettlement ?? 0), Number(row.InternalPaymentTransfer ?? 0),
      row.EmployeeId ?? null, row.UnnamedMoveId ?? null,
    ]);
    const prior = groups.get(key);
    const current = prior ? {
      cents: cents + prior.cents, count: count + prior.count,
      min: Math.min(min, prior.min), max: Math.max(max, prior.max), idsSum: idsSum + prior.idsSum,
    } : { cents, count, min, max, idsSum };
    if (![current.cents, current.count, current.idsSum].every(Number.isSafeInteger)) return null;
    groups.set(key, current);
  }
  return groups;
}

export function sameProfessionalCashInSnapshot(ordinary: GroupedIncomeRow[], enhanced: GroupedIncomeRow[]): boolean {
  const left = legacyBucketSnapshot(ordinary);
  const right = legacyBucketSnapshot(enhanced);
  if (!left || !right || left.size !== right.size) return false;
  for (const [key, baseline] of left) {
    const next = right.get(key);
    if (!next || baseline.cents !== next.cents || baseline.count !== next.count || baseline.min !== next.min
      || baseline.max !== next.max || baseline.idsSum !== next.idsSum) return false;
  }
  return true;
}
