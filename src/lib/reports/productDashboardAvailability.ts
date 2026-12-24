export type ProductQuantityRanking = Readonly<{ productId: number; productName: string | null; units: number }>;
export type ProductDashboardAvailability = Readonly<{
  quantities: { status: 'verified'; units: number; ranking: readonly ProductQuantityRanking[] } |
    { status: 'unavailable' };
  target: VerifiedProductTargets | { status: 'unavailable'; reason: 'immutable-evidence-not-connected' };
}>;

export function buildProductDashboardAvailability(
  invoiceCount: number,
  detail: { ambiguousInvoiceCount: number; unresolvedLineCount: number; units: number } | undefined,
  ranking: readonly ProductQuantityRanking[] | undefined,
): ProductDashboardAvailability {
  const validQuantity = (n: number) => Number.isFinite(n) && n >= 0 && Number.isSafeInteger(Math.round(n * 1000));
  const scopedQuantities = detail?.ambiguousInvoiceCount === 0 && detail.unresolvedLineCount === 0
    && validQuantity(detail.units) && ranking !== undefined
    && (invoiceCount === 0 ? detail.units === 0 && ranking.length === 0 : detail.units > 0 && ranking.length > 0)
    && new Set(ranking.map(row => row.productId)).size === ranking.length
    && ranking.every(row => Number.isSafeInteger(row.productId) && row.productId > 0 && validQuantity(row.units) && row.units > 0)
    && ranking.reduce((sum, row) => sum + Math.round(row.units * 1000), 0) <= Math.round(detail.units * 1000);
  return {
    quantities: scopedQuantities ? {
      status: 'verified', units: detail.units,
      ranking: ranking.map(({ productId, productName, units }) => ({ productId, productName, units })),
    } : { status: 'unavailable' },
    // Do not use legacy staff assignment, checkout cashier, today's purchase price,
    // legacy default-zero cost snapshots, or today's payroll payouts as evidence.
    target: { status: 'unavailable', reason: 'immutable-evidence-not-connected' },
  };
}

export type SellerRow = { sellerName: unknown; invoiceCount: unknown; netMinor: unknown; earnedMinor: unknown; knownCostCount?:unknown;cogsMinor?:unknown };
type AllocationRow = { underReview: unknown; paidMinor: unknown };
export type VerifiedProductTargets = Readonly<{
  status: 'verified'; verifiedInvoiceCount: number; completeEarnedCoverage: boolean; earnedMinor: number;
  sellers: readonly { sellerName: string; earnedMinor: number }[];
  costMinor?:number;profitMinor?:number;outstandingMinor?:number;
  paidScope?:'earning-cohort';paidInMonthMinor?:number;reversedPaidInMonthMinor?:number;availableClaimInMonthMinor?:number;
  paid: { status: 'verified'; paidMinor: number } | { status: 'unavailable' | 'review' };
}>;
const minor = (v: unknown) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^(0|[1-9][0-9]*)$/.test(v) ? Number(v) : NaN;
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
};
export function buildVerifiedProductTargets(
  summary: { invoiceCount: number; total: number },
  cohort: { cohortCount: number; cohortNetMinor: unknown } | undefined,
  rows: readonly SellerRow[] | undefined, allocation?: AllocationRow,
): VerifiedProductTargets | undefined {
  const cohortNet = minor(cohort?.cohortNetMinor);
  if (!cohort || !rows || (!rows.length&&summary.invoiceCount>0) || rows.length > 300 || cohortNet === null
    || cohort.cohortCount !== summary.invoiceCount || cohortNet !== Math.round(summary.total * 100)) return;
  let invoiceSum = 0, earnedSum = 0, netSum = 0, costSum=0, knownCostSum=0;
  const sellers: { sellerName: string; earnedMinor: number }[] = [];
  for (const row of rows) {
    const count = minor(row.invoiceCount), earned = minor(row.earnedMinor), net = minor(row.netMinor);
    const sellerName = typeof row.sellerName === 'string' ? row.sellerName.trim() : '';
    if (!sellerName || sellerName.length > 255 || !count || earned===null || net===null
      || Math.abs(earned * 5 - net) > count * 2) return;
    invoiceSum += count;
    earnedSum += earned;
    netSum += net;
    const knownCost=minor(row.knownCostCount),cost=minor(row.cogsMinor);
    if(knownCost!==null&&knownCost<=count&&cost!==null){knownCostSum+=knownCost;costSum+=cost;}
    sellers.push({ sellerName, earnedMinor: earned });
  }
  if (![invoiceSum, earnedSum, netSum,costSum,knownCostSum].every(Number.isSafeInteger) || invoiceSum > summary.invoiceCount
    || (invoiceSum === summary.invoiceCount && netSum !== cohortNet)) return;
  const paidMinor = minor(allocation?.paidMinor);
  const paid: VerifiedProductTargets['paid'] = allocation?.underReview === 1 || (paidMinor !== null && paidMinor > earnedSum)
    ? { status: 'review' } : allocation?.underReview === 0 && paidMinor!==null
      ? { status: 'verified', paidMinor } : { status: 'unavailable' };
  const complete=invoiceSum===summary.invoiceCount;
  const profit=cohortNet-costSum-earnedSum;
  const provenCost=complete&&knownCostSum===invoiceSum&&Number.isSafeInteger(profit);
  // Outstanding is unavailable if payout allocation proof disagrees, or the
  // cohort contains any untracked historical invoice.
  const outstanding=complete&&paid.status==='verified'?earnedSum-paid.paidMinor:undefined;
  return {status:'verified',earnedMinor:earnedSum,verifiedInvoiceCount:invoiceSum,completeEarnedCoverage:complete,sellers,paid,
    ...(provenCost?{costMinor:costSum,profitMinor:profit}:{}),
    ...(outstanding===undefined?{}:{outstandingMinor:outstanding})};
}
