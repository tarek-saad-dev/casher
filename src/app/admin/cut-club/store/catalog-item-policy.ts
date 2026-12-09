// Keep legacy boxes visible in catalog/filter views but reserve all writes for their dedicated admin UI.
export function isMysteryBoxType(value: unknown): boolean {
  return typeof value === 'string' && value.trim().toUpperCase() === 'MYSTERY_BOX';
}
export function ordinaryCatalogOptions(labels: Record<string, string>): [string, string][] {
  return Object.entries(labels).filter(([key]) => !isMysteryBoxType(key));
}
