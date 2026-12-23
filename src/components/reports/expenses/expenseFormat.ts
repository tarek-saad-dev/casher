/** Western-digit formatting for the expenses report (ar-EG-u-nu-latn),
 *  matching the treasury pages: amounts/dates never wrap or flip. */

const amountFmt = new Intl.NumberFormat('ar-EG-u-nu-latn', {
  style: 'decimal',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const amountFmt0 = new Intl.NumberFormat('ar-EG-u-nu-latn', {
  style: 'decimal',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

const intFmt = new Intl.NumberFormat('ar-EG-u-nu-latn', {
  style: 'decimal',
  maximumFractionDigits: 0,
});

const percentFmt = new Intl.NumberFormat('ar-EG-u-nu-latn', {
  style: 'decimal',
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

/** e.g. 2,800.00 ج.م — bidi-isolated so it stays on one line in RTL. */
export function formatExpenseCurrency(amount: number): string {
  return `⁦${amountFmt.format(amount)} ج.م⁩`;
}

export function formatExpenseCurrency0(amount: number): string {
  return `⁦${amountFmt0.format(amount)} ج.م⁩`;
}

export function formatExpenseNumber(value: number): string {
  return intFmt.format(value);
}

/** Year without thousands grouping, e.g. 2026 (never 2,026). */
export function formatExpenseYear(year: number): string {
  return String(year);
}

export function formatExpensePercent(value: number): string {
  return `⁦${percentFmt.format(value)}%⁩`;
}

/** ID without thousands separators, e.g. #511556. */
export function formatExpenseId(id: number): string {
  return `#${id}`;
}

/** Single-line western-digit date, e.g. 20/12/2026. */
export function formatExpenseDate(dateStr: string): string {
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString('en-GB', { timeZone: 'Africa/Cairo' });
}

/** Normalize "03.17", "17:45:42", ISO datetimes → "03:17" (24h). */
export function formatExpenseTime(timeStr: string | null | undefined, dateStr?: string): string {
  const raw = (timeStr || '').trim();
  const match = raw.match(/(\d{1,2})[.:](\d{2})/);
  if (match) return `${match[1].padStart(2, '0')}:${match[2]}`;
  if (dateStr && /T\d{2}:\d{2}/.test(dateStr)) {
    const d = new Date(dateStr);
    if (!isNaN(d.getTime())) {
      return d.toLocaleTimeString('en-GB', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        timeZone: 'Africa/Cairo',
      });
    }
  }
  return raw || '—';
}
