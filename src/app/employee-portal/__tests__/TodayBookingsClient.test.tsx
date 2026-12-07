// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MaskedPortalBooking } from '@/lib/employee-portal/bookingPrivacy';
import TodayBookingsClient from '../bookings/today-bookings-client';

vi.mock('../bookings/booking-handoff-sheet', () => ({
  default: ({ booking, onSent }: { booking: MaskedPortalBooking; onSent: () => void }) =>
    <div><span>تفاصيل {booking.firstName}</span><button type="button" onClick={onSent}>تم الإجراء</button></div>,
}));

const booking: MaskedPortalBooking = {
  bookingId: 12, firstName: 'Test client', startTime: '10:00', endTime: '10:30',
  status: 'confirmed', branchName: 'جليم', serviceNames: ['حلاقة'],
  handoffStatus: 'none', staffPhase: 'scheduled',
};
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const refresh = () => fireEvent.click(screen.getByRole('button', { name: 'تحديث الحجوزات' }));
const card = () => screen.getByRole('button', { name: /Test client/ }) as HTMLButtonElement;
function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('CUT STAFF booking list refresh', () => {
  it('retains confirmed data on failed refresh, disables new actions, and recovers with retry', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ error: 'offline' }, 503))
      .mockResolvedValueOnce(response({ bookings: [{ ...booking, staffPhase: 'in_service' }] }));
    vi.stubGlobal('fetch', fetcher);
    render(<TodayBookingsClient initialBookings={[booking]} statusLabels={{ confirmed: 'مؤكد' }} />);
    expect(card().disabled).toBe(false);
    refresh();
    await screen.findByRole('alert');
    expect(card().disabled).toBe(true);
    expect(screen.queryByText('لا توجد حجوزات اليوم')).toBeNull();
    refresh();
    await screen.findByText('جارٍ تنفيذ الخدمة');
    expect(card().disabled).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('distinguishes invalid and empty responses and clears restricted data on expired session', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ bookings: 'invalid' }))
      .mockResolvedValueOnce(response({ bookings: [] }))
      .mockResolvedValueOnce(response({ bookings: [booking] }))
      .mockResolvedValueOnce(response({ error: 'unauthorized' }, 401));
    vi.stubGlobal('fetch', fetcher);
    render(<TodayBookingsClient initialBookings={[booking]} statusLabels={{}} />);
    refresh();
    await screen.findByRole('alert');
    expect(card()).toBeTruthy();
    refresh();
    await screen.findByText('لا توجد حجوزات اليوم');
    refresh();
    await screen.findByRole('button', { name: /Test client/ });
    fireEvent.click(card());
    expect(screen.getByText('تفاصيل Test client')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'تم الإجراء' }));
    await screen.findByText(/الجلسة غير متاحة/);
    expect(screen.queryByText('Test client')).toBeNull();
    expect(screen.queryByText('تفاصيل Test client')).toBeNull();
    expect(screen.queryByText('لا توجد حجوزات اليوم')).toBeNull();
  });

  it('ignores an obsolete list response when a service action triggers a newer refresh', async () => {
    const old = deferred(), current = deferred();
    const fetcher = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    vi.stubGlobal('fetch', fetcher);
    render(<TodayBookingsClient initialBookings={[booking]} statusLabels={{}} />);
    fireEvent.click(card());
    refresh();
    fireEvent.click(screen.getByRole('button', { name: 'تم الإجراء' }));
    expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
    await act(async () => { current.resolve(response({ bookings: [{ ...booking, staffPhase: 'finished', handoffStatus: 'pending' }] })); });
    await act(async () => { old.resolve(response({ bookings: [booking] })); });
    expect(screen.getByText('انتهت الخدمة')).toBeTruthy();
    expect(screen.getByText('جاهز للكاشير')).toBeTruthy();
    expect(screen.queryByText('لم يبدأ')).toBeNull();
  });

  it('does not poll hidden tabs and resumes once when visible', async () => {
    vi.useFakeTimers();
    let visibility: DocumentVisibilityState = 'hidden';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    const fetcher = vi.fn().mockResolvedValue(response({ bookings: [booking] }));
    vi.stubGlobal('fetch', fetcher);
    const view = render(<TodayBookingsClient initialBookings={[booking]} statusLabels={{}} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
    expect(fetcher).not.toHaveBeenCalled();
    visibility = 'visible';
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(fetcher).toHaveBeenCalledTimes(1);
    view.unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
