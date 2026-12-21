import { allocateEmployeeInvoiceRevenue, type DetailLineForAllocation, type InvoiceHeaderInput } from '@/lib/services/employeeInvoiceAllocation';
import { buildDailyTreasuryIncomeSources, isTreasurySale, type TreasuryIncomeGroup, type TreasurySaleLine } from '@/lib/treasury/incomeBreakdown';

export type ReconciliationInvoice = InvoiceHeaderInput & {
  invoiceDate: string | null;
  employeeCohort: boolean;
  productOnlyExcluded: boolean;
};
export type ReconciliationBasis = 'both' | 'invoice-period-only' | 'outside-invoice-period' | 'product-only-company-excluded' | 'different-invoice-type' | 'missing-invoice' | 'outside-employee-cohort';
export type ReconciliationItem = {
  branchId: number;
  invoiceType: string;
  invoiceId: number;
  invoiceDate: string | null;
  basis: ReconciliationBasis;
  invoiceNet: number | null;
  employeeNet: number | null;
  selectedCash: number;
  selectedServiceCash: number;
  selectedProductCash: number;
  selectedUnclassifiedCash: number;
  selectedOtherInvoiceCash: number;
};
type Input = {
  branchId: number;
  fromDate: string;
  toDate: string;
  headers: ReconciliationInvoice[];
  employeeLines: DetailLineForAllocation[];
  cashGroups: TreasuryIncomeGroup[];
  cashLines: TreasurySaleLine[];
  treasuryTotal: number;
};

const cents = (value: number) => Math.round(value * 100);
const key = (branchId: number, type: string, id: number) => JSON.stringify([branchId, type, id]);
const groupsBy = <T>(items: T[], getKey: (item: T) => string) => {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const id = getKey(item);
    const list = map.get(id);
    if (list) list.push(item);
    else map.set(id, [item]);
  }
  return map;
};
const amountOf = (sources: { key: string; amount: number }[], id: string) =>
  cents(sources.find(source => source.key === id)?.amount ?? 0);
const presentCash = (group: TreasuryIncomeGroup): group is TreasuryIncomeGroup & { InvoiceType: string; InvoiceId: number } =>
  isTreasurySale(group.InvoiceType) && Number.isSafeInteger(group.InvoiceId) && Number(group.InvoiceId) > 0;

