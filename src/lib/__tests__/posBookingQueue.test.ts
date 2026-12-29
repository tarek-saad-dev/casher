import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  bookingStartMinutes,
  cairoDateIso,
  cairoWallClockMinutes,
  handoffServicesFromBooking,
  inQueueWindow,
  isPackageBookingNote,
  isQueueOpenStatus,
  posBookingQueueEnabled,
  preferredPaymentMethod,
  queueTiming,
  sortQueue,
  sqlDateIso,
  sqlTimeHHMM,
} from '@/lib/booking/posBookingQueueShared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BookingQueueButton, queueTimeLabel } from '@/components/pos/BookingQueueInbox';
import type { PosBookingQueueItem } from '@/lib/booking/posBookingQueueShared';

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8');

describe('POS bookings queue helpers', () => {
  it('is off unless the switch says true', () => {
    expect(posBookingQueueEnabled({} as unknown as NodeJS.ProcessEnv)).toBe(false);
    expect(posBookingQueueEnabled({ POS_BOOKING_QUEUE_ENABLED: '1' } as unknown as NodeJS.ProcessEnv)).toBe(false);
    expect(posBookingQueueEnabled({ POS_BOOKING_QUEUE_ENABLED: 'true' } as unknown as NodeJS.ProcessEnv)).toBe(true);
  });

  it('reads the salon clock in Cairo, across midnight', () => {
    // 2026-12-25 22:30 UTC = 2026-12-26 00:30 in Cairo (UTC+2).
    const now = new Date('2026-12-25T22:30:00Z');
    expect(cairoDateIso(now)).toBe('2026-12-26');
    expect(cairoDateIso(now, -1)).toBe('2026-12-25');
    expect(cairoWallClockMinutes(now)).toBe(bookingStartMinutes('2026-12-26', '00:30'));
    // A 23:45 booking from the evening before started 45 minutes ago.
    expect(bookingStartMinutes('2026-12-25', '23:45')! - cairoWallClockMinutes(now)).toBe(-45);
  });

  it('reads mssql DATE and TIME values as wall clock', () => {
    expect(sqlDateIso(new Date('2026-12-26T00:00:00Z'))).toBe('2026-12-26');
    expect(sqlTimeHHMM(new Date('1970-01-01T09:05:00Z'))).toBe('09:05');
    expect(sqlTimeHHMM('7:30:00')).toBe('07:30');
    expect(bookingStartMinutes('bad', '09:00')).toBeNull();
  });

  it('keeps only bookings that can still be charged', () => {
    for (const s of ['pending', 'confirmed', 'arrived', 'queued', 'in_service', 'Confirmed', '', null]) {
      expect(isQueueOpenStatus(s)).toBe(true);
    }
    for (const s of ['completed', 'cancelled', 'no_show', 'rescheduled']) {
      expect(isQueueOpenStatus(s)).toBe(false);
    }
  });

  it('splits ready and upcoming, and puts the most recent ready booking first', () => {
    expect(queueTiming(-30)).toBe('ready');
    expect(queueTiming(15)).toBe('ready');
    expect(queueTiming(16)).toBe('upcoming');
    expect(inQueueWindow(-6 * 60)).toBe(true);
    expect(inQueueWindow(-6 * 60 - 1)).toBe(false);
    expect(inQueueWindow(4 * 60 + 1)).toBe(false);
    const list = [
      { bookingId: 1, minutesFromNow: -90, timing: 'ready' as const },
      { bookingId: 2, minutesFromNow: 60, timing: 'upcoming' as const },
      { bookingId: 3, minutesFromNow: -10, timing: 'ready' as const },
      { bookingId: 4, minutesFromNow: 30, timing: 'upcoming' as const },
    ];
    expect(sortQueue(list).map((i) => i.bookingId)).toEqual([3, 1, 4, 2]);
  });

  it('spots package bookings by their notes', () => {
    expect(isPackageBookingNote('[groomPackage] packageId=3;packagePrice=1500;addons=-;required=1,2;total=1500')).toBe(true);
    expect(isPackageBookingNote('[package] packageId=12;')).toBe(true);
    expect(isPackageBookingNote('عايز فيد قصير')).toBe(false);
    expect(isPackageBookingNote(null)).toBe(false);
  });

  it('turns every booked service into handoff lines', () => {
    expect(handoffServicesFromBooking([
      { ProID: 10, Qty: 1 }, { ProID: 11, Qty: 1 }, { ProID: 10, Qty: 1 }, { ProID: null, Qty: 1 },
    ])).toEqual([
      { proId: 10, qty: 2, source: 'booked' },
      { proId: 11, qty: 1, source: 'booked' },
    ]);
    expect(handoffServicesFromBooking([{ ProID: 10, Qty: 1.5 }])).toBeNull();
    expect(handoffServicesFromBooking([])).toEqual([]);
  });

  it('takes the payment method of the last paid visit', () => {
    expect(preferredPaymentMethod([
      { PaymentMethodID: 1, GrandTotal: 0 },
      { PaymentMethodID: 3, GrandTotal: 250 },
      { PaymentMethodID: 1, GrandTotal: 180 },
    ])).toBe(3);
    expect(preferredPaymentMethod([{ PaymentMethodID: null, GrandTotal: 200 }])).toBeNull();
    expect(preferredPaymentMethod([])).toBeNull();
  });

  it('labels time in plain Egyptian Arabic', () => {
    expect(queueTimeLabel(10)).toBe('كمان 10 د');
    expect(queueTimeLabel(0)).toBe('دلوقتي');
    expect(queueTimeLabel(-20)).toBe('بدأ من 20 د');
    expect(queueTimeLabel(-75)).toBe('بدأ من 1 س 15 د');
  });
});

