export type CatalogItemKind = 'serv' | 'pro';
export function canonicalCatalogKind(value: unknown): CatalogItemKind | null {
  if (typeof value !== 'string') return null;
  const kind=value.trim().toLowerCase();
  if (['serv','service','services'].includes(kind)) return 'serv';
  if (['pro','product','products'].includes(kind)) return 'pro';
  return null;
}
export function resolveCatalogWriteKind(input: {
  requested?: unknown; existingItem?: unknown; existingCategory?: unknown; selectedCategory?: unknown;
}): {kind:CatalogItemKind} | {error:'kind-required'|'invalid-kind'|'kind-conflict'} {
  const requested=canonicalCatalogKind(input.requested);
  if (input.requested != null && input.requested !== '' && !requested) return {error:'invalid-kind'};
  const existingItem=canonicalCatalogKind(input.existingItem);
  const existingCategory=canonicalCatalogKind(input.existingCategory);
  const selectedCategory=canonicalCatalogKind(input.selectedCategory);
  const types=[requested,existingItem,existingCategory,selectedCategory].filter((kind):kind is CatalogItemKind=>kind!==null);
  if (new Set(types).size>1) return {error:'kind-conflict'};
  return types[0] ? {kind:types[0]} : {error:'kind-required'};
}
/** New receipt snapshots use only unambiguous tenant-scoped typed fields. */
export function resolveCatalogSnapshotKind(item: unknown, category: unknown): CatalogItemKind | null {
  const a=canonicalCatalogKind(item);
  const b=canonicalCatalogKind(category);
  return a && b && a!==b ? null : a ?? b;
}