/** Same invoice/date and receipt/date reports, not an estimate of outstanding balances. */
export function buildTreasuryInvoiceReconciliation(input: Input) {
  const { branchId, headers, cashGroups, cashLines } = input;
  const toKey = (type: string, id: number) => key(branchId, type, id);
  const headerMap = new Map(headers.map(head => [toKey(head.invType, head.invID), head]));
  if (headerMap.size !== headers.length) return null;
  const eligible = headers.filter(head => head.employeeCohort);
  const allocation = allocateEmployeeInvoiceRevenue(eligible, input.employeeLines);
  const assignedNet = new Map<string, number>();
  for (const line of allocation.allocatedLines) {
    const k = toKey(line.invType, line.invID);
    assignedNet.set(k, (assignedNet.get(k) ?? 0) + cents(line.actualInvoiceRevenue));
  }

  const receiptGroups = groupsBy(cashGroups.filter(presentCash), row => toKey(row.InvoiceType, row.InvoiceId));
  const linesMap = groupsBy(cashLines, line => toKey(line.InvoiceType, line.InvoiceId));
  const dailySources = buildDailyTreasuryIncomeSources(cashGroups, cashLines, input.treasuryTotal);
  if (!dailySources) return null;

  const pending = new Set([...eligible.map(head => toKey(head.invType, head.invID)), ...receiptGroups.keys()]);
  let reportInvoiceNet = 0, reportEmployeeNet = 0, reportCohortCash = 0, otherSaleCash = 0;
  let serviceCash = 0, productCash = 0, unclassifiedCash = 0;
  const rows: ReconciliationItem[] = [];

  for (const k of pending) {
    const groups = receiptGroups.get(k) ?? [];
    const head = headerMap.get(k);
    const type = head?.invType ?? groups[0].InvoiceType;
    const id = head?.invID ?? groups[0].InvoiceId;
    const inCohort = head?.employeeCohort === true;
    const selectedCash = cents(groups.reduce((sum, row) => sum + Number(row.Inflow ?? 0), 0));
    const sources = buildDailyTreasuryIncomeSources(groups, linesMap.get(k) ?? [], selectedCash / 100);
    if (!sources) return null;
    const invoiceNet = head ? cents(Math.max(0, Number(head.grandTotal ?? 0))) : null;
    const employeeNet = inCohort ? (assignedNet.get(k) ?? 0) : null;
    const selectedServiceCash = amountOf(sources, 'services');
    const selectedProductCash = amountOf(sources, 'products');
    const selectedUnclassifiedCash = ['assigned-untyped', 'untyped', 'sale-unresolved']
      .reduce((sum, source) => sum + amountOf(sources, source), 0);
    const selectedOtherInvoiceCash = selectedCash - selectedServiceCash - selectedProductCash - selectedUnclassifiedCash;

    let basis: ReconciliationBasis;
    if (inCohort) {
      basis = groups.length ? 'both' : 'invoice-period-only';
      reportInvoiceNet += invoiceNet ?? 0;
      reportEmployeeNet += employeeNet ?? 0;
      reportCohortCash += selectedCash;
    } else {
      otherSaleCash += selectedCash;
      basis = !head ? 'missing-invoice'
        : head.productOnlyExcluded ? 'product-only-company-excluded'
        : head.invType !== 'مبيعات' ? 'different-invoice-type'
        : head.invoiceDate && (head.invoiceDate < input.fromDate || head.invoiceDate > input.toDate)
          ? 'outside-invoice-period' : 'outside-employee-cohort';
    }
    serviceCash += selectedServiceCash;
    productCash += selectedProductCash;
    unclassifiedCash += selectedUnclassifiedCash;
    rows.push({
      branchId, invoiceType: type, invoiceId: id, invoiceDate: head?.invoiceDate ?? null, basis,
      invoiceNet: invoiceNet === null ? null : invoiceNet / 100,
      employeeNet: employeeNet === null ? null : employeeNet / 100,
      selectedCash: selectedCash / 100,
      selectedServiceCash: selectedServiceCash / 100,
      selectedProductCash: selectedProductCash / 100,
      selectedUnclassifiedCash: selectedUnclassifiedCash / 100,
      selectedOtherInvoiceCash: selectedOtherInvoiceCash / 100,
    });
  }
  const linked = reportCohortCash + otherSaleCash;
  const otherCash = cents(cashGroups.filter(row => !presentCash(row)).reduce((sum, row) => sum + Number(row.Inflow ?? 0), 0));
  const treasuryTotal = cents(input.treasuryTotal);
  if (
    reportInvoiceNet !== cents(allocation.reportTotals.treasuryComparableRevenue)
    || reportEmployeeNet !== cents(allocation.reportTotals.totalActualInvoiceRevenue)
    || serviceCash !== amountOf(dailySources, 'services')
    || productCash !== amountOf(dailySources, 'products')
    || linked + otherCash !== treasuryTotal
  ) return null;

  const assignedUntypedCash = amountOf(dailySources, 'assigned-untyped');
  const threeSourceCash = ['services', 'products', 'assigned-untyped']
    .reduce((sum, source) => sum + amountOf(dailySources, source), 0);

  return {
    branchId, fromDate: input.fromDate, toDate: input.toDate,
    totals: {
      employeeCohortInvoiceNet: reportInvoiceNet / 100,
      employeeAllocatedInvoiceNet: reportEmployeeNet / 100,
      invoiceCohortSelectedCash: reportCohortCash / 100,
      otherInvoiceSelectedCash: otherSaleCash / 100,
      nonInvoiceOrUnlinkedCash: otherCash / 100,
      totalTreasuryCash: treasuryTotal / 100,
      selectedTreasuryServiceCash: serviceCash / 100,
      selectedTreasuryProductCash: productCash / 100,
      selectedTreasuryAssignedUntypedCash: assignedUntypedCash / 100,
      threeTreasurySourcesCash: threeSourceCash / 100,
      threeTreasurySourcesCashVsEmployeeNetDifference: (threeSourceCash - reportEmployeeNet) / 100,
      linkedUnclassifiedSaleCash: unclassifiedCash / 100,
      employeeNetVsServiceCashDifference: (reportEmployeeNet - serviceCash) / 100,
      employeeInvoiceNetVsSameCohortCashDifference: (reportInvoiceNet - reportCohortCash) / 100,
    },
    rows: rows.sort((a, b) => Math.abs((b.employeeNet ?? 0) - b.selectedServiceCash)
      - Math.abs((a.employeeNet ?? 0) - a.selectedServiceCash)
      || (b.invoiceDate ?? '').localeCompare(a.invoiceDate ?? '')
      || a.invoiceType.localeCompare(b.invoiceType) || a.invoiceId - b.invoiceId),
  };
}


export type TreasuryInvoicePeriodSummary = {
  employeeInvoiceNet: number;
  priorInvoiceServiceCash: number;
  selectedPeriodServiceCash: number;
  laterInvoiceServiceCash: number;
  undatedInvoiceServiceCash: number;
  serviceCash: number;
  productCash: number;
  totalCash: number;
};

/** Cash timing groups use invoice date, regardless of company/employee eligibility. */
export function summarizeTreasuryInvoicePeriod(
  bridge: NonNullable<ReturnType<typeof buildTreasuryInvoiceReconciliation>>,
): TreasuryInvoicePeriodSummary {
  let prior = 0, selected = 0, later = 0, undated = 0;
  for (const row of bridge.rows) {
    const amount = cents(row.selectedServiceCash);
    const date = row.invoiceDate;
    const millis = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(date + 'T00:00:00Z') : NaN;
    if (!date || !Number.isFinite(millis) || new Date(millis).toISOString().slice(0, 10) !== date) undated += amount;
    else if (date < bridge.fromDate) prior += amount;
    else if (date > bridge.toDate) later += amount;
    else selected += amount;
  }
  return {
    employeeInvoiceNet: bridge.totals.employeeAllocatedInvoiceNet,
    priorInvoiceServiceCash: prior / 100,
    selectedPeriodServiceCash: selected / 100,
    laterInvoiceServiceCash: later / 100,
    undatedInvoiceServiceCash: undated / 100,
    serviceCash: bridge.totals.selectedTreasuryServiceCash,
    productCash: bridge.totals.selectedTreasuryProductCash,
    totalCash: bridge.totals.totalTreasuryCash,
  };
}
