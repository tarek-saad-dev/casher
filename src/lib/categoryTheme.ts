/**
 * categoryTheme.ts
 * ──────────────────────────────────────────────────────────────────────────────
 * Central color system for service categories.
 * Uses INLINE CSS styles (not Tailwind) so colors always render regardless
 * of Tailwind's purge/JIT — dynamic class names are never safe in Tailwind.
 */

import type { CSSProperties } from 'react';

export interface CategoryTheme {
  /** Inline style for main badge (bg + border + text) */
  badgeStyle: CSSProperties;
  /** Inline style for card/row soft background */
  cardStyle: CSSProperties;
  /** Inline style for icon container */
  iconStyle: CSSProperties;
  /** Inline style for sub-badge */
  subBadgeStyle: CSSProperties;
  /** Inline style for accent dot */
  dotStyle: CSSProperties;
  /** Token colour as CSS var() (for SVG fill / misc CSS uses) */
  color: string;
  /** Emoji icon */
  emoji: string;
  /** Label for debugging */
  label: string;
}

// ── Palette: [CSS token, name, emoji] ───────────────────────────────────────
// DRVO tokens only (values in src/lib/theme.ts); tints via color-mix so both
// modes stay readable. Text mixes toward --foreground for >= 4.5:1 contrast
// (chart-3 gold alone is ~3:1 on light surfaces).

const palettes: [string, string, string][] = [
  // token,          name,        emoji
  ['--chart-4',     'info',      '✂️'],   // 0
  ['--chart-5',     'success',   '🪒'],   // 1
  ['--chart-2',     'brand',     '🧴'],   // 2
  ['--chart-3',     'gold',      '🎁'],   // 3
  ['--chart-1',     'teal',      '👦'],   // 4
  ['--warning',     'warning',   '👑'],   // 5
  ['--brand-deep',  'plum',      '🎨'],   // 6
  ['--chart-6',     'destructive','💅'],  // 7
  ['--primary',     'primary',   '💆'],   // 8
  ['--info',        'blue',      '💎'],   // 9
  ['--success',     'green',     '🌿'],   // 10
  ['--brand',       'plum-soft', '⭐'],   // 11
];

function buildTheme(token: string, emoji: string, label: string): CategoryTheme {
  const base = `var(${token})`;
  const tint = (pct: number) => `color-mix(in oklab, ${base} ${pct}%, transparent)`;
  const text = `color-mix(in oklab, ${base} 78%, var(--foreground))`;
  return {
    badgeStyle: {
      backgroundColor: tint(15),
      borderColor:     tint(50),
      color:           text,
      border:          '1px solid',
      borderRadius:    '9999px',
      fontWeight:      600,
      display:         'inline-flex',
      alignItems:      'center',
      gap:             '5px',
      whiteSpace:      'nowrap' as const,
    },
    cardStyle: {
      backgroundColor: tint(8),
      borderColor:     tint(35),
      border:          '1px solid',
    },
    iconStyle: {
      backgroundColor: tint(20),
      color:           text,
    },
    subBadgeStyle: {
      backgroundColor: tint(8),
      borderColor:     tint(25),
      color:           text,
      border:          '1px solid',
      borderRadius:    '9999px',
      fontWeight:      500,
      display:         'inline-flex',
      alignItems:      'center',
      gap:             '4px',
      whiteSpace:      'nowrap' as const,
    },
    dotStyle: {
      backgroundColor: base,
      borderRadius:    '9999px',
    },
    color:  text,
    emoji,
    label,
  };
}

const themes: CategoryTheme[] = palettes.map(([token, label, emoji]) =>
  buildTheme(token, emoji, label)
);

// ── Keyword → palette index ───────────────────────────────────────────────────

const keywordMap: [RegExp, number][] = [
  [/شعر|hair|حلاقة|قص|تشكيل|فرد|سشوار/i,         0],
  [/دقن|لحية|beard|حلق|مرتب|داشيا/i,               1],
  [/بشرة|عناية|skin|كيرات|سبا|وجه|face|كريم/i,     2],
  [/عرض|باقة|offer|package|كومبو|combo/i,           3],
  [/طفل|أطفال|kids|child/i,                         4],
  [/vip|مميز|بريميم|premium|خاص|ذهب|gold/i,        5],
  [/صبغ|لون|color|colour|henna|حناء/i,             6],
  [/أظافر|ظفر|nail/i,                                7],
  [/مساج|massage|spa|استرخاء|relax/i,                8],
];

// ── Public helpers ────────────────────────────────────────────────────────────

/** Stable hash for strings → palette index */
function hashStr(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) & 0xffff;
  return h;
}

/**
 * Returns a CategoryTheme for any category name.
 * Keyword match → deterministic hash fallback → never returns undefined.
 */
export function getCategoryTheme(catName: string | null | undefined, catId?: number | null): CategoryTheme {
  if (!catName && catId == null) return themes[0];
  if (catName) {
    for (const [regex, idx] of keywordMap) {
      if (regex.test(catName)) return themes[idx];
    }
    return themes[hashStr(catName) % themes.length];
  }
  return themes[(catId as number) % themes.length];
}

/**
 * Returns a CategoryTheme by numeric ID (stable color per ID).
 */
export function getCategoryThemeById(catId: number | null | undefined): CategoryTheme {
  if (catId == null) return themes[0];
  return themes[Math.abs(catId) % themes.length];
}
