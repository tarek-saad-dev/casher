import { describe, it, expect } from 'vitest';
import {
  aggregateClassifiedCashMoves,
  buildCashMoveReportClassification,
  classifyCashMoveForReport,
  computeCleanNetProfit,
  createEmptyClassifiedTotals,
  getCashMoveClassificationBucket,
  isRealRevenue,
  isProfitExpense,
  isEmployeeLedgerRelated,
} from '@/lib/accounting/financialReportClassification';
import {
  EMPLOYEE_FUNDING_CATEGORY_NAME,
  PAYOUT_EXPENSE_CATEGORY_NAME,
} from '@/lib/accounting/financialReportClassificationAudit';

describe('financialReportClassification', () => {
  it('uses audit category constants for classification', () => {
    expect(EMPLOYEE_FUNDING_CATEGORY_NAME).toBe('تمويل من موظف');
    expect(PAYOUT_EXPENSE_CATEGORY_NAME).toBe('صرف مستحقات الموظفين');
  });

  it('classifies employee funding as nonRevenueCashIn bucket', () => {
    const audit = classifyCashMoveForReport({
      invType: 'ايرادات',
      inOut: 'in',
      amount: 500,
      categoryName: EMPLOYEE_FUNDING_CATEGORY_NAME,
      isPayrollDeduction: false,
      isEmployeePayrollIncome: false,
      txnKind: null,
      empIdFromMap: null,
      empId: null,
    });
    expect(getCashMoveClassificationBucket(audit, 'in')).toBe('nonRevenueCashIn');
    expect(isRealRevenue(audit)).toBe(false);
  });

  it('classifies advance repayment as nonRevenueCashIn', () => {
    const audit = classifyCashMoveForReport({
      invType: 'ايرادات',
      inOut: 'in',
      amount: 200,
      categoryName: 'رد سلفة موظف',
      isPayrollDeduction: false,
      isEmployeePayrollIncome: false,
      txnKind: null,
      empIdFromMap: 3,
      empId: 3,
    });
    expect(getCashMoveClassificationBucket(audit, 'in')).toBe('nonRevenueCashIn');
  });

  it('classifies employee mapped income mirror', () => {
    const audit = classifyCashMoveForReport({
      invType: 'ايرادات',
      inOut: 'in',
      amount: 300,
      categoryName: 'إيراد محمد',
      isPayrollDeduction: false,
      isEmployeePayrollIncome: true,
      txnKind: 'revenue',
      empIdFromMap: 7,
      empId: 7,
    });
    expect(getCashMoveClassificationBucket(audit, 'in')).toBe('legacyEmployeeIncomeMirror');
    expect(isRealRevenue(audit)).toBe(false);
  });

  it('classifies employee advance expense', () => {
    const audit = classifyCashMoveForReport({
      invType: 'مصروفات',
      inOut: 'out',
      amount: 150,
      categoryName: 'سلف(احمد)',
      isPayrollDeduction: false,
      isEmployeePayrollIncome: false,
      txnKind: 'advance',
      empIdFromMap: 3,
      empId: 3,
    });
    expect(getCashMoveClassificationBucket(audit, 'out')).toBe('employeeAdvances');
    expect(isProfitExpense(audit)).toBe(false);
  });

  it('classifies employee payout expense', () => {
    const audit = classifyCashMoveForReport({
      invType: 'مصروفات',
      inOut: 'out',
      amount: 400,
      categoryName: PAYOUT_EXPENSE_CATEGORY_NAME,
      isPayrollDeduction: false,
      isEmployeePayrollIncome: false,
      txnKind: null,
      empIdFromMap: null,
      empId: null,
    });
    expect(getCashMoveClassificationBucket(audit, 'out')).toBe('employeePayouts');
    expect(isProfitExpense(audit)).toBe(false);
  });

  it('classifies internal transfer out', () => {
    const audit = classifyCashMoveForReport({
      invType: 'مصروفات',
      inOut: 'out',
      amount: 100,
      categoryName: 'تحويلات',
      isPayrollDeduction: false,
      isEmployeePayrollIncome: false,
      txnKind: null,
      empIdFromMap: null,
      empId: null,
    });
    expect(getCashMoveClassificationBucket(audit, 'out')).toBe('internalTransfers');
  });

  it('puts unknown inflow into uncategorizedCashIn', () => {
    const audit = classifyCashMoveForReport({
      invType: 'unknown',
      inOut: 'in',
      amount: 50,
      categoryName: '',
      isPayrollDeduction: false,
      isEmployeePayrollIncome: false,
      txnKind: null,
      empIdFromMap: null,
      empId: null,
    });
    expect(getCashMoveClassificationBucket(audit, 'in')).toBe('uncategorizedCashIn');
  });

  it('aggregates classified totals and clean net profit', () => {
    const { classifiedTotals } = aggregateClassifiedCashMoves([
      {
        invType: 'مبيعات',
        inOut: 'in',
        amount: 1000,
        categoryName: null,
        isPayrollDeduction: false,
        isEmployeePayrollIncome: false,
        txnKind: null,
        empIdFromMap: null,
        empId: null,
      },
      {
        invType: 'ايرادات',
        inOut: 'in',
        amount: 200,
        categoryName: EMPLOYEE_FUNDING_CATEGORY_NAME,
        isPayrollDeduction: false,
        isEmployeePayrollIncome: false,
        txnKind: null,
        empIdFromMap: null,
        empId: null,
      },
      {
        invType: 'مصروفات',
        inOut: 'out',
        amount: 300,
        categoryName: 'إيجار',
        isPayrollDeduction: false,
        isEmployeePayrollIncome: false,
        txnKind: null,
        empIdFromMap: null,
        empId: null,
      },
      {
        invType: 'مصروفات',
        inOut: 'out',
        amount: 100,
        categoryName: PAYOUT_EXPENSE_CATEGORY_NAME,
        isPayrollDeduction: false,
        isEmployeePayrollIncome: false,
        txnKind: null,
        empIdFromMap: null,
        empId: null,
      },
    ]);

    classifiedTotals.payrollExpenseFromLedger = 250;
    classifiedTotals.cleanNetProfit = computeCleanNetProfit(classifiedTotals);

    expect(classifiedTotals.salesRevenue).toBe(1000);
    expect(classifiedTotals.nonRevenueCashIn).toBe(200);
    expect(classifiedTotals.operatingExpense).toBe(300);
    expect(classifiedTotals.employeePayouts).toBe(100);
    expect(classifiedTotals.cleanNetProfit).toBe(450);
    expect(classifiedTotals.cashInTotal).toBe(1200);
    expect(classifiedTotals.cashOutTotal).toBe(400);
  });

  it('employee payout is not payroll expense from ledger', () => {
    const totals = createEmptyClassifiedTotals();
    totals.employeePayouts = 500;
    totals.payrollExpenseFromLedger = 800;
    totals.salesRevenue = 2000;
    totals.operatingExpense = 400;
    totals.cleanNetProfit = computeCleanNetProfit(totals);
    expect(totals.cleanNetProfit).toBe(800);
  });

  it('marks employee ledger related rows', () => {
    const audit = classifyCashMoveForReport({
      invType: 'مصروفات',
      inOut: 'out',
      amount: 100,
      categoryName: 'سلف',
      isPayrollDeduction: false,
      isEmployeePayrollIncome: false,
      txnKind: 'advance',
      empIdFromMap: 2,
      empId: 2,
    });
    expect(isEmployeeLedgerRelated(audit)).toBe(true);
  });
});


