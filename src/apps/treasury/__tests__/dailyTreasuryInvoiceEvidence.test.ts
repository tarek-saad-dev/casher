import { expect, it } from 'vitest';
import { buildUntypedTreasuryInvoiceBreakdown, type TreasuryIncomeGroup, type TreasurySaleLine } from '@/lib/treasury/incomeBreakdown';

const receipt = (Inflow: number, InvoiceId: number): TreasuryIncomeGroup => ({
  Inflow, InvoiceId, InvoiceType: 'مبيعات', CategoryId: null, CategoryName: null,
  EmployeeId: null, EmployeeName: null, PayrollIncome: false, EmployeeTxnKind: null, UnnamedMoveId: null,
});
const line = (InvoiceId: number, DetailId: number, ProductType: string | null, EmployeeId: number | null): TreasurySaleLine => ({
  InvoiceId, InvoiceType: 'مبيعات', DetailId, ProductId: DetailId, ProductName: null,
  ProductType, EmployeeId, EmployeeName: null, LineNet: 20,
  RecordedLineType: ProductType, CatalogType: 'pro', CategoryType: null,
});

it('reports selected untyped lines only, allocated once across split receipts and summing to exact cents', () => {
  const rows = [receipt(12, 8), receipt(18.01, 8), receipt(8, 9)];
  const lines = [line(8, 11, 'legacy', 2), line(8, 12, 'pro', 2), line(8, 13, 'serv', 2),
    line(9, 14, null, null), line(9, 15, null, 2)];
  expect(buildUntypedTreasuryInvoiceBreakdown(rows, lines, 38.01, 2)).toEqual({
    branchId: 2, amount: 14.01, lines: [
      { invoiceId: 8, invoiceType: 'مبيعات', lineId: 11, productId: 11, productName: null, amount: 10.01,
        recordedLineType: 'legacy', catalogType: 'pro', categoryType: null },
      { invoiceId: 9, invoiceType: 'مبيعات', lineId: 15, productId: 15, productName: null, amount: 4,
        recordedLineType: null, catalogType: 'pro', categoryType: null },
    ],
  });
  expect(buildUntypedTreasuryInvoiceBreakdown(rows, lines, 38.02, 2)).toBeNull();
});

it('does not disclose a misleading partial list if evidence exceeds its safety cap', () => {
  const lines = Array.from({ length: 1001 }, (_, idx) => line(8, idx + 1, null, 2));
  expect(buildUntypedTreasuryInvoiceBreakdown([receipt(20 * lines.length, 8)], lines, 20 * lines.length, 2)).toBeNull();
});
