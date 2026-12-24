import { describe, expect, it } from 'vitest';
import { netEmployeeMonthDues, getExpenseSubmissionAttempt, canOfferOrdinaryEmployeeExpense, projectRecordedEmployeeWithdrawals as project } from '@/lib/hr/employee-withdrawal-display';
describe('recorded employee withdrawals display only', () => {
  it('includes normal mapped expense even when it is coded advance',()=>expect(project({advanceDebits:600,payoutDebits:0})).toEqual({advance:600,payout:0,total:600}));
  it('adds each reason once',()=>expect(project({advanceDebits:100,payoutDebits:50})).toEqual({advance:100,payout:50,total:150}));
  it('handles cents',()=>expect(project({advanceDebits:0.1,payoutDebits:0.2})).toEqual({advance:0.1,payout:0.2,total:0.3}));
  it('keeps verified zero',()=>expect(project({advanceDebits:0,payoutDebits:0})).toEqual({advance:0,payout:0,total:0}));
  it.each([NaN,-1,Infinity,1.001,Number.MAX_SAFE_INTEGER])('does not hide malformed amount %s as zero',(advanceDebits)=>expect(project({advanceDebits,payoutDebits:2})).toBeNull());
  it('does not round a large amount twice',()=>expect(project({advanceDebits:49673.17,payoutDebits:125})).toEqual({advance:49673.17,payout:125,total:49798.17}));
});

it('offers ordinary navigation only on its own page grant, linked ledger and current open-shift branch', () => {
  const eligible = { expensePageAllowed: true, ledgerLinked: true, hasOpenShift: true, selectedBranchId: 7, operatingBranchId: 7 };
  expect(canOfferOrdinaryEmployeeExpense(eligible)).toBe(true);
  for (const change of [{expensePageAllowed:false},{ledgerLinked:false},{hasOpenShift:false},{selectedBranchId:null},{selectedBranchId:8}]) {
    expect(canOfferOrdinaryEmployeeExpense({...eligible,...change})).toBe(false);
  }
});

it('reuses the original expense token after an uncertain same-scope retry but not on changed branch, shift or amount', () => {
  let created = 0;
  const make = () => 'attempt-' + (++created);
  const first = getExpenseSubmissionAttempt(null, [7, 8, { amount: 10 }], make);
  expect(getExpenseSubmissionAttempt(first, [7, 8, { amount: 10 }], make)).toBe(first);
  expect(getExpenseSubmissionAttempt(first, [9, 8, { amount: 10 }], make).key).not.toBe(first.key);
  expect(getExpenseSubmissionAttempt(first, [7, 9, { amount: 10 }], make).key).not.toBe(first.key);
  expect(getExpenseSubmissionAttempt(first, [7, 8, { amount: 11 }], make).key).not.toBe(first.key);
  expect(getExpenseSubmissionAttempt(null, [7, 8, { amount: 10 }], make).key).not.toBe(first.key);
});

it('shows only salary plus exact target less actual deduction, keeping missing proof distinct from zero', () => {
  expect(netEmployeeMonthDues(1500.01, 100.02, 20.03)).toBe(1580);
  expect(netEmployeeMonthDues(0, 0, 10.01)).toBe(-10.01);
  expect(netEmployeeMonthDues(1500, 100, undefined)).toBeNull();
  expect(netEmployeeMonthDues(1500, undefined, 0)).toBeNull();
});