it('keeps a proven employee tip in gross cash but out of shop profit; does not infer tips or offsets from names', () => {
  const base = { invType: 'ايرادات', inOut: 'in', amount: 50, categoryName: 'تبس',
    isPayrollDeduction: false, isEmployeePayrollIncome: false, txnKind: null, empIdFromMap: null, empId: 12 };
  expect(buildCashMoveReportClassification({ ...base, verifiedEmployeeTip: true })).toMatchObject({
    bucket: 'nonRevenueCashIn', isRealRevenue: false, isEmployeeLedgerRelated: true, isNonRevenueCashIn: true,
  });
  expect(buildCashMoveReportClassification(base).bucket).toBe('otherBusinessIncome');
  const exactStoreIncome = { ...base, categoryName: 'إيراد آخر للمحل', amount: 100, empId: null };
  const historicalOffset = { ...base, categoryName: 'معادلة', amount: 25, empId: null };
  const { classifiedTotals } = aggregateClassifiedCashMoves([
    { ...base, verifiedEmployeeTip: true }, exactStoreIncome, historicalOffset,
  ]);
  expect(classifiedTotals).toMatchObject({
    cashInTotal: 175, nonRevenueCashIn: 50, otherBusinessIncome: 125, cleanNetProfit: 125,
  });
});

it('keeps verified tips separate from verified payment transfers and retains both gross legs', () => {
  const generic = { invType: 'ايرادات', inOut: 'in', amount: 25, categoryName: 'تبس',
    isPayrollDeduction: false, isEmployeePayrollIncome: false, txnKind: null, empIdFromMap: null, empId: null };
  const { classifiedTotals } = aggregateClassifiedCashMoves([
    { ...generic, verifiedEmployeeTip: true },
    { ...generic, amount: 100, categoryName: 'تحويل بين طرق الدفع', internalPaymentTransfer: true },
    { ...generic, amount: 100, invType: 'مصروفات', inOut: 'out',
      categoryName: 'تحويل بين طرق الدفع', internalPaymentTransfer: true },
    { ...generic, amount: 200, categoryName: 'إيراد آخر للمحل' },
  ]);
  expect(classifiedTotals).toMatchObject({
    cashInTotal: 325, cashOutTotal: 100, internalTransfers: 100,
    nonRevenueCashIn: 25, otherBusinessIncome: 200, cleanNetProfit: 200,
  });
});

it('linked deduction offsets do not affect assessed profit but remain in gross cash', () => {
  const receipt = { invType: 'ايرادات', inOut: 'in', amount: 20, categoryName: 'معادلة',
    isPayrollDeduction: false, isEmployeePayrollIncome: false, txnKind: null, empIdFromMap: null, empId: null };
  const { classifiedTotals } = aggregateClassifiedCashMoves([
    { ...receipt, verifiedDeductionOffset: true },
    receipt,
    { ...receipt, amount: 100, categoryName: 'إيراد آخر للمحل' },
  ]);
  expect(classifiedTotals).toMatchObject({
    cashInTotal: 140, nonRevenueCashIn: 20, otherBusinessIncome: 120, cleanNetProfit: 120,
  });
});
