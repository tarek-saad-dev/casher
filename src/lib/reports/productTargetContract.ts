/** Calculation-only contract; deliberately not connected to checkout, HR or partner totals. */
export type ProductSaleIdentity = Readonly<{ tenantId: string; branchId: number; invoiceType: string; invoiceId: number }>;
export type SellerEvidence = Readonly<{ tenantId: string; branchId: number; employeeId: number; active: boolean }>;
type Line = Readonly<{ lineId: number; type: 'product' | 'service' | 'unknown'; costSnapshotCents: number | null }>;
export type ProductTargetSnapshot = Readonly<{
  sale: ProductSaleIdentity; revision: number; sellerId: number; payrollMonth: string;
  netCents: number; earnedCents: number; provenCogsCents: number | null; profitCents: number | null;
}>;
const uint = (n: number) => Number.isSafeInteger(n) && n >= 0;
const positive = (n: number) => uint(n) && n > 0;

export function buildProductTargetSnapshot(input: {
  sale: ProductSaleIdentity; revision: number; seller: SellerEvidence | null; businessDate: string;
  finalNetCents: number; lines: readonly Line[];
}): ProductTargetSnapshot | null {
  const { sale, revision, seller, businessDate, finalNetCents, lines } = input;
  if (!sale.tenantId || !positive(sale.branchId) || !positive(sale.invoiceId) || !positive(revision)
    || !['مبيعات', 'مبيعات بالكارت'].includes(sale.invoiceType)
    || !seller?.active || !positive(seller.employeeId) || seller.tenantId !== sale.tenantId || seller.branchId !== sale.branchId
    || !uint(finalNetCents) || !lines.length || lines.some(line => line.type !== 'product' || !positive(line.lineId))
    || new Set(lines.map(line => line.lineId)).size !== lines.length) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) return null;
  const parsed = Date.parse(businessDate + 'T00:00:00Z');
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== businessDate) return null;

  // The divisor is 5, so there is no half-cent tie with integer input.
  const earnedCents = Math.floor(finalNetCents / 5) + (finalNetCents % 5 >= 3 ? 1 : 0);
  let provenCogsCents: number | null = 0;
  for (const line of lines) {
    if (line.costSnapshotCents === null || !uint(line.costSnapshotCents)
      || !Number.isSafeInteger(provenCogsCents + line.costSnapshotCents)) { provenCogsCents = null; break; }
    provenCogsCents += line.costSnapshotCents;
  }
  const profit = provenCogsCents === null ? null : finalNetCents - provenCogsCents - earnedCents;
  return { sale, revision, sellerId: seller.employeeId, payrollMonth: businessDate.slice(0, 7),
    netCents: finalNetCents, earnedCents, provenCogsCents,
    profitCents: profit !== null && Number.isSafeInteger(profit) ? profit : null };
}

export function summarizeProductTargets(snapshots: readonly ProductTargetSnapshot[],
  proofAllocations: readonly Readonly<{ allocationId: number; cents: number }>[]) {
  const saleIds = snapshots.map(row => JSON.stringify([row.sale.tenantId, row.sale.branchId, row.sale.invoiceType, row.sale.invoiceId]));
  if (new Set(saleIds).size !== saleIds.length || proofAllocations.some(row => !positive(row.allocationId) || !positive(row.cents))
    || new Set(proofAllocations.map(row => row.allocationId)).size !== proofAllocations.length) return null;
  const earnedCents = snapshots.reduce((sum, row) => sum + row.earnedCents, 0);
  const paidCents = proofAllocations.reduce((sum, row) => sum + row.cents, 0);
  if (!uint(earnedCents) || !uint(paidCents)) return null;
  // If a credit was reversed after payoff, surface over-allocation for review, never hide it.
  return { earnedCents, paidCents, outstandingCents: Math.max(0, earnedCents - paidCents),
    excessAllocatedCents: Math.max(0, paidCents - earnedCents) };
}
