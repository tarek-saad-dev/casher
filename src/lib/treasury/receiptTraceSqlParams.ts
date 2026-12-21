/** Generate parameter names from a trusted bounded count, never from CSV/client text. */
export function receiptTraceSqlParams(count: number): string {
  if (!Number.isInteger(count) || count < 1 || count > 20) throw new Error('Invalid receipt trace count');
  return Array.from({ length: count }, (_, index) => '@traceId' + index).join(', ');
}
