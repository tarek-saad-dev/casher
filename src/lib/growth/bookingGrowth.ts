import { mapPublicBookingStatus } from '@/lib/booking/publicBookingStatus';

export const GROWTH_WINDOWS = [7, 30, 90] as const;
export type GrowthWindow = typeof GROWTH_WINDOWS[number];
const sources = ['online', 'website', 'whatsapp', 'phone', 'walk_in', 'admin', 'operations', 'other'] as const;
type Source = typeof sources[number];
type Status = ReturnType<typeof mapPublicBookingStatus>['status'];
export function parseGrowthWindow(value: string | null): GrowthWindow | null {
  return value === null ? 30 : value === '7' ? 7 : value === '30' ? 30 : value === '90' ? 90 : null;
}
export function appointmentWindow(days: GrowthWindow, now: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (name: string) => Number(parts.find(p => p.type === name)?.value);
  const end = Date.UTC(get('year'), get('month') - 1, get('day'));
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return { from: iso(end - days * 86400000), through: iso(end - 86400000), endExclusive: iso(end), days, timeZone };
}
export type GrowthRow = { source: unknown; status: unknown; count: unknown; linked: unknown };
type Counts = { bookings: number; completed: number; noShow: number; cancelled: number; invoiceLinked: number };
const empty = (): Counts => ({ bookings: 0, completed: 0, noShow: 0, cancelled: 0, invoiceLinked: 0 });
const safe = (value: unknown) => {
  if (typeof value !== 'number' && typeof value !== 'bigint' &&
      !(typeof value === 'string' && /^[0-9]+$/.test(value))) {
    throw new Error('Invalid aggregate count');
  }
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('Invalid aggregate count');
  return n;
};
const add = (left: number, right: number) => safe(left + right);
export function summarizeBookingGrowth(rows: GrowthRow[]) {
  const totals = empty();
  const bySource = Object.fromEntries(sources.map(source => [source, empty()])) as Record<Source, Counts>;
  const byStatus: Partial<Record<Status, number>> = {};
  for (const row of rows) {
    const normalized = String(row.source ?? '').trim().toLowerCase() as Source;
    const source = sources.includes(normalized) ? normalized : 'other';
    const status = mapPublicBookingStatus(row.status).status;
    const count = safe(row.count), linked = safe(row.linked);
    if (linked > count) throw new Error('Invoice link count exceeds booking count');
    byStatus[status] = add(byStatus[status] ?? 0, count);
    for (const target of [totals, bySource[source]]) {
      target.bookings = add(target.bookings, count);
      target.invoiceLinked = add(target.invoiceLinked, linked);
      if (status === 'completed') target.completed = add(target.completed, count);
      if (status === 'no_show') target.noShow = add(target.noShow, count);
      if (status === 'cancelled') target.cancelled = add(target.cancelled, count);
    }
  }
  return { totals, bySource: sources.map(source => ({ source, ...bySource[source] })), byStatus };
}
