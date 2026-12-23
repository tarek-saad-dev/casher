export type ProductQuantityRanking = Readonly<{ productId: number; productName: string | null; units: number }>;
export type ProductDashboardAvailability = Readonly<{
  quantities: { status: 'verified'; units: number; ranking: readonly ProductQuantityRanking[] } |
    { status: 'unavailable' };
  target: { status: 'unavailable'; reason: 'immutable-evidence-not-connected' };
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
