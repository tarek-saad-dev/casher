// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AppointmentsPanel } from '@/components/operations/AppointmentsPanel';

const DATE = '2026-12-28';
const branch3 = {
  branchId: 3,
  branchName: 'كامب سيزر',
  active: true,
  team: [
    { empId: 5, empName: 'أحمد', plan: { isWorking: true, windows: [{ start: '12:00', end: '22:00', endDayOffset: 0 }], reasonCode: null }, changes: [] },
    { empId: 6, empName: 'محمود', plan: { isWorking: false, windows: [], reasonCode: 'DAY_CLOSED_BY_ADJUSTMENT' },
      changes: [{ changeId: 9, kind: 'mark_out', labelAr: 'مش جاي: تعبان', affectedCount: 0, createdAt: null, undoneAt: null }] },
  ],
  branchChanges: [],
};
const day: { ok: true; canManage: boolean; activeBranchId: number; date: string; branches: Array<typeof branch3> } = {
  ok: true,
  canManage: true,
  activeBranchId: 3,
  date: DATE,
  branches: [branch3],
};
const branch1 = {
  branchId: 1,
  branchName: 'جليم',
  active: false,
  team: [
    { empId: 8, empName: 'كريم', plan: { isWorking: true, windows: [{ start: '16:00', end: '02:00', endDayOffset: 1 }], reasonCode: null }, changes: [] },
    { empId: 5, empName: 'أحمد', plan: { isWorking: true, windows: [{ start: '23:00', end: '02:00', endDayOffset: 1 }], reasonCode: null }, changes: [] },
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
    fireEvent.click(screen.getByText('انقل لفرع تاني'));
    expect(onTransfer).toHaveBeenCalledWith(expect.objectContaining({ empId: 5, fromBranchId: 3, fromBranchName: 'كامب سيزر' }));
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

  it('shows both branches on one screen, and changes the other branch without switching', async () => {
    day.branches = [branch3, branch1];
    const calls = mockFetch();
    const onTransfer = vi.fn();
    const onOpenAffected = vi.fn();
    render(<AppointmentsPanel open date={DATE} dateLabel="الاتنين" onClose={() => {}} onTransfer={onTransfer} onOpenAffected={onOpenAffected} onChanged={() => {}} />);
    expect(await screen.findByText('كريم')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'جليم' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'كامب سيزر' })).toBeTruthy();
    expect(calls[0].url).toContain('scope=all');
    // أحمد works at both branches today.
    expect(screen.getAllByText('في الفرعين النهارده').length).toBe(2);
    // One tap moves a barber to the other branch.
    fireEvent.click(screen.getByLabelText('انقل كريم لـ كامب سيزر'));
    expect(onTransfer).toHaveBeenCalledWith(expect.objectContaining({ empId: 8, fromBranchId: 1, fromBranchName: 'جليم' }));
    fireEvent.click(screen.getByText('انقل حلاق من فرع لفرع'));
    expect(onTransfer).toHaveBeenLastCalledWith(null);
    // A change at Gleem goes to Gleem.
    fireEvent.click(screen.getByText('كريم'));
    fireEvent.click(screen.getByText('هيتأخر'));
    fireEvent.change(document.querySelector('input[type="time"]') as HTMLInputElement, { target: { value: '17:00' } });
    fireEvent.click(screen.getByText('شوف هيغيّر إيه'));
    await screen.findByText('أكّد');
    expect(calls.find((c) => c.body?.action === 'preview')?.body).toMatchObject({ branchId: 1, command: { kind: 'late_start', empId: 8 } });
    fireEvent.click(screen.getByText('أكّد'));
    await waitFor(() => expect(calls.find((c) => c.body?.action === 'apply')?.body?.branchId).toBe(1));
    fireEvent.click(await screen.findByText('افتح الحجز اللي محتاج إجراء'));
    expect(onOpenAffected).toHaveBeenCalledWith(1);
    day.branches = [branch3];
  });

  it('the branch row of each branch changes that branch', async () => {
    day.branches = [branch3, branch1];
    const calls = mockFetch();
    render(<AppointmentsPanel open date={DATE} dateLabel="الاتنين" onClose={() => {}} onTransfer={() => {}} onOpenAffected={() => {}} onChanged={() => {}} />);
    fireEvent.click(await screen.findByText('جليم في اليوم ده: مقفول أو ساعات مختلفة'));
    fireEvent.click(screen.getByText('مقفول اليوم كله'));
    fireEvent.click(screen.getByText('شوف هيغيّر إيه'));
    await screen.findByText('أكّد');
    expect(calls.find((c) => c.body?.action === 'preview')?.body).toMatchObject({ branchId: 1, command: { kind: 'branch_day', closed: true } });
    day.branches = [branch3];
  });

  it('«يومه بين الفرعين»: hours here and hours at the other branch, sent to this branch', async () => {
    day.branches = [branch3, branch1];
    const calls = mockFetch();
    render(<AppointmentsPanel open date={DATE} dateLabel="الاتنين" onClose={() => {}} onTransfer={() => {}} onOpenAffected={() => {}} onChanged={() => {}} />);
    fireEvent.click(await screen.findByText('كريم'));
    fireEvent.click(screen.getByText('يومه بين الفرعين'));
    expect(screen.getByText('يومه في جليم')).toBeTruthy();
    const times = document.querySelectorAll('input[type="time"]') as NodeListOf<HTMLInputElement>;
    expect(times[0].value).toBe('16:00');
    expect(times[1].value).toBe('02:00');
    fireEvent.change(times[2], { target: { value: '18:00' } });
    fireEvent.change(times[3], { target: { value: '23:00' } });
    fireEvent.click(screen.getByText('شوف هيغيّر إيه'));
    await screen.findByText('أكّد');
    expect(calls.find((c) => c.body?.action === 'preview')?.body).toMatchObject({
      branchId: 1,
      command: { kind: 'split_day', empId: 8, toBranchId: 3, home: { start: '16:00', end: '02:00' }, away: { start: '18:00', end: '23:00' } },
    });
    day.branches = [branch3];
  });

  it('one branch only: no «يومه بين الفرعين»', async () => {
    mockFetch();
    render(<AppointmentsPanel open date={DATE} dateLabel="الاتنين" onClose={() => {}} onTransfer={() => {}} onOpenAffected={() => {}} onChanged={() => {}} />);
    fireEvent.click(await screen.findByText('أحمد'));
    expect(screen.queryByText('يومه بين الفرعين')).toBeNull();
  });
});
