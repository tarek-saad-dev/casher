import { describe, expect, it } from 'vitest';
import { allocateReceiptCents, buildTreasuryIncomeBreakdown, buildDailyTreasuryIncomeSources, type TreasuryIncomeGroup, type TreasurySaleLine } from '@/lib/treasury/incomeBreakdown';

const row = (patch: Partial<TreasuryIncomeGroup> = {}): TreasuryIncomeGroup => ({
  Inflow: 100, InvoiceType: 'ايرادات', InvoiceId: null, CategoryId: null,
  CategoryName: null, EmployeeId: null, EmployeeName: null, PayrollIncome: false,
  EmployeeTxnKind: null, UnnamedMoveId: null, ...patch,
});
const line = (patch: Partial<TreasurySaleLine> = {}): TreasurySaleLine => ({
  InvoiceType: 'مبيعات', InvoiceId: 123, DetailId: 1, ProductId: 10,
  ProductName: 'قص شعر', ProductType: 'serv', EmployeeId: 5,
  EmployeeName: 'أحمد', LineNet: 150, ...patch,
});
const sale = (amount: number) => row({ Inflow: amount, InvoiceType: 'مبيعات', InvoiceId: 123 });
const total = (sources: ReturnType<typeof buildTreasuryIncomeBreakdown>) => sources.reduce((sum, source) => sum + Math.round(source.amount * 100), 0);

describe('treasury receipt allocation', () => {
  it('preserves exact line net amounts when fully collected', () => {
    expect(allocateReceiptCents(20000, [15000, 5000])).toEqual([15000, 5000]);
  });
  it('allocates a discount or partial receipt to both service and product', () => {
    expect(allocateReceiptCents(15000, [15000, 5000])).toEqual([11250, 3750]);
  });
  it('keeps signed reversals', () => {
    expect(allocateReceiptCents(-5000, [15000, 5000])).toEqual([-3750, -1250]);
  });
  it('allocates tiny amounts with no negative shares or lost cents', () => {
    const values = allocateReceiptCents(3, [1, 1, 1, 1, 1, 1])!;
    expect(values).toEqual([1, 1, 1, 0, 0, 0]);
  });
  it.each([{ weights: [] }, { weights: [0, 0] }, { weights: [-10, 100] }, { weights: [NaN, 10] }])('does not invent missing or invalid allocations', ({ weights }) => {
    expect(allocateReceiptCents(100, weights)).toBeNull();
  });
});

describe('treasury detailed income sources', () => {
  it('separates mixed invoice line values and displays their actual names', () => {
    const sources = buildTreasuryIncomeBreakdown([sale(180)], [
      line(), line({ DetailId: 2, ProductId: 20, ProductName: 'شامبو', ProductType: 'pro', EmployeeId: null, EmployeeName: null, LineNet: 50 }),
    ]);
    expect(sources.map(s => [s.label, s.amount])).toEqual([['خدمات الصنايعية', 135], ['مبيعات المنتجات', 45]]);
    expect(sources[0].items[0].label).toBe('قص شعر — أحمد');
    expect(sources[1].items[0].label).toBe('شامبو');
    expect(total(sources)).toBe(18000);
  });
  it('keeps each actual category separate, including custom and new categories', () => {
    const sources = buildTreasuryIncomeBreakdown([
      row({ CategoryId: 1, CategoryName: 'إيراد موظف', EmployeeId: 5, EmployeeName: 'أحمد', PayrollIncome: true, Inflow: 40 }),
      row({ CategoryId: 2, CategoryName: 'ترحيل راتب', Inflow: 100 }),
      row({ CategoryId: 3, CategoryName: 'تسوية حساب موظف', Inflow: 20 }),
      row({ CategoryId: 4, CategoryName: 'تحويل بين طرق الدفع', Inflow: 10 }),
      row({ CategoryId: 5, CategoryName: 'عمولة تسويق', Inflow: 5 }),
      row({ CategoryId: 6, CategoryName: 'تصنيف جديد', Inflow: 4 }),
    ]);
    expect(sources.map(s => s.label)).toEqual(['ترحيل راتب', 'إيراد موظف', 'تسوية حساب موظف', 'تحويل بين طرق الدفع', 'عمولة تسويق', 'تصنيف جديد']);
    expect(sources.find(s => s.label === 'إيراد موظف')?.items[0].label).toBe('أحمد');
    expect(total(sources)).toBe(17900);
  });
  it('retains references when a category or invoice line is missing', () => {
    const sources = buildTreasuryIncomeBreakdown([sale(25), row({ InvoiceId: 87, UnnamedMoveId: 456, Inflow: 50 })]);
    expect(total(sources)).toBe(7500);
    expect(sources.flatMap(s => s.items).map(i => i.label)).toContain('حركة #456 — فاتورة #87');
    expect(sources.flatMap(s => s.items).map(i => i.label)).toContain('فاتورة #123 — مبيعات');
  });
  it('does not classify unknown product types as products or verified services', () => {
    const sources = buildTreasuryIncomeBreakdown([sale(100)], [line({ ProductType: null })]);
    expect(sources[0].label).toBe('بنود مرتبطة بصنايعي — نوع الصنف غير مسجل');
  });
  it('includes each incoming cash amount once even when an invoice has multiple payment rows', () => {
    const sources = buildTreasuryIncomeBreakdown([sale(80), sale(70), sale(-10), row({ Inflow: 0 }), row({ Inflow: null })], [line()]);
    expect(total(sources)).toBe(14000);
    expect(sources[0].items[0].amount).toBe(140);
  });
  it('reconciles each source against its detail lines', () => {
    const sources = buildTreasuryIncomeBreakdown([sale(90), sale(30), row({ CategoryId: 7, CategoryName: 'تبرعات', Inflow: 1.25 })], [
      line(), line({ DetailId: 2, ProductId: 22, ProductType: 'pro', LineNet: 50 }),
    ]);
    expect(total(sources)).toBe(12125);
    for (const source of sources) expect(source.items.reduce((sum, item) => sum + Math.round(item.amount * 100), 0)).toBe(Math.round(source.amount * 100));
  });
  it('returns no phantom categories for an empty period', () => {
    expect(buildTreasuryIncomeBreakdown([])).toEqual([]);
  });
});

