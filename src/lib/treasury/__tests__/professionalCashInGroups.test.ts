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
    { key: 'cash', ids: ['internal-payment-transfers', 'employee-funding', 'store-non-revenue-cash-in'], total: 1983.2 },
    { key: 'employee', ids: ['employee-tips', 'employee-cash-settlements'], total: 8.5 },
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
