import { normalizeForMatch } from '@/lib/accounting/cashMoveClassification';

export const TREASURY_INCOME_LABELS = {
  services: 'خدمات مرتبطة بالصنايعية',
  retail: 'مبيعات بدون صنايعي',
  mixedSales: 'فواتير مختلطة أو غير محددة',
  employeeIncome: 'إيرادات وتمويل الموظفين',
  settlements: 'ترحيلات وتسويات نقدية',
  transfers: 'تحويلات داخلية',
  other: 'وارد أخرى',
} as const;

export type TreasuryIncomeKind = keyof typeof TREASURY_INCOME_LABELS;
export type TreasuryIncomeBreakdown = Record<TreasuryIncomeKind, number>;

export interface TreasuryIncomeGroup {
  Inflow: number | null;
  InvoiceType: string | null;
  CategoryName: string | null;
  PayrollIncome: boolean | number | null;
  EmployeeTxnKind: string | null;
  LineCount: number | null;
  AssignedLines: number | null;
}

export function classifyTreasuryIncome(row: TreasuryIncomeGroup): TreasuryIncomeKind {
  if (row.InvoiceType === 'مبيعات' || row.InvoiceType === 'مبيعات بالكارت') {
    const count = Number(row.LineCount) || 0;
    const assigned = Number(row.AssignedLines) || 0;
    if (count <= 0 || assigned < 0 || assigned > count) return 'mixedSales';
    if (assigned === count) return 'services';
    if (assigned === 0) return 'retail';
    return 'mixedSales';
  }
  const category = normalizeForMatch(row.CategoryName).trim();
  const has = (...terms: string[]) => terms.some(term => category.includes(normalizeForMatch(term)));
  if (has('تسوية', 'تسويات', 'ترحيل', 'تصفية حساب', 'رد سلف', 'استرداد سلف', 'سداد سلف')) return 'settlements';
  if (has('تحويل', 'بين طرق الدفع')) return 'transfers';
  if (row.PayrollIncome || row.EmployeeTxnKind === 'revenue' || has('تمويل من موظف')) return 'employeeIncome';
  return 'other';
}

/** Aggregate the exact same grouped rows used for the existing inflow total. */
export function buildTreasuryIncomeBreakdown(rows: TreasuryIncomeGroup[]): TreasuryIncomeBreakdown {
  const result: TreasuryIncomeBreakdown = {
    services: 0, retail: 0, mixedSales: 0, employeeIncome: 0, settlements: 0, transfers: 0, other: 0,
  };
  for (const row of rows) {
    const amount = Number(row.Inflow) || 0;
    if (amount === 0) continue;
    result[classifyTreasuryIncome(row)] += Math.round(amount * 100);
  }
  for (const kind of Object.keys(result) as TreasuryIncomeKind[]) result[kind] /= 100;
  return result;
}
