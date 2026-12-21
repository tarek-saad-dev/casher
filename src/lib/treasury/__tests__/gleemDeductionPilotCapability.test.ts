import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { gleemDeductionPilotCapability } from '../gleemDeductionPilotCapability';
import { aggregateClassifiedCashMoves } from '../../accounting/financialReportClassification';

const source = (path: string) => readFileSync(new URL('../../../../' + path, import.meta.url), 'utf8');
const scope = { tenantId: 'tenant-one', branchId: 7 };
const location = { ...scope, tenantCode: 'CASHER_BOOT', branchCode: 'GLEEM', activeTenant: true, activeLocation: true };
const explicit = { enabled: true, proofSchemaReady: true };
describe('Gleem forward deduction pilot precursor', () => {
  it('is default-off and requires unique signed tenant/location and available proof', () => {
    expect(gleemDeductionPilotCapability(scope, [location])).toBe(false);
    expect(gleemDeductionPilotCapability(scope, [location], { enabled: true })).toBe(false);
    expect(gleemDeductionPilotCapability(scope, [location], explicit)).toBe(true);
    expect(gleemDeductionPilotCapability(null, [location], explicit)).toBe(false);
    expect(gleemDeductionPilotCapability(scope, [location, location], explicit)).toBe(false);
    for (const change of [{ branchCode: 'CAMP_CAESAR' }, { tenantId: 'elsewhere' }, { tenantCode: 'OTHER' },
      { branchId: 9 }, { activeLocation: false }, { activeTenant: false }]) {
      expect(gleemDeductionPilotCapability(scope, [{ ...location, ...change }], explicit)).toBe(false);
    }
  });
  it('preserves the exact legacy other-income SQL contract, without adding an extra deduction subtraction', () => {
    const revenue = source('src/lib/services/storeIncomeService.ts');
    const start = revenue.indexOf('export async function sumStoreOtherBusinessIncomeForMonth');
    const end = revenue.indexOf('export async function listStoreOtherBusinessIncomeForMonth', start);
    const query = revenue.slice(start, end);
    expect(query).toContain('STORE_OTHER_BUSINESS_INCOME_CATEGORY');
    expect(query).toContain('AND cat.CatName = @catName');
    expect(query).not.toContain('معادلة');
    const storeType = source('src/lib/accounting/storeIncome.ts');
    expect(storeType).toContain("STORE_OTHER_BUSINESS_INCOME_CATEGORY = 'إيراد آخر للمحل'");
    const partners = source('src/lib/services/partnersReportService.ts');
    expect(partners).toContain('legacyTotalRevenue = roundMoney(partnersShopRevenue + storeOtherBusinessIncome)');
  });
  it('includes the linked offset exactly once in gross and zero times in classified profit', () => {
    const reference = { invType: 'ايرادات', inOut: 'in', categoryName: 'معادلة', amount: 20,
      isPayrollDeduction: false, isEmployeePayrollIncome: false, txnKind: null, empIdFromMap: null, empId: null };
    const own = { ...reference, amount: 100, categoryName: 'إيراد آخر للمحل' };
    const { classifiedTotals } = aggregateClassifiedCashMoves([own, { ...reference, verifiedDeductionOffset: true }]);
    expect(classifiedTotals).toMatchObject({ cashInTotal: 120, nonRevenueCashIn: 20,
      otherBusinessIncome: 100, cleanNetProfit: 100 });
  });
});
