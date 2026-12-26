// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const service = { ProID: 41, ProName: 'حلاقة شعر', SPrice: 200, DurationMinutes: 30 };
vi.mock('@/hooks/useSession', () => ({ useSession: () => ({ user: { ActiveBranchCode: 'CAMP_CAESAR' }, activeBranch: null }) }));
vi.mock('@/lib/operations/useOpsQueueCatalog', () => ({
  useOpsQueueCatalog: () => ({ services: [service], loading: false, source: 'bootstrap' }),
}));
vi.mock('@/components/operations/OpsServicePicker', () => ({
  OpsServicePicker: ({ onSelectMain }: { onSelectMain: (id: number) => void }) =>
    <button type="button" onClick={() => onSelectMain(41)}>اختيار خدمة تجريبية</button>,
}));
vi.mock('@/components/operations/useOpsModalChrome', () => ({
  useOpsModalChrome: () => ({ dialogRef: { current: null } }),
}));
vi.mock('@/components/operations/PrintQueueTicketModal', () => ({
  PrintQueueTicketModal: ({ isOpen }: { isOpen: boolean }) => isOpen ? <div>طباعة تجريبية</div> : null,
}));
vi.mock('@/lib/operations/bookingV2/mutationSync', () => ({ notifyBookingV2QueueCreated: vi.fn() }));

import { BarberQueueWorkspaceModal } from '@/components/operations/BarberQueueWorkspaceModal';

const startAt = '2026-12-26T20:30:00.000Z';
const endAt = '2026-12-26T21:00:00.000Z';
const barber = { empId: 17, empName: 'موظف تجريبي', branchId: 3 };
const plan = { available: true, expectedStartAt: startAt, expectedEndAt: endAt, totalDurationMinutes: 30, alternatives: [] };
const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

describe('employee header queue planning stability', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('does not inject a different current-time prop each time the operations board rerenders', () => {
    const page = readFileSync(join(process.cwd(), 'src/app/operations/OperationsPageClient.tsx'), 'utf8');
    expect(page).not.toContain('requestedFrom={new Date().toISOString()}');
  });

  it('keeps the chosen service and slot stable when the parent board clock changes, and confirms once', async () => {
    const fetcher = vi.fn(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () => url.endsWith('/plan-for-barber') ? plan : { ok: true, ticketCode: 'TEST-1' },
    }));
    vi.stubGlobal('fetch', fetcher);
    const onClose = vi.fn(), onCreated = vi.fn(), onLoadingChange = vi.fn();
    const props = { open: true, barber, operationalDate: '2026-12-26', onClose, onCreated, onLoadingChange };
    const view = render(<BarberQueueWorkspaceModal {...props} requestedFrom="2026-12-26T20:00:00.000Z" />);
    fireEvent.click(screen.getByRole('button', { name: 'اختيار خدمة تجريبية' }));
    await advance(400);
    expect(fetcher).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'التالي' }));
    expect((screen.getByRole('button', { name: 'إضافة للدور' }) as HTMLButtonElement).disabled).toBe(false);

    // Board polling/loading changes rerender with a new timestamp, without changing
    // the operator's employee, date or chosen services.
    view.rerender(<BarberQueueWorkspaceModal {...props} requestedFrom="2026-12-26T20:00:01.000Z" />);
    await advance(800);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const confirm = screen.getByRole('button', { name: 'إضافة للدور' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await advance(1);
    expect(fetcher.mock.calls.map(call => call[0])).toEqual([
      '/api/operations/queue/plan-for-barber', '/api/operations/queue/create',
    ]);
    expect(onCreated).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[1][0]).toBe('/api/operations/queue/create');
    expect(screen.getByText('طباعة تجريبية')).toBeTruthy();
  });
});
