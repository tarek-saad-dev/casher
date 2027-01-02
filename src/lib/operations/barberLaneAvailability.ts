/**
 * The small availability word under a barber's name on the Operations board.
 * Owner report 2027-01-02: the board said «متاح الآن» for a barber whose day starts at 8 PM.
 * Pure, so the lane and tests share it.
 */
export type LaneAvailability =
  | { kind: 'free_now'; label: string }
  | { kind: 'starts_later'; label: string }
  | { kind: 'busy_until'; label: string }
  | { kind: 'day_over'; label: string }
  | null;

type Item = { startTime: string; endTime: string; isBlockingAvailability?: boolean; actualStatus?: string; status?: string };

const DONE = new Set(['completed', 'done', 'cancelled', 'canceled', 'no_show', 'noshow', 'skipped']);

export function formatCairoClock(iso: string): string {
  const d = new Date(iso);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo', hour: 'numeric', minute: '2-digit', hour12: true,
  }).formatToParts(d);
  const h = parts.find((p) => p.type === 'hour')?.value ?? '';
  const m = parts.find((p) => p.type === 'minute')?.value ?? '00';
  const pm = (parts.find((p) => p.type === 'dayPeriod')?.value ?? '').toLowerCase().startsWith('p');
  return `${h}:${m} ${pm ? 'م' : 'ص'}`;
}

export function getLaneAvailability(args: {
  nowMs: number;
  shiftStartAt?: string | null;
  shiftEndAt?: string | null;
  nextAvailableAt: string | null;
  waitingCount: number;
  inServiceCount: number;
  timeline: Item[];
}): LaneAvailability {
  const { nowMs, shiftStartAt, shiftEndAt, nextAvailableAt, waitingCount, inServiceCount, timeline } = args;
  // Waiting / in-service chips already say it.
  if (waitingCount > 0 || inServiceCount > 0) return null;
  // Older payload without shift instants: keep the old behaviour.
  if (!shiftStartAt || !shiftEndAt) {
    return nextAvailableAt ? { kind: 'free_now', label: 'متاح الآن' } : null;
  }
  const startMs = new Date(shiftStartAt).getTime();
  const endMs = new Date(shiftEndAt).getTime();
  if (Number.isFinite(startMs) && nowMs < startMs) {
    return { kind: 'starts_later', label: `يبدأ ${formatCairoClock(shiftStartAt)}` };
  }
  if (Number.isFinite(endMs) && nowMs >= endMs) {
    return { kind: 'day_over', label: 'مواعيد النهارده خلصت' };
  }
  const current = timeline.find((t) => {
    if (t.isBlockingAvailability === false) return false;
    const st = String(t.actualStatus ?? t.status ?? '').toLowerCase();
    if (DONE.has(st)) return false;
    const s = new Date(t.startTime).getTime();
    const e = new Date(t.endTime).getTime();
    return s <= nowMs && nowMs < e;
  });
  if (current) return { kind: 'busy_until', label: `مشغول لحد ${formatCairoClock(current.endTime)}` };
  return { kind: 'free_now', label: 'متاح الآن' };
}
