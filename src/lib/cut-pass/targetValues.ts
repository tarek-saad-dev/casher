import { roundMoney } from '@/lib/reportMonthUtils';
import type { DetailLineForAllocation, InvoiceHeaderInput } from '@/lib/services/employeeInvoiceAllocation';

/**
 * CUT PASS in barber targets (pure).
 * - A line that sold a card counts for nobody: it is dropped and its net leaves the invoice totals.
 * - A visit used from a card is a 100%-off line; it counts at the visit's share of the price paid.
 * The sale transaction only allows CUT PASS on invoices with no header discount, so every touched
 * invoice is a line-net invoice and moving its totals by the same amount keeps it one.
 */
export type CutPassTargetRows = Readonly<{
  /** Invoices that sold a card, with the card's catalog service. */
  saleLines: readonly { invID: number; invType: string; saleProId: number }[];
  /** Visits used: the invoice line and what that visit is worth. */
  usedLines: readonly { detailId: number; unitValue: number }[];
}>;

const key = (invType: string, invID: number) => invType + '-' + invID;
const money = (n: number | null | undefined) => (Number.isFinite(Number(n)) ? Number(n) : 0);
function lineNet(l: DetailLineForAllocation): number {
  if (l.lineTotal != null) return roundMoney(money(l.lineTotal));
  return roundMoney(money(l.qty ?? 1) * money(l.unitPrice) - money(l.discountValue));
}

export function applyCutPassTargetValues(
  input: { headers: InvoiceHeaderInput[]; detailLines: DetailLineForAllocation[] },
  rows: CutPassTargetRows,
): { headers: InvoiceHeaderInput[]; detailLines: DetailLineForAllocation[] } {
  if (rows.saleLines.length === 0 && rows.usedLines.length === 0) return input;
  const saleByInvoice = new Map<string, Set<number>>();
  for (const s of rows.saleLines) {
    const k = key(s.invType, s.invID);
    if (!saleByInvoice.has(k)) saleByInvoice.set(k, new Set());
    saleByInvoice.get(k)!.add(s.saleProId);
  }
  const usedValue = new Map<number, number>();
  for (const u of rows.usedLines) usedValue.set(u.detailId, roundMoney(Math.max(0, money(u.unitValue))));

  const delta = new Map<string, number>();
  const lines: DetailLineForAllocation[] = [];
  for (const l of input.detailLines) {
    const k = key(l.invType, l.invID);
    if (saleByInvoice.get(k)?.has(l.proId)) {
      delta.set(k, roundMoney((delta.get(k) ?? 0) - lineNet(l)));
      continue;
    }
    const value = usedValue.get(l.detailId);
    if (value !== undefined) {
      delta.set(k, roundMoney((delta.get(k) ?? 0) + value - lineNet(l)));
      lines.push({ ...l, lineTotal: value });
      continue;
    }
    lines.push(l);
  }
  if (delta.size === 0) return { headers: input.headers, detailLines: lines };
  const headers = input.headers.map((h) => {
    const d = delta.get(key(h.invType, h.invID));
    if (!d) return h;
    return {
      ...h,
      subTotal: roundMoney(Math.max(0, money(h.subTotal) + d)),
      grandTotal: roundMoney(Math.max(0, money(h.grandTotal) + d)),
    };
  });
  return { headers, detailLines: lines };
}
