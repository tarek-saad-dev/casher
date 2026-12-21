import { describe, expect, it } from 'vitest';
import { buildTreasuryInvoiceReconciliation, type ReconciliationInvoice } from '../treasuryInvoiceReconciliation';
import { treasuryInvoiceReconciliationCsv } from '../treasuryInvoiceReconciliationCsv';
import type { TreasuryIncomeGroup, TreasurySaleLine } from '@/lib/treasury/incomeBreakdown';

const normal = 'مبيعات';
const card = 'مبيعات بالكارت';
const type = (invID: number, grandTotal: number, employeeCohort = true, invType = normal, invoiceDate = '2026-12-10'): ReconciliationInvoice => ({
  invID, invType, grandTotal, subTotal: 100, disVal: 100 - grandTotal, employeeCohort, invoiceDate, productOnlyExcluded: false,
});
const receipt = (InvoiceId: number | null, Inflow: number, InvoiceType = normal): TreasuryIncomeGroup => ({
  InvoiceId, Inflow, InvoiceType, CategoryId: null, CategoryName: null, EmployeeId: null, EmployeeName: null,
  PayrollIncome: false, EmployeeTxnKind: null, UnnamedMoveId: null,
});
const cashLine = (InvoiceId: number, DetailId: number, ProductType: string, LineNet: number, InvoiceType = normal): TreasurySaleLine => ({
  InvoiceType, InvoiceId, DetailId, ProductId: DetailId, ProductName: null, ProductType,
  EmployeeId: 1, EmployeeName: null, LineNet,
});

const input: Parameters<typeof buildTreasuryInvoiceReconciliation>[0] = {
  branchId: 4, fromDate: '2026-12-01', toDate: '2026-12-21',
  headers: [
    type(15, 80), type(16, 60), type(15, 100, false, card),
    type(17, 90, false, normal, '2026-11-20'),
    { ...type(18, 80, false), productOnlyExcluded: true },
  ],
  employeeLines: [
    { detailId: 1, invID: 15, invType: normal, empId: 5, empName: '', proId: 1, lineTotal: 60 },
    { detailId: 2, invID: 16, invType: normal, empId: 5, empName: '', proId: 1, lineTotal: 100 },
  ],
  cashGroups: [
    receipt(15, 15.01), receipt(15, 15), receipt(15, 10, card), receipt(17, 20),
    receipt(18, 35), receipt(19, 2), receipt(null, 5, 'ايرادات'),
  ],
  cashLines: [
    cashLine(15, 1, 'serv', 60), cashLine(15, 2, 'pro', 40), cashLine(15, 3, 'serv', 100, card),
    cashLine(17, 4, 'serv', 100), cashLine(18, 5, 'pro', 100),
  ],
  treasuryTotal: 102.01,
};

describe('invoice-date versus selected treasury receipts', () => {
  it('reconciles each reported basis without equating invoices with collections', () => {
    const result = buildTreasuryInvoiceReconciliation(input)!;
    expect(result.totals).toEqual({
      employeeCohortInvoiceNet: 140, employeeAllocatedInvoiceNet: 108,
      invoiceCohortSelectedCash: 30.01, otherInvoiceSelectedCash: 67, nonInvoiceOrUnlinkedCash: 5,
      totalTreasuryCash: 102.01, selectedTreasuryServiceCash: 48.01, selectedTreasuryProductCash: 47,
      selectedTreasuryAssignedUntypedCash: 0, threeTreasurySourcesCash: 95.01,
      threeTreasurySourcesCashVsEmployeeNetDifference: -12.99, linkedUnclassifiedSaleCash: 2, employeeNetVsServiceCashDifference: 59.99,
      employeeInvoiceNetVsSameCohortCashDifference: 109.99,
    });
    expect(result.rows.find(row => row.invoiceId === 15 && row.invoiceType === normal)).toMatchObject({
      branchId: 4, basis: 'both', employeeNet: 48, selectedCash: 30.01, selectedServiceCash: 18.01, selectedProductCash: 12,
    });
    expect(result.rows.find(row => row.invoiceId === 15 && row.invoiceType === card)).toMatchObject({
      basis: 'different-invoice-type', selectedCash: 10, employeeNet: null,
    });
    expect(result.rows.find(row => row.invoiceId === 16)?.basis).toBe('invoice-period-only');
    expect(result.rows.find(row => row.invoiceId === 17)?.basis).toBe('outside-invoice-period');
    expect(result.rows.find(row => row.invoiceId === 18)?.basis).toBe('product-only-company-excluded');
    expect(result.rows.find(row => row.invoiceId === 19)?.basis).toBe('missing-invoice');
  });
  it('compares only the three daily card keys and excludes other unknown cash', () => {
    const result = buildTreasuryInvoiceReconciliation({
      ...input,
      cashGroups: [...input.cashGroups, receipt(20, 7.05), receipt(21, 4.52)],
      cashLines: [...input.cashLines,
        cashLine(20, 7, '', 100),
        { ...cashLine(21, 8, '', 100), EmployeeId: null },
      ],
      treasuryTotal: 113.58,
    })!;
    expect(result.totals).toMatchObject({
      employeeAllocatedInvoiceNet: 108,
      selectedTreasuryAssignedUntypedCash: 7.05,
      threeTreasurySourcesCash: 102.06,
      threeTreasurySourcesCashVsEmployeeNetDifference: -5.94,
      linkedUnclassifiedSaleCash: 13.57,
    });
  });
  it('refuses non-reconciling cash or duplicate head keys instead of fabricating amounts', () => {
    expect(buildTreasuryInvoiceReconciliation({ ...input, treasuryTotal: 102 })).toBeNull();
    expect(buildTreasuryInvoiceReconciliation({ ...input, headers: [...input.headers, input.headers[0]] })).toBeNull();
  });
});

describe('treasury reconciliation CSV', () => {
  it('exports private-data-free rows with escaped text and unchanged numeric amounts', () => {
    const row = buildTreasuryInvoiceReconciliation(input)!.rows.find(row => row.invoiceId === 15 && row.invoiceType === normal)!;
    const escaped = treasuryInvoiceReconciliationCsv(
      [{ ...row, invoiceType: '  =SUM(1,2)', invoiceDate: null, selectedOtherInvoiceCash: -0.01 }],
      { both: 'مطابق "للفترة"', 'different-invoice-type': '', 'invoice-period-only': '',
        'outside-invoice-period': '', 'product-only-company-excluded': '', 'missing-invoice': '',
        'outside-employee-cohort': '' },
    );
    expect(escaped.startsWith('\uFEFF')).toBe(true);
    expect(escaped.split('\r\n')[1]).toBe(`15,"'  =SUM(1,2)","","مطابق ""للفترة""",80.00,48.00,30.01,18.01,12.00,0.00,-0.01`);
  });
});