describe('POS bookings queue contracts', () => {
  const lib = read('src/lib/booking/posBookingQueue.ts');
  const list = read('src/app/api/pos/booking-queue/route.ts');
  const open = read('src/app/api/pos/booking-queue/[bookingId]/open/route.ts');

  it('is scoped to the open-shift branch and the POS page permission', () => {
    for (const src of [list, open]) {
      expect(src).toContain("requirePageAccess('/income/pos')");
      expect(src).toContain('resolveBranchDayAndShiftForWrite');
      expect(src).toContain('posBookingQueueEnabled()');
    }
    expect(lib).toContain('WHERE b.BookingID = @bookingId AND b.BranchID = @branchId');
    expect(lib).toContain('WHERE b.BranchID = @branchId');
  });

  it('never writes a sale, payment or price; only a pending handoff row', () => {
    expect(lib).not.toMatch(/INSERT INTO dbo\.TblinvServ/);
    expect(lib).not.toMatch(/UPDATE dbo\.(Bookings|TblinvServ|TblClient)/);
    expect(lib).toContain('insertCurrentBookingHandoff({');
    expect(lib).toContain('queueClientId:booking.ClientID');
    const writer=read('src/lib/booking/cashierHandoff.ts').split('export async function insertCurrentBookingHandoff')[1].split('export type BarberHandoffInboxItem')[0];
    expect(writer).toContain('INSERT dbo.TblBookingCashierHandoff(BookingID,BranchID,EmpID,TenantId,Status,PayloadJson)');
    expect(writer).toContain("N'pending',@payload");
    expect(writer).toContain('WITH (UPDLOCK,HOLDLOCK)');
    expect(writer).toContain("b.Status NOT IN(N'cancelled',N'no_show')");
    expect(writer).not.toMatch(/INSERT(?: INTO)? dbo\.TblinvServ|UPDATE dbo\.(Bookings|TblinvServ|TblClient)/);
    expect(open).not.toContain('createSale');
  });

  it('skips charged, converted and transfer-pending bookings', () => {
    expect(lib).toContain('b.ConvertedInvID IS NULL');
    expect(lib).toContain("hc.Status = N'charged'");
    expect(lib).toContain('ih.invDate >= b.BookingDate AND ih.invDate <= DATEADD(DAY, 1, b.BookingDate)');
    expect(lib).toContain("error: 'paid_already'");
    expect(lib).toContain("error: 'package'");
    expect(lib).toContain("error: 'already_charged'");
    expect(lib).toContain("error: 'pending_transfer'");
  });

  it('opens through the same claim and discounts as the barber inbox', () => {
    expect(open).toContain('claimHandoffForPos');
    expect(open).toContain('bookingDiscountsForClaim');
    expect(read('src/app/api/pos/barber-handoffs/[id]/claim/route.ts')).toContain('bookingDiscountsForClaim');
  });
});