describe('allocation and category edge cases', () => {
  it('aggregates split payment receipts before allocating pennies', () => {
    const sources = buildTreasuryIncomeBreakdown([sale(0.01), sale(0.01)], [
      line({ LineNet: 0.01 }),
      line({ DetailId: 2, ProductId: 20, ProductType: 'pro', LineNet: 0.01 }),
    ]);
    expect(sources.map(s => s.amount).sort()).toEqual([0.01, 0.01]);
    expect(total(sources)).toBe(2);
  });
  it('does not distribute a missing line amount to the other invoice lines', () => {
    const sources = buildTreasuryIncomeBreakdown([sale(50)], [
      line(), line({ DetailId: 2, LineNet: null }),
    ]);
    expect(sources[0].items[0].label).toBe('فاتورة #123 — مبيعات');
    expect(total(sources)).toBe(5000);
  });
  it('retains a single named category irrespective of the payroll flag', () => {
    const sources = buildTreasuryIncomeBreakdown([
      row({ CategoryId: 4, CategoryName: 'تسوية', Inflow: 10, PayrollIncome: true }),
      row({ CategoryId: 4, CategoryName: 'تسوية', Inflow: 20 }),
    ]);
    expect(sources).toHaveLength(1);
    expect(sources[0].amount).toBe(30);
  });
  it('retains the missing-category movement reference even with a named employee', () => {
    const sources = buildTreasuryIncomeBreakdown([row({ EmployeeId: 7, EmployeeName: 'محمد', UnnamedMoveId: 456 })]);
    expect(sources[0].items[0].label).toContain('حركة #456');
    expect(sources[0].items[0].label).toContain('محمد');
  });
});

describe('daily treasury source totals', () => {
  it('explains the existing total without moving mixed receipts or guessing historical carryover', () => {
    const source = buildDailyTreasuryIncomeSources([
      sale(90), sale(30),
      row({ PayrollIncome: true, Inflow: 30 }),
      row({ OperationalSettlement: true, PayrollIncome: true, Inflow: 25 }),
      row({ CategoryName: 'ترحيل راتب', Inflow: 20 }),
      row({ Inflow: 5 }),
    ], [line(), line({ DetailId: 2, ProductType: 'product', LineNet: 50 })], 200);
    expect(source).toEqual(expect.arrayContaining([
      {key:'services', label:'خدمات الصنايعية', amount:90},
      {key:'products', label:'مبيعات المنتجات', amount:30},
      {key:'employee-income', label:'إيرادات الموظفين', amount:30},
      {key:'treasury-settlements', label:'تسويات وتحويلات واردة للخزنة', amount:25},
    ]));
    expect(source?.find(item => item.label === 'ترحيل راتب')?.amount).toBe(20);
    expect(source?.reduce((sum, item) => sum + item.amount, 0)).toBe(200);
  });
  it('withholds a snapshot that does not reconcile rather than inventing an adjustment', () => {
    expect(buildDailyTreasuryIncomeSources([row({ Inflow: 10 })], [], 11)).toBeNull();
    expect(buildDailyTreasuryIncomeSources([], [], 0)).toEqual([]);
  });
});
