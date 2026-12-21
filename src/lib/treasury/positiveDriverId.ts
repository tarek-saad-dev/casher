/** SQL Server bigint can arrive from the driver as canonical decimal text.
 * Do not apply loose numeric coercion to scoped proof references. */
export function positiveDriverId(value: unknown): number | null {
  if (typeof value === 'string') {
    if (!/^[1-9][0-9]{0,15}$/.test(value)) return null;
    value = Number(value);
  }
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}
