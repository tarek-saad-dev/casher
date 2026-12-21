import { PROVEN_CASH_IN_SOURCE_LABELS, type ProvenCashInKind } from './professionalCashInGroups';

export interface TreasuryIncomeItem {
  key: string;
  label: string;
  amount: number;
}

export interface TreasuryIncomeSource extends TreasuryIncomeItem {
  items: TreasuryIncomeItem[];
}

export type TreasuryIncomeBreakdown = TreasuryIncomeSource[];

export interface TreasuryIncomeGroup {
  Inflow: number | null;
  InvoiceType: string | null;
  InvoiceId: number | null;
  CategoryId: number | null;
  CategoryName: string | null;
  EmployeeId: number | null;
  EmployeeName: string | null;
  PayrollIncome: boolean | number | null;
  EmployeeTxnKind: string | null;
  UnnamedMoveId: number | null;
  OperationalSettlement?: boolean | number;
  InternalPaymentTransfer?: boolean | number;
  ProfessionalCashInKind?: ProvenCashInKind | null;
}

export interface TreasurySaleLine {
  InvoiceType: string;
  InvoiceId: number;
  DetailId: number;
  ProductId: number | null;
  ProductName: string | null;
  ProductType: string | null;
  EmployeeId: number | null;
  EmployeeName: string | null;
  LineNet: number | null;
  RecordedLineType?: string | null;
  CatalogType?: string | null;
  CategoryType?: string | null;
}

export interface UntypedTreasuryInvoiceLine {
  invoiceId: number;
  invoiceType: string;
  lineId: number;
  productId: number | null;
  productName: string | null;
  amount: number;
  recordedLineType: string | null;
  catalogType: string | null;
  categoryType: string | null;
}

export interface UntypedTreasuryInvoiceBreakdown {
  branchId: number;
  amount: number;
  lines: UntypedTreasuryInvoiceLine[];
}

export function isTreasuryInvoiceEvidenceRole(access: { isSuperAdmin: boolean; roles: string[] }): boolean {
  return access.isSuperAdmin || access.roles.some(role =>
    role === 'super_admin' || role === 'admin' || role === 'manager' || role === 'accountant');
}

type SaleAllocationObserver = (source: string, line: TreasurySaleLine, cents: number) => void;


const moneyCents = (value: number | null) => Math.round((Number(value) || 0) * 100);
const cleanName = (value: string | null) => value?.trim() || '';
export const isTreasurySale = (type: string | null) => type === 'مبيعات' || type === 'مبيعات بالكارت';
const invoiceKey = (type: string | null, id: number | null) => JSON.stringify([type, id]);

/** Largest-remainder allocation: every cent of the actual incoming receipt is attributed once.
 * The line net weights include line discounts. Header discounts and partial receipts
 * are distributed proportionally, not counted as extra revenue.
 */
export function allocateReceiptCents(amount: number, weights: number[]): number[] | null {
  if (!weights.length || weights.some(w => !Number.isSafeInteger(w) || w < 0)) return null;
  const sum = weights.reduce((a, b) => a + b, 0);
  if (!sum || !Number.isSafeInteger(amount)) return null;
  if (Math.abs(amount) === sum) return weights.map(w => w * Math.sign(amount));
  const absolute = Math.abs(amount);
  const shares = weights.map((weight, index) => {
    const exact = absolute * (weight / sum);
    const floor = Math.floor(exact);
    return { index, cents: floor, fraction: exact - floor };
  });
  const remainder = absolute - shares.reduce((a, b) => a + b.cents, 0);
  const sorted = [...shares].sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (let i = 0; i < remainder; i++) sorted[i % sorted.length].cents++;
  return shares.map(s => s.cents * Math.sign(amount));
}

