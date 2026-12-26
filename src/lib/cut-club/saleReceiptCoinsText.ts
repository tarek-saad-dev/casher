/**
 * CUT CLUB line on the customer's after-service WhatsApp receipt (owner ask, 2026-12-26):
 * tell the customer the gift they got from this visit, in coins.
 * Pure text, no SQL, so it can be tested and previewed without a database.
 */
export type SaleCoinsSummary = {
  /** Coins this invoice earned (sum of its EARN_SALE ledger rows). */
  coinsEarned: number;
  /** Coins the customer has now, or null when it can't be read. */
  balance: number | null;
};

function wholeCount(n: unknown): number | null {
  const x = Number(n);
  return n !== null && n !== undefined && Number.isSafeInteger(x) && x >= 0 ? x : null;
}

/** Null when nothing was earned, so a free-voucher or unpaid visit gets no coins line. */
export function buildSaleReceiptCoinsText(summary: SaleCoinsSummary | null): string | null {
  if (!summary) return null;
  const earned = wholeCount(summary.coinsEarned);
  if (!earned) return null;
  const lines = [`🎁 هديتك من CUT CLUB: كسبت ${earned} كوين من الزيارة دي`];
  const balance = wholeCount(summary.balance);
  if (balance !== null && balance >= earned) {
    lines.push(`💰 رصيدك دلوقتي ${balance} كوين، تقدر تبدّلهم بمكافآت من متجر CUT CLUB`);
  }
  return lines.join('\n');
}
