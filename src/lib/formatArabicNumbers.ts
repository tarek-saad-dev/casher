/** Arabic-language formatting with a system-wide Western numeral policy. */
const DISPLAY_LOCALE = 'ar-EG-u-nu-latn';
const DISPLAY_NUMBERING_SYSTEM = 'latn' as const;

// Retain the historical parameter type for existing callers; display script
// is now always Western, regardless of legacy preferences.
export type NumberScript = 'arab' | 'latin';

export function formatNumberByScript(
  value: number,
  _script: NumberScript = 'latin',
  options?: Intl.NumberFormatOptions
): string {
  const safe = Number.isFinite(value) ? value : 0;
  return new Intl.NumberFormat(DISPLAY_LOCALE, {
    ...options,
    numberingSystem: DISPLAY_NUMBERING_SYSTEM,
  }).format(safe);
}

export function formatCurrencyByScript(
  amount: number,
  script: NumberScript = 'latin',
  minFractionDigits = 0,
  maxFractionDigits = 2
): string {
  return (
    '\u2066' +
    formatNumberByScript(amount, script, {
      style: 'decimal',
      minimumFractionDigits: minFractionDigits,
      maximumFractionDigits: maxFractionDigits,
    }) + ' ج.م\u2069'
  );
}

export function formatPercentByScript(
  value: number,
  script: NumberScript = 'latin',
  decimals = 1
): string {
  const safe = Number.isFinite(value) ? value : 0;
  return (
    '\u2066' +
    formatNumberByScript(safe, script, {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }) + '%\u2069'
  );
}

export function formatDateByScript(
  date: Date | string,
  _script: NumberScript = 'latin',
  options?: Intl.DateTimeFormatOptions
): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  return d.toLocaleDateString(DISPLAY_LOCALE, {
    ...options,
    numberingSystem: DISPLAY_NUMBERING_SYSTEM,
  });
}

export function formatArabicNumber(
  value: number,
  options?: Intl.NumberFormatOptions
): string {
  return formatNumberByScript(value, 'latin', options);
}

export function formatArabicCurrency(
  amount: number,
  minFractionDigits = 0,
  maxFractionDigits = 2
): string {
  return formatCurrencyByScript(amount, 'latin', minFractionDigits, maxFractionDigits);
}

export function formatArabicPercent(value: number, decimals = 1): string {
  return formatPercentByScript(value, 'latin', decimals);
}

/** Normalize digit glyphs at display boundaries without changing other text. */
export function toWesternDigits(value: string | number): string {
  return String(value).replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (digit) => {
    const cp = digit.charCodeAt(0);
    return String(cp - (cp >= 0x06f0 ? 0x06f0 : 0x0660));
  });
}

/** @deprecated Legacy name retained for compatible callers; output is Western. */
export const toArabicDigits = toWesternDigits;

export function formatArabicDate(
  date: Date | string,
  options?: Intl.DateTimeFormatOptions
): string {
  return formatDateByScript(date, 'latin', options);
}
