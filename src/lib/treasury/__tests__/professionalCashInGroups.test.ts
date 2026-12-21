import { expect, it } from 'vitest';
import { groupTreasuryCashInSources } from '../professionalCashInGroups';

it('puts each checked cash receipt into one section, and no unknown classes into shop profit', () => {
  const groups = groupTreasuryCashInSources([
    { key: 'services', label: 'تحصيل خدمات الصنايعية', amount: 107598.62 },
    { key: 'products', label: 'تحصيل مبيعات المنتجات', amount: 3251.38 },
    { key: 'other-business-income', label: 'إيراد آخر للمحل', amount: 1.10 },
    { key: 'internal-payment-transfers', label: 'تحويل داخلي', amount: 1940 },
    { key: 'employee-funding', label: 'تمويل من موظف', amount: 33.20 },
    { key: 'store-non-revenue-cash-in', label: 'تحصيل غير ربحي', amount: 10 },
    { key: 'employee-tips', label: 'إكراميات مستحقة للموظفين', amount: 5.25 },
    { key: 'employee-cash-settlements', label: 'تسويات موظفين واردة', amount: 3.25 },
    { key: 'opaque-legacy', label: 'معادلة', amount: 20 },
    { key: 'employee-income', label: 'إيرادات الموظفين المسجلة قديمًا', amount: 12 },
  ], 112874.80);
  expect(groups?.map(({ key, items, total }) => ({ key, ids: items.map(x => x.key), total }))).toEqual([
    { key: 'shop', ids: ['services', 'products', 'other-business-income'], total: 110851.1 },
    { key: 'cash', ids: ['internal-payment-transfers', 'store-non-revenue-cash-in', 'employee-cash-settlements'], total: 1953.25 },
    { key: 'employee', ids: ['employee-funding', 'employee-tips'], total: 38.45 },
    { key: 'review', ids: ['opaque-legacy', 'employee-income'], total: 32 },
  ]);
});

it('keeps refund-like negative rows with the original group and rejects inconsistent or duplicated totals', () => {
  const a = { key: 'employee-funding', label: 'تمويل من موظف', amount: -5.2 };
  const b = { key: 'services', label: 'تحصيل خدمات', amount: 10.23 };
  expect(groupTreasuryCashInSources([a, b], 5.03)?.map(x => x.total)).toEqual([10.23, -5.2]);
  expect(groupTreasuryCashInSources([a, b], 5.04)).toBeNull();
  expect(groupTreasuryCashInSources([a, a, b], -.17)).toBeNull();
  expect(groupTreasuryCashInSources([{ ...b, amount: NaN }], 0)).toBeNull();
});

it('keeps a synthetic proof-ready cash input at the redacted month-to-date total', () => {
  // Classification keys here are deliberately supplied as synthetic proof flags.
  // This only verifies display arithmetic, not the source rows' economic intent or SQL proof.
  const sections = groupTreasuryCashInSources([
    { key: 'services', label: 'خدمات', amount: 112678.62 },
    { key: 'products', label: 'منتجات', amount: 3251.38 },
    { key: 'other-business-income', label: 'مسجل كإيراد في المدخل التجريبي', amount: 30 },
    { key: 'internal-payment-transfers', label: 'تحويل داخلي مؤكد', amount: 2040 },
    // The 100 receipt is already included in the employee-ledger credit total.
    { key: 'employee-funding', label: 'قيد دائن للموظف', amount: 1357 },
    { key: 'employee-tips', label: 'إكراميات', amount: 790 },
    { key: 'interbranch-unclassified', label: 'تحويل فرع قيد المراجعة', amount: 3645.38 },
    { key: 'split-unclassified', label: 'حركة مقسمة قيد المراجعة', amount: 920 },
    { key: 'offset-unclassified', label: 'معادلة', amount: 645 },
  ], 125357.38);
  expect(sections?.map(({ key, total }) => [key, total])).toEqual([
    ['shop', 115960], ['cash', 2040], ['employee', 2147], ['review', 5210.38],
  ]);
});
