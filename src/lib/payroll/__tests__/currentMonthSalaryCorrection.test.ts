import { describe, expect, it } from 'vitest';
import { planCurrentMonthSalaryCorrection, type MonthlyPlan } from '../currentMonthSalaryCorrection';
const old: MonthlyPlan[] = [
  { planId: 1, branchId: 1, payType: 'monthly', monthlySalary: 6000, effectiveFrom: '2026-01-01', effectiveTo: null },
  { planId: 2, branchId: 2, payType: 'monthly', monthlySalary: 0.01, effectiveFrom: '2026-11-01', effectiveTo: '2026-11-30' },
];
const branches = [{ branchId: 1, enabled: true, monthlySalary: 6000 }, { branchId: 2, enabled: true, monthlySalary: 1000 }];
describe('current-month-only salary correction', () => {
  it('replaces November with 7000, retains October and restores December', () => {
    const p = planCurrentMonthSalaryCorrection('2026-11-30','2026-11-01',old,branches);
    expect(p.total).toBe(7000);
    expect(p.shorten).toEqual([{ planId: 1, effectiveTo: '2026-10-31' }]);
    expect(p.deactivate).toEqual([2]);
    expect(p.restore).toEqual([{ branchId: 1, monthlySalary: 6000, effectiveFrom: '2026-12-01', effectiveTo: null }]);
    expect(p.replacement.map(x => [x.branchId,x.monthlySalary,x.effectiveTo])).toEqual([[1,6000,'2026-11-30'],[2,1000,'2026-11-30']]);
  });
  it('does not create an extra plan on an identical retry', () => {
    expect(planCurrentMonthSalaryCorrection('2026-11-30','2026-11-01',old,[{branchId:1,enabled:true,monthlySalary:6000},{branchId:2,enabled:true,monthlySalary:0.01}]).unchanged).toBe(true);
  });
  it('preserves a scheduled next-month agreement', () => {
    const scheduled = [...old.map(p => ({...p,effectiveTo:'2026-11-30'})), { ...old[0], planId:3, effectiveFrom:'2026-12-01', monthlySalary:8000 }];
    expect(planCurrentMonthSalaryCorrection('2026-11-30','2026-11-01',scheduled,branches).restore).toEqual([]);
  });
  it('rejects mid-month changes and historical dates', () => {
    expect(() => planCurrentMonthSalaryCorrection('2026-11-30','2026-10-01',old,branches)).toThrow();
    expect(() => planCurrentMonthSalaryCorrection('2026-11-30','2026-11-01',[{...old[0],effectiveFrom:'2026-11-10'}],branches)).toThrow();
    expect(() => planCurrentMonthSalaryCorrection('2026-11-30','2026-11-01',[{...old[0],payType:'hourly'}],branches)).toThrow();
  });
});