export function buildTreasuryIncomeBreakdown(rows: TreasuryIncomeGroup[], lines: TreasurySaleLine[] = [], operationalSummary = false, observeAllocation?: SaleAllocationObserver, professionalDisplay = false): TreasuryIncomeBreakdown {
  const sources = new Map<string, { label: string; cents: number; items: Map<string, { label: string; cents: number }> }>();
  const lineMap = new Map<string, TreasurySaleLine[]>();
  for (const line of lines) {
    const key = invoiceKey(line.InvoiceType, line.InvoiceId);
    const current = lineMap.get(key);
    if (current) current.push(line); else lineMap.set(key, [line]);
  }
  function add(sourceKey: string, sourceLabel: string, itemKey: string, itemLabel: string, cents: number) {
    if (!cents) return;
    let source = sources.get(sourceKey);
    if (!source) {
      source = { label: sourceLabel, cents: 0, items: new Map() };
      sources.set(sourceKey, source);
    }
    source.cents += cents;
    const item = source.items.get(itemKey) ?? { label: itemLabel, cents: 0 };
    item.cents += cents;
    source.items.set(itemKey, item);
  }
  // Allocate each invoice's combined receipts once, avoiding cent drift across payment methods.
  const receipts = new Map<string, TreasuryIncomeGroup>();
  const groupedRows: TreasuryIncomeGroup[] = [];
  for (const row of rows) {
    if (!isTreasurySale(row.InvoiceType) || row.InvoiceId == null) {
      groupedRows.push(row);
      continue;
    }
    const key = invoiceKey(row.InvoiceType, row.InvoiceId);
    const existing = receipts.get(key);
    if (existing) existing.Inflow = (Number(existing.Inflow) || 0) + (Number(row.Inflow) || 0);
    else {
      const receipt = { ...row };
      receipts.set(key, receipt);
      groupedRows.push(receipt);
    }
  }
  for (const row of groupedRows) {
    const cents = moneyCents(row.Inflow);
    if (!cents) continue;
    if (isTreasurySale(row.InvoiceType)) {
      const invoiceLines = row.InvoiceId != null ? lineMap.get(invoiceKey(row.InvoiceType, row.InvoiceId)) ?? [] : [];
      const allocations = invoiceLines.every(line => line.LineNet != null && Number.isFinite(Number(line.LineNet)))
        ? allocateReceiptCents(cents, invoiceLines.map(line => moneyCents(line.LineNet))) : null;
      if (!allocations) {
        const reference = row.InvoiceId != null ? 'فاتورة #' + row.InvoiceId : 'حركة #' + (row.UnnamedMoveId ?? 'غير مسجل');
        add('sale-unresolved', 'فواتير تحتاج مطابقة البنود', JSON.stringify([row.InvoiceType, reference]), reference + ' — ' + (row.InvoiceType || 'مبيعات'), cents);
        continue;
      }
      invoiceLines.forEach((line, index) => {
        const product = cleanName(line.ProductName) || (line.ProductId != null ? 'صنف #' + line.ProductId : 'بند #' + line.DetailId);
        const assigned = line.EmployeeId != null && line.EmployeeId > 0;
        const employee = assigned ? cleanName(line.EmployeeName) || 'موظف #' + line.EmployeeId : 'بدون موظف مسجل';
        const rawType = cleanName(line.ProductType).toLowerCase();
        const type = rawType === 'product' ? 'pro' : rawType;
        const sourceKey = type === 'pro' ? 'products' : type === 'serv' ? (assigned ? 'services' : 'unassigned-services') : assigned ? 'assigned-untyped' : 'untyped';
        const sourceLabel = type === 'pro' ? 'مبيعات المنتجات' : type === 'serv' ? (assigned ? 'خدمات الصنايعية' : 'خدمات بدون صنايعي مسجل') : assigned ? 'بنود مرتبطة بصنايعي — نوع الصنف غير مسجل' : 'بنود مبيعات — نوع الصنف غير مسجل';
        observeAllocation?.(sourceKey, line, allocations[index]);
        add(sourceKey, sourceLabel, JSON.stringify([line.ProductId ?? 'line:' + line.DetailId, line.EmployeeId]), type === 'pro' && !assigned ? product : product + ' — ' + employee, allocations[index]);
      });
      continue;
    }
    // Every real expense/income category retains its own name and ID.
    // Missing categories retain the recorded transaction type and individual reference,
    // never an invented "other" bucket or guessed financial classification.
    const category = cleanName(row.CategoryName);
    const employee = row.EmployeeId != null && row.EmployeeId > 0
      ? cleanName(row.EmployeeName) || 'موظف #' + row.EmployeeId : '';
    const type = cleanName(row.InvoiceType) || 'نوع حركة غير مسجل';
    const payroll = row.PayrollIncome || row.EmployeeTxnKind === 'revenue';
    if (operationalSummary && row.InternalPaymentTransfer) {
      const label = 'تحويلات داخلية بين طرق الدفع (ليست إيرادًا)';
      add('internal-payment-transfers', label, 'transfer', label, cents);
      continue;
    }
    if (operationalSummary && professionalDisplay && row.ProfessionalCashInKind &&
      Object.prototype.hasOwnProperty.call(PROVEN_CASH_IN_SOURCE_LABELS, row.ProfessionalCashInKind)) {
      const source = row.ProfessionalCashInKind;
      const label = PROVEN_CASH_IN_SOURCE_LABELS[source];
      add(source, label, source, label, cents);
      continue;
    }
    if (operationalSummary && row.OperationalSettlement) {
      const label = professionalDisplay ? 'تسويات وتحويلات لم تُصنَّف بعد' : 'تسويات وتحويلات واردة للخزنة';
      add('treasury-settlements', label, 'settlement', category || label, cents);
      continue;
    }
    if (operationalSummary && payroll) {
      const label = professionalDisplay ? 'حركات موظفين غير مفصّلة' : 'إيرادات الموظفين';
      add('employee-income', label, 'employee', category || label, cents);
      continue;
    }
    const label = category || (payroll ? 'إيراد موظف بدون فئة مسجلة' : row.CategoryId != null ? 'فئة #' + row.CategoryId : type + ' — بدون فئة مسجلة');
    const key = JSON.stringify(['category', row.CategoryId, label]);
    const reference = row.UnnamedMoveId != null ? 'حركة #' + row.UnnamedMoveId + (row.InvoiceId != null ? ' — فاتورة #' + row.InvoiceId : '') : '';
    const itemLabel = [employee, reference].filter(Boolean).join(' — ') || label;
    add(key, label, JSON.stringify([row.EmployeeId, row.UnnamedMoveId]), itemLabel, cents);
  }
  return [...sources.entries()].map(([key, source]) => ({
    key, label: source.label, amount: source.cents / 100,
    items: [...source.items.entries()].map(([itemKey, item]) => ({ key: itemKey, label: item.label, amount: item.cents / 100 }))
      .sort((a, b) => b.amount - a.amount || a.label.localeCompare(b.label, 'ar')),
  })).sort((a, b) => b.amount - a.amount || a.label.localeCompare(b.label, 'ar'));
}