describe('POS new-booking bell', () => {
  it('rings only for bookings newer than any seen, never on the first load', async () => {
    const { newBookingIds, posBookingAlertSoundEnabled } = await import('@/lib/booking/posBookingQueueShared');
    const first = newBookingIds([{ bookingId: 10 }, { bookingId: 12 }], null);
    expect(first).toEqual({ fresh: [], nextMax: 12 });
    const later = newBookingIds([{ bookingId: 10 }, { bookingId: 12 }, { bookingId: 15 }], first.nextMax);
    expect(later).toEqual({ fresh: [15], nextMax: 15 });
    // A booking charged and gone, or an older one entering the window, rings nothing.
    expect(newBookingIds([{ bookingId: 11 }], 15)).toEqual({ fresh: [], nextMax: 15 });
    expect(newBookingIds([], 15)).toEqual({ fresh: [], nextMax: 15 });
    expect(newBookingIds([], null)).toEqual({ fresh: [], nextMax: null });
    expect(posBookingAlertSoundEnabled({} as NodeJS.ProcessEnv)).toBe(true);
    expect(posBookingAlertSoundEnabled({ POS_BOOKING_ALERT_SOUND_ENABLED: 'false' } as unknown as NodeJS.ProcessEnv)).toBe(false);
  });
  it('the queue answer says whether the bell is on, and the strip has a mute button', () => {
    const route = fs.readFileSync(path.join(process.cwd(), 'src/app/api/pos/booking-queue/route.ts'), 'utf8');
    expect(route).toContain('alertSound: posBookingAlertSoundEnabled()');
    const strip = fs.readFileSync(path.join(process.cwd(), 'src/components/pos/BookingQueueInbox.tsx'), 'utf8');
    expect(strip).toContain('data-testid="pos-booking-bell"');
    expect(strip).toContain('ringPosBell()');
  });
});

describe('POS bookings queue placement (owner request 2026-12-29: out of the top of the page)', () => {
  const item = (bookingId: number, timing: 'ready' | 'upcoming') => ({ bookingId, timing } as PosBookingQueueItem);
  const button = (queue: { visible: boolean; items: PosBookingQueueItem[]; hasNew: boolean }) =>
    renderToStaticMarkup(createElement(BookingQueueButton, { queue, onClick: () => {} }));

  it('the button is hidden when the switch is off or nothing is around now', () => {
    expect(button({ visible: false, items: [item(1, 'ready')], hasNew: false })).toBe('');
    expect(button({ visible: true, items: [], hasNew: false })).toBe('');
  });

  it('the button shows the ready count, or the coming count when nothing is ready', () => {
    const ready = button({ visible: true, items: [item(1, 'ready'), item(2, 'ready'), item(3, 'upcoming')], hasNew: true });
    expect(ready).toContain('حجوزات جاهزة للحساب: 2');
    expect(ready).toContain('animate-ping');
    const coming = button({ visible: true, items: [item(3, 'upcoming')], hasNew: false });
    expect(coming).toContain('1 جاية');
    expect(coming).not.toContain('animate-ping');
  });

  it('the POS page has no bookings band on top: one queue, a button in each layout, one side panel', () => {
    const page = read('src/app/income/pos/page.tsx');
    expect(page).not.toContain('BookingQueueStrip');
    expect(page.match(/useBookingQueue\(/g)?.length).toBe(1);
    expect(page.match(/<BookingQueueButton /g)?.length).toBe(2);
    expect(page.match(/<BookingQueueSheet/g)?.length).toBe(1);
  });
});
