// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import BookingHandoffSheet from '../bookings/booking-handoff-sheet';
import type { MaskedPortalBooking } from '@/lib/employee-portal/bookingPrivacy';

const booking: MaskedPortalBooking = {
  bookingId: 12, firstName: 'Test', startTime: '10:00', endTime: '10:30',
  branchName: 'Branch', status: 'confirmed', serviceNames: ['Hair cut'],
  handoffStatus: 'none', staffPhase: 'scheduled',
};
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
function detail(overrides: Record<string, unknown> = {}) {
  return response({ booking: { ...booking, canSend: true, readOnly: false,
    services: [{ proId: 2, name: 'Hair cut', qty: 1, source: 'booked' }], ...overrides } });
}
function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}
const props = () => ({ booking, open: true, onClose: vi.fn(), onSent: vi.fn() });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('staff booking details and service actions', () => {
  it('blocks actions before verified detail and recovers from failed read', async () => {
    const pending = deferred();
    const fetcher = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValueOnce(detail());
    vi.stubGlobal('fetch', fetcher);
    render(<BookingHandoffSheet {...props()} />);
    expect(screen.queryByRole('button', { name: 'تأكيد وصول العميل' })).toBeNull();
    await act(async () => { pending.resolve(response({ error: 'offline' }, 503)); });
    await screen.findByText('تعذر تحميل تفاصيل الحجز');
    expect(screen.queryByRole('button', { name: 'إضافة خدمة' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'إعادة تحميل التفاصيل' }));
    await screen.findByRole('button', { name: 'تأكيد وصول العميل' });
    expect(fetcher.mock.calls).toHaveLength(2);
  });

  it('rejects mismatched booking identity and ignores superseded detail reads', async () => {
    const old = deferred(), current = deferred();
    const fetcher = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    vi.stubGlobal('fetch', fetcher);
    const p = props();
    const view = render(<BookingHandoffSheet {...p} />);
    view.rerender(<BookingHandoffSheet {...p} booking={{ ...booking, bookingId: 13 }} />);
    expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
    await act(async () => { current.resolve(detail({ bookingId: 99 })); });
    await screen.findByText('تعذر التحقق من تفاصيل الحجز المحدد');
    await act(async () => { old.resolve(detail()); });
    expect(screen.queryByRole('button', { name: 'تأكيد وصول العميل' })).toBeNull();
  });

  it('serializes phase changes and verifies the returned phase before advancing', async () => {
    const pending = deferred();
    const fetcher = vi.fn().mockResolvedValueOnce(detail()).mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(detail({ staffPhase: 'arrived' }));
    vi.stubGlobal('fetch', fetcher);
    const p = props();
    render(<BookingHandoffSheet {...p} />);
    const arrive = await screen.findByRole('button', { name: 'تأكيد وصول العميل' });
    await act(async () => { fireEvent.click(arrive); fireEvent.click(arrive); });
    expect(fetcher.mock.calls.filter(([, opts]) => opts?.method === 'POST')).toHaveLength(1);
    expect((screen.getByRole('button', { name: 'إضافة خدمة' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'رجوع' }));
    expect(p.onClose).not.toHaveBeenCalled();
    await act(async () => { pending.resolve(response({ ok: true, phase: 'arrived' })); });
    await screen.findByRole('button', { name: 'بدء الخدمة' });
    expect(p.onSent).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ action: 'arrive' });
  });

  it('requires finished service and confirmation before handoff, then keeps sent distinct from paid', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(detail({ staffPhase: 'finished' }))
      .mockResolvedValueOnce(response({ ok: true, handoffId: 1, updated: false }));
    vi.stubGlobal('fetch', fetcher);
    const p = props();
    render(<BookingHandoffSheet {...p} />);
    fireEvent.click(await screen.findByRole('button', { name: 'مراجعة وإرسال للكاشير' }));
    expect(screen.getByText('Hair cut ×1')).toBeTruthy();
    expect(screen.getByText('الإرسال لا يعني تحصيل المبلغ. الكاشير يكمل العملية.')).toBeTruthy();
    expect(fetcher.mock.calls).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'تأكيد الإرسال' }));
    await screen.findByText('اتبعت للكاشير — في انتظار التحصيل');
    expect(p.onSent).toHaveBeenCalledTimes(1);
    expect(p.onClose).not.toHaveBeenCalled();
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ services: [{ proId: 2, qty: 1, source: 'booked' }] });
    expect(screen.getByRole('button', { name: 'تحديث الإرسال' })).toBeTruthy();
  });
});