/** The operational card total stays authoritative. Never fill a mismatch with invented revenue. */
export function buildDailyTreasuryIncomeSources(
  rows: TreasuryIncomeGroup[],
  lines: TreasurySaleLine[],
  totalInflow: number,
  observeAllocation?: SaleAllocationObserver,
  professionalDisplay = false,
): TreasuryIncomeItem[] | null {
  const sources = buildTreasuryIncomeBreakdown(rows, lines, true, observeAllocation, professionalDisplay).map(({ key, label, amount }) => ({ key, label, amount }));
  return sources.reduce((sum, source) => sum + moneyCents(source.amount), 0) === moneyCents(totalInflow)
    ? sources : null;
}


/** Exposes only the linked sale lines behind the assigned-untyped display bucket. */
export function buildUntypedTreasuryInvoiceBreakdown(
  rows: TreasuryIncomeGroup[],
  lines: TreasurySaleLine[],
  totalInflow: number,
  branchId: number,
): UntypedTreasuryInvoiceBreakdown | null {
  const evidence: UntypedTreasuryInvoiceLine[] = [];
  let size = 0;
  let cents = 0;
  const sources = buildDailyTreasuryIncomeSources(rows, lines, totalInflow, (source, line, amount) => {
    if (source !== 'assigned-untyped' || amount === 0) return;
    size++;
    cents += amount;
    if (size > 1000) return; // Never return a misleading partial list.
    evidence.push({
      invoiceId: line.InvoiceId,
      invoiceType: line.InvoiceType,
      lineId: line.DetailId,
      productId: line.ProductId,
      productName: cleanName(line.ProductName) || null,
      amount: amount / 100,
      recordedLineType: cleanName(line.RecordedLineType ?? null) || null,
      catalogType: cleanName(line.CatalogType ?? null) || null,
      categoryType: cleanName(line.CategoryType ?? null) || null,
    });
  });
  const amount = sources?.find(source => source.key === 'assigned-untyped')?.amount ?? 0;
  if (!sources || size > 1000 || cents !== moneyCents(amount)) return null;
  return { branchId, amount, lines: evidence };
}
