/**
 * Client-safe helpers for HR branch tabs / badges. Branches come from the tenant's branch list
 * (API `scopeOptions` / ledger `tableBranches`); colours are assigned by position in that list.
 */

export type HrBranchOption = { code: string; label: string };

export type HrBranchPalette = {
  /** Badge: border + background + text. */
  badge: string;
  /** Table row tint. */
  row: string;
  /** Text accent. */
  text: string;
};

// Semantic tokens (auto dark; text-on-soft >= 4.5:1 in both modes).
const HR_BRANCH_PALETTES: readonly HrBranchPalette[] = [
  { badge: 'border-info/25 bg-info-soft text-info', row: 'bg-info-soft/50', text: 'text-info' },
  { badge: 'border-warning/25 bg-warning-soft text-warning', row: 'bg-warning-soft/50', text: 'text-warning' },
  { badge: 'border-success/25 bg-success-soft text-success', row: 'bg-success-soft/50', text: 'text-success' },
  { badge: 'border-brand/25 bg-brand-soft text-brand-deep', row: 'bg-brand-soft/50', text: 'text-brand-deep' },
  { badge: 'border-destructive/25 bg-destructive-soft text-destructive', row: 'bg-destructive-soft/50', text: 'text-destructive' },
  { badge: 'border-primary/25 bg-primary-soft text-primary-active', row: 'bg-primary-soft/50', text: 'text-primary-active' },
];

const NEUTRAL_PALETTE: HrBranchPalette = {
  badge: 'border-border bg-muted text-muted-foreground',
  row: '',
  text: 'text-muted-foreground',
};

/** Palette for `code` by its index in `orderedCodes`; neutral when the code is not listed. */
export function hrBranchPalette(
  code: string | null | undefined,
  orderedCodes: readonly string[],
): HrBranchPalette {
  const key = String(code ?? '').trim().toUpperCase();
  const idx = orderedCodes.findIndex((c) => c.trim().toUpperCase() === key);
  if (!key || idx < 0) return NEUTRAL_PALETTE;
  return HR_BRANCH_PALETTES[idx % HR_BRANCH_PALETTES.length]!;
}

/** Label for `code` from the tenant branch options, else `fallback`, else the code. */
export function hrBranchOptionLabel(
  code: string | null | undefined,
  options: readonly HrBranchOption[],
  fallback?: string | null,
): string {
  const key = String(code ?? '').trim().toUpperCase();
  const hit = options.find((o) => o.code.trim().toUpperCase() === key);
  return hit?.label ?? (fallback?.trim() || String(code ?? ''));
}

/** Parse API `scopeOptions`; tolerates a missing / malformed field. */
export function parseHrBranchOptions(raw: unknown): HrBranchOption[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((o): o is { code: unknown; label: unknown } => o != null && typeof o === 'object')
    .map((o) => ({ code: String(o.code ?? ''), label: String(o.label ?? o.code ?? '') }))
    .filter((o) => o.code !== '');
}
