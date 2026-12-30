/**
 * The look of each CUT PASS card, picked from its Arabic name, so a card keeps its look on every
 * screen (cashier and CUT CLUB) without a column for it. Owner, 2026-12-30: a distinct design for
 * each of the five monthly cards. Older cards get the plain look.
 */
export type CutPassThemeKey = 'mazboot' | 'beard' | 'hair' | 'skin' | 'complete' | 'plain';
export type CutPassTheme = { key: CutPassThemeKey; tagAr: string; accent: string };

const THEMES: ReadonlyArray<[string, CutPassTheme]> = [
  ['المظبوط', { key: 'mazboot', tagAr: 'المظبوط', accent: '#D99A00' }],
  ['الكامل', { key: 'complete', tagAr: 'الكامل', accent: '#7C3AED' }],
  ['السكين', { key: 'skin', tagAr: 'سكين كير', accent: '#0F9F8F' }],
  ['الدقن', { key: 'beard', tagAr: 'الدقن', accent: '#B4652B' }],
  ['الشعر', { key: 'hair', tagAr: 'الشعر', accent: '#2F6FED' }],
];
const PLAIN: CutPassTheme = { key: 'plain', tagAr: 'CUT PASS', accent: '#6B7280' };

export function cutPassTheme(nameAr: string | null | undefined): CutPassTheme {
  const name = String(nameAr ?? '');
  for (const [word, theme] of THEMES) if (name.includes(word)) return theme;
  return PLAIN;
}
