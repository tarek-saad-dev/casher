import type { TreasuryIncomeItem } from './incomeBreakdown';

const SECTION_LABELS = {
  shop: 'المبيعات وإيراد المحل',
  cash: 'تحويلات وتسويات وحركات غير إيرادية',
  employee: 'مبالغ واردة تخص الموظفين',
  review: 'حركات تحتاج مراجعة',
} as const;
type SectionKey = keyof typeof SECTION_LABELS;
export const PROVEN_CASH_IN_SOURCE_LABELS = {
  'other-business-income': 'إيراد آخر للمحل',
  'employee-funding': 'تمويل من موظف',
  'store-non-revenue-cash-in': 'تحصيل غير ربحي',
  'employee-tips': 'إكراميات مستحقة للموظفين',
  'employee-cash-settlements': 'تسويات مستحقات موظفين واردة',
} as const;
export type ProvenCashInKind = keyof typeof PROVEN_CASH_IN_SOURCE_LABELS;

const EXACT_PROOF_KEYS: ReadonlyMap<string, SectionKey> = new Map([
  ['services', 'shop'],
  ['unassigned-services', 'shop'],
  ['products', 'shop'],
  ['other-business-income', 'shop'],
  ['internal-payment-transfers', 'cash'],
  ['employee-funding', 'employee'],
  ['store-non-revenue-cash-in', 'cash'],
  ['employee-tips', 'employee'],
  ['employee-cash-settlements', 'cash'],
]);

export type TreasuryCashInSection = {
  key: SectionKey;
  label: (typeof SECTION_LABELS)[SectionKey];
  items: TreasuryIncomeItem[];
  total: number;
};

/** Presentation only: group already classified cash sources, never infer source type from label. */
export function groupTreasuryCashInSources(
  sources: TreasuryIncomeItem[],
  total: number,
): TreasuryCashInSection[] | null {
  const toCents = (amount: number) => Math.round(amount * 100);
  const expected = toCents(total);
  if (!Number.isSafeInteger(expected)) return null;
  const groups = new Map<SectionKey, { items: TreasuryIncomeItem[]; cents: number }>();
  const seen = new Set<string>();
  let placed = 0;
  for (const source of sources) {
    const cents = toCents(source.amount);
    if (seen.has(source.key) || !Number.isSafeInteger(cents)) return null;
    seen.add(source.key);
    const key = EXACT_PROOF_KEYS.get(source.key) ?? 'review';
    const group = groups.get(key) ?? { items: [], cents: 0 };
    group.items.push(source);
    group.cents += cents;
    placed += cents;
    if (!Number.isSafeInteger(placed) || !Number.isSafeInteger(group.cents)) return null;
    groups.set(key, group);
  }
  if (placed !== expected) return null;
  return (Object.keys(SECTION_LABELS) as SectionKey[]).flatMap(key => {
    const group = groups.get(key);
    return group ? [{ key, label: SECTION_LABELS[key], items: group.items, total: group.cents / 100 }] : [];
  });
}
