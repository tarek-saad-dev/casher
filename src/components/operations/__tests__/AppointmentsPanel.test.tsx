// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AppointmentsPanel } from '@/components/operations/AppointmentsPanel';

const DATE = '2026-12-28';
const day = {
  ok: true,
  canManage: true,
  branchId: 3,
  date: DATE,
  team: [
    { empId: 5, empName: 'أحمد', plan: { isWorking: true, windows: [{ start: '12:00', end: '22:00', endDayOffset: 0 }], reasonCode: null }, changes: [] },
    { empId: 6, empName: 'محمود', plan: { isWorking: false, windows: [], reasonCode: 'DAY_CLOSED_BY_ADJUSTMENT' },
      changes: [{ changeId: 9, kind: 'mark_out', labelAr: 'مش جاي: تعبان', affectedCount: 0, createdAt: null, undoneAt: null }] },
  ],
  branchChanges: [],
};
const preview = {
  labelAr: 'هيتأخر',
  employees: [{
    empId: 5, empName: 'أحمد',
    before: { isWorking: true, windows: [{ start: '12:00', end: '22:00', endDayOffset: 0 }], reasonCode: null },
    after: { isWorking: true, windows: [{ start: '14:00', end: '22:00', endDayOffset: 0 }], reasonCode: null },
  }],
  affected: [{ kind: 'booking', id: 1, code: 'B1', empName: 'أحمد', startIso: '2026-12-28T11:00:00Z', customerName: 'كريم', inService: false }],
  previewToken: 'tok',
};

function mockFetch() {
  const calls: Array<{ url: string; body: Record<string, unknown> | null }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    calls.push({ url, body });
    const data = !body ? day : body.action === 'preview' ? { ok: true, preview } : body.action === 'apply' ? { ok: true, markedBookings: 1 } : { ok: true };
    return { ok: true, json: async () => data } as Response;
  }));
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AppointmentsPanel', () => {
  it('shows the team with hours and the reason a barber is off', async () => {
    mockFetch();
    render(<AppointmentsPanel open date={DATE} dateLabel="الاتنين" onClose={() => {}} onTransfer={() => {}} onOpenAffected={() => {}} onChanged={() => {}} />);
    expect(await screen.findByText('أحمد')).toBeTruthy();
    expect(screen.getByText('12 م لـ 10 م')).toBeTruthy();
    expect(screen.getAllByText('مش جاي: تعبان').length).toBeGreaterThan(0);
  });

  it('late start: pick barber, action, time, review the affected booking, confirm', async () => {
    const calls = mockFetch();
    const onChanged = vi.fn();
    const onOpenAffected = vi.fn();
    render(<AppointmentsPanel open date={DATE} dateLabel="الاتنين" onClose={() => {}} onTransfer={() => {}} onOpenAffected={onOpenAffected} onChanged={onChanged} />);
    fireEvent.click(await screen.findByText('أحمد'));
    fireEvent.click(screen.getByText('هيتأخر'));
    const input = document.querySelector('input[type="time"]') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '14:00' } });
    fireEvent.click(screen.getByText('شوف هيغيّر إيه'));
    expect(await screen.findByText('في حجز واحد هيتأثر')).toBeTruthy();
    expect(screen.getByText('2 م لـ 10 م')).toBeTruthy();
    const previewCall = calls.find((c) => c.body?.action === 'preview');
    expect(previewCall?.body?.command).toMatchObject({ kind: 'late_start', empId: 5, date: DATE, start: '14:00' });
    fireEvent.click(screen.getByText('أكّد'));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(calls.find((c) => c.body?.action === 'apply')?.body?.previewToken).toBe('tok');
    fireEvent.click(await screen.findByText('افتح الحجز اللي محتاج إجراء'));
    expect(onOpenAffected).toHaveBeenCalled();
  });

  it('transfer hands the barber to the transfer dialog', async () => {
    mockFetch();
    const onTransfer = vi.fn();
    render(<AppointmentsPanel open date={DATE} dateLabel="الاتنين" onClose={() => {}} onTransfer={onTransfer} onOpenAffected={() => {}} onChanged={() => {}} />);
    fireEvent.click(await screen.findByText('أحمد'));
    fireEvent.click(screen.getByText('فرع تاني'));
    expect(onTransfer).toHaveBeenCalledWith(5);
  });

  it('a missing time is caught before asking the server', async () => {
    const calls = mockFetch();
    render(<AppointmentsPanel open date={DATE} dateLabel="الاتنين" onClose={() => {}} onTransfer={() => {}} onOpenAffected={() => {}} onChanged={() => {}} />);
    fireEvent.click(await screen.findByText('أحمد'));
    fireEvent.click(screen.getByText('بريك'));
    fireEvent.click(screen.getByText('شوف هيغيّر إيه'));
    expect(await screen.findByText('اختار وقت البداية')).toBeTruthy();
    expect(calls.some((c) => c.body?.action === 'preview')).toBe(false);
  });

  it('manager sees last day and the new barber link; cashier does not', async () => {
    mockFetch();
    render(<AppointmentsPanel open date={DATE} dateLabel="الاتنين" onClose={() => {}} onTransfer={() => {}} onOpenAffected={() => {}} onChanged={() => {}} />);
    const link = (await screen.findByText('حلاق جديد في الفرع')).closest('a');
    expect(link?.getAttribute('href')).toBe('/admin/branches/3/setup/employees');
    fireEvent.click(screen.getByText('أحمد'));
    expect(screen.getByText('آخر يوم ليه')).toBeTruthy();
  });

  it('cashier: no last day, no new barber link', async () => {
    (day as { canManage: boolean }).canManage = false;
    mockFetch();
    render(<AppointmentsPanel open date={DATE} dateLabel="الاتنين" onClose={() => {}} onTransfer={() => {}} onOpenAffected={() => {}} onChanged={() => {}} />);
    fireEvent.click(await screen.findByText('أحمد'));
    expect(screen.queryByText('آخر يوم ليه')).toBeNull();
    expect(screen.queryByText('حلاق جديد في الفرع')).toBeNull();
    (day as { canManage: boolean }).canManage = true;
  });
});
