/**
 * CUT PASS as CUT CLUB shows it: the cards a member can ask for and the cards they own. Pure shaping of
 * rows the database already returned, so it can be tested without SQL. No ids of other customers, no
 * invoice numbers and no barber names leave here.
 */

export type MemberPassItem = { name: string; qty: number; isBonus: boolean; listPrice: number };
export type MemberPassOffer = {
  passProductId: number;
  nameAr: string;
  nameEn: string | null;
  price: number;
  /** Full list price of everything on the card, gifts included. */
  value: number;
  saving: number;
  validityDays: number;
  /** null = both branches. */
  branchName: string | null;
  items: MemberPassItem[];
  /** The member already asked for this card and hasn't paid for it yet. */
  requestId: number | null;
};
export type MemberOwnedPass = {
  nameAr: string;
  status: 'ACTIVE' | 'USED_UP' | 'EXPIRED';
  expiresAt: string;
  boughtAt: string;
  visitsLeft: number;
  visitsTotal: number;
  lines: { name: string; isBonus: boolean; left: number; total: number }[];
};

export type OfferRow = {
  PassProductID: number; NameAr: string; NameEn: string | null; ValidityDays: number; BranchName: string | null; Price: number;
  ItemName: string | null; Qty: number; IsBonus: boolean | number; ListPrice: number | null; RequestID: number | null;
};
export type OwnedRow = {
  ClientPassID: number; NameAr: string; Status: string; ExpiresAtUtc: Date | string; PurchasedAtUtc: Date | string;
  UnitName: string | null; ProID: number; IsBonus: boolean | number; UnitStatus: string;
};

const money = (n: unknown) => Math.round((Number(n) || 0) * 100) / 100;
const bonus = (v: unknown) => v === true || Number(v) === 1;
const iso = (d: Date | string) => new Date(d).toISOString();

export function shapeOffers(rows: readonly OfferRow[]): MemberPassOffer[] {
  const map = new Map<number, MemberPassOffer>();
  for (const r of rows) {
    const id = Number(r.PassProductID);
    let o = map.get(id);
    if (!o) {
      o = { passProductId: id, nameAr: String(r.NameAr), nameEn: r.NameEn ? String(r.NameEn) : null, price: money(r.Price), value: 0, saving: 0,
        validityDays: Number(r.ValidityDays), branchName: r.BranchName ? String(r.BranchName) : null, items: [], requestId: r.RequestID ? Number(r.RequestID) : null };
      map.set(id, o);
    }
    if (r.ItemName != null) {
      const item = { name: String(r.ItemName), qty: Number(r.Qty), isBonus: bonus(r.IsBonus), listPrice: money(r.ListPrice) };
      o.items.push(item);
      o.value = money(o.value + item.qty * item.listPrice);
    }
  }
  for (const o of map.values()) {
    o.items.sort((a, b) => Number(a.isBonus) - Number(b.isBonus));
    o.saving = Math.max(0, money(o.value - o.price));
  }
  // A card with nothing on it is never offered.
  return [...map.values()].filter((o) => o.items.some((i) => !i.isBonus) && o.price > 0);
}

export function shapeOwned(rows: readonly OwnedRow[], now = new Date()): MemberOwnedPass[] {
  const map = new Map<number, MemberOwnedPass & { _lines: Map<string, { name: string; isBonus: boolean; left: number; total: number }> }>();
  for (const r of rows) {
    const id = Number(r.ClientPassID);
    let p = map.get(id);
    if (!p) {
      const expired = new Date(r.ExpiresAtUtc).getTime() <= now.getTime();
      const status = String(r.Status) === 'USED_UP' ? 'USED_UP' : expired || String(r.Status) === 'EXPIRED' ? 'EXPIRED' : 'ACTIVE';
      p = { nameAr: String(r.NameAr), status, expiresAt: iso(r.ExpiresAtUtc), boughtAt: iso(r.PurchasedAtUtc), visitsLeft: 0, visitsTotal: 0, lines: [], _lines: new Map() };
      map.set(id, p);
    }
    const isBonus = bonus(r.IsBonus);
    const key = Number(r.ProID) + ':' + (isBonus ? 1 : 0);
    let line = p._lines.get(key);
    if (!line) { line = { name: String(r.UnitName ?? ''), isBonus, left: 0, total: 0 }; p._lines.set(key, line); }
    line.total++;
    const open = String(r.UnitStatus) === 'ACTIVE' && p.status === 'ACTIVE';
    if (open) line.left++;
    if (!isBonus) { p.visitsTotal++; if (open) p.visitsLeft++; }
  }
  return [...map.values()].map(({ _lines, ...p }) => ({ ...p, lines: [..._lines.values()].sort((a, b) => Number(a.isBonus) - Number(b.isBonus)) }));
}
