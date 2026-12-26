/** Display-only helpers. Do not apply these to IDs, queries, submitted input, or stored notes. */
const moneyFormatter = new Intl.NumberFormat('ar-EG-u-nu-latn', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const decimalFormatter = new Intl.NumberFormat('ar-EG-u-nu-latn', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 6,
});

export const formatLedgerMoney = (amount: number) => moneyFormatter.format(amount);
export const formatLedgerDecimal = (amount: number) => decimalFormatter.format(amount);

/** Keep Arabic wording, but show Arabic-Indic and Persian digits as Western 0–9. */
export function ledgerDisplayText(value: string | null | undefined): string {
  return (value ?? '').replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (digit) => {
    const code = digit.charCodeAt(0);
    return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
  });
}
