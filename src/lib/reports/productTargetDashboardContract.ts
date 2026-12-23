import type { ProductTargetSnapshot } from './productTargetContract';

type ProductRow = Readonly<{ productId: number; unitsMilli: number; netCents: number }>;
type Sale = Readonly<{ snapshot: ProductTargetSnapshot; products: readonly ProductRow[] }>;
type Allocation = Readonly<{ allocationId: number; payoutCashMoveId: number; employeeId: number;
  tenantId: string; branchId: number; payrollMonth: string; cents: number }>;

const uint = (n: number) => Number.isSafeInteger(n) && n >= 0;
const positive = (n: number) => uint(n) && n > 0;

/** Read model only: expects current immutable sale snapshots and validated payout allocation refs. */
export function buildProductTargetDashboard(
  scope: Readonly<{ tenantId: string; branchId: number; month: string }>,
  sales: readonly Sale[], allocations: readonly Allocation[],
) {
  if (!scope.tenantId || !positive(scope.branchId) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(scope.month)) return null;
  const seen = new Set<string>(), paidIds = new Set<number>();
  const products = new Map<number, { id: number; netCents: number; unitsMilli: number }>();
  const sellers = new Map<number, { id: number; netCents: number; earnedCents: number; paidCents: number }>();
  const seller = (id: number) => {
    const row = sellers.get(id) ?? { id, netCents: 0, earnedCents: 0, paidCents: 0 };
    sellers.set(id,row); return row;
  };
  let netCents = 0, earnedCents = 0, paidCents = 0, missingCostCount = 0, verifiedCogsSum = 0;
  for (const { snapshot, products: lines } of sales) {
    const sale = snapshot.sale;
    const key = JSON.stringify([sale.invoiceType,sale.invoiceId]);
    if (sale.tenantId !== scope.tenantId || sale.branchId !== scope.branchId || snapshot.payrollMonth !== scope.month
      || !positive(sale.invoiceId) || !positive(snapshot.sellerId) || seen.has(key)
      || !uint(snapshot.netCents) || !uint(snapshot.earnedCents) || !lines.length) return null;
    seen.add(key);
    if (lines.some(line => !positive(line.productId) || !positive(line.unitsMilli) || !uint(line.netCents))
      || lines.reduce((sum,line) => sum+line.netCents,0) !== snapshot.netCents) return null;
    for (const line of lines) {
      const row = products.get(line.productId) ?? { id: line.productId, unitsMilli: 0, netCents: 0 };
      row.unitsMilli += line.unitsMilli; row.netCents += line.netCents;
      if (!uint(row.unitsMilli) || !uint(row.netCents)) return null;
      products.set(line.productId,row);
    }
    const emp = seller(snapshot.sellerId);
    emp.netCents += snapshot.netCents;
    emp.earnedCents += snapshot.earnedCents;
    netCents += snapshot.netCents;
    earnedCents += snapshot.earnedCents;
    if (snapshot.provenCogsCents === null) missingCostCount++;
    else {
      if (!uint(snapshot.provenCogsCents)) return null;
      verifiedCogsSum += snapshot.provenCogsCents;
    }
  }
  for (const row of allocations) {
    if (row.tenantId !== scope.tenantId || row.branchId !== scope.branchId || row.payrollMonth !== scope.month
      || !positive(row.allocationId) || !positive(row.payoutCashMoveId) || !positive(row.employeeId)
      || !positive(row.cents) || paidIds.has(row.allocationId)) return null;
    paidIds.add(row.allocationId);
    seller(row.employeeId).paidCents += row.cents;
    paidCents += row.cents;
  }
  if (![netCents,earnedCents,paidCents,verifiedCogsSum].every(uint)) return null;
  const targets = [...sellers.values()].map(row => ({ ...row, outstandingCents: Math.max(0,row.earnedCents-row.paidCents),
    excessAllocatedCents: Math.max(0,row.paidCents-row.earnedCents) }));
  const profit = netCents - verifiedCogsSum - earnedCents;
  return {
    netCents, earnedCents, paidCents, missingCostCount,
    outstandingCents: targets.reduce((sum,row)=>sum+row.outstandingCents,0),
    excessAllocatedCents: targets.reduce((sum,row)=>sum+row.excessAllocatedCents,0),
    cogsCents: missingCostCount ? null : verifiedCogsSum,
    profitCents: missingCostCount || !Number.isSafeInteger(profit) ? null : profit,
    products: [...products.values()].sort((a,b)=>b.netCents-a.netCents || b.unitsMilli-a.unitsMilli || a.id-b.id),
    sellers: targets.sort((a,b)=>b.netCents-a.netCents || a.id-b.id),
  };
}
