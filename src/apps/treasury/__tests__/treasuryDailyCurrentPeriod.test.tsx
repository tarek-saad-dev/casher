// @vitest-environment happy-dom
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import TreasuryDailyView from '@/components/treasury/TreasuryDailyView';
import type { TreasurySummary, TreasuryMovementsResponse } from '@/lib/types/treasury';

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock('@/hooks/useSession', () => ({ useSession: () => ({ user: { ActiveBranchID: 1 }, shift: null, refresh: vi.fn() }) }));
vi.mock('@/components/shared/PageHeader', () => ({ default: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock('@/components/treasury/TreasuryFiltersBar', () => ({
  default: ({ onFilterChange }: { onFilterChange: (filters: { newDay: string | null; dateFrom: string | null; dateTo: string | null; shiftMoveId: null; userId: null }) => void }) => (
    <><button onClick={() => onFilterChange({ newDay: '2026-12-06', dateFrom: null, dateTo: null, shiftMoveId: null, userId: null })}>Change day</button>
    <button onClick={() => onFilterChange({ newDay: null, dateFrom: '2026-12-07', dateTo: '2026-12-01', shiftMoveId: null, userId: null })}>Invalid range</button></>
  ),
}));
vi.mock('@/components/treasury/TreasuryKpiCards', () => ({ default: ({ summary }: { summary: TreasurySummary }) => <div>Summary {summary.grandNet}</div> }));
vi.mock('@/components/treasury/TreasuryHoldBreakdown', () => ({ default: () => null }));
vi.mock('@/components/treasury/PaymentMethodBreakdownTable', () => ({ default: () => null }));
vi.mock('@/components/reports/FinancialClassificationPanel', () => ({ default: () => null }));
vi.mock('@/components/treasury/TreasuryMovementsTable', () => ({
  default: ({ movements, loading }: TreasuryMovementsResponse & { loading?: boolean }) => <div>{loading ? 'Loading movements' : movements.map(movement => movement.notes).join(',')}</div>,
}));
vi.mock('@/components/treasury/TreasuryClosePanel', () => ({ default: () => null }));
vi.mock('@/components/treasury/ShiftCloseReconPanel', () => ({ default: () => null }));
vi.mock('@/components/treasury/PaymentMethodDetailsModal', () => ({ default: () => null }));
vi.mock('@/components/treasury/PaymentTransferModal', () => ({ default: () => null }));
vi.mock('@/components/treasury/PastDateTransferModal', () => ({ default: () => null }));
vi.mock('@/components/treasury/PastDateIncomeModal', () => ({ default: () => null }));
vi.mock('@/components/treasury/PastDateExpenseModal', () => ({ default: () => null }));

function response(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status });
}
function summary(amount: number) {
  return response({ summary: { grandNet: amount }, paymentMethods: [] });
}
function movements(note: string) {
  return response({ movements: [{ notes: note }], pagination: { page: 1, pageSize: 50, total: 1, totalPages: 1 } });
}
function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}
const currentDay = () => response({ currentDay: { newDay: '2026-12-05' }, currentShift: null });

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('daily treasury current filter data', () => {
  it('fetches movements once per selection and ignores obsolete summary and movement responses', async () => {
    const oldSummary = deferred(), oldMovements = deferred(), newSummary = deferred(), newMovements = deferred();
    const fetchMock = vi.fn((url: string, _options?: RequestInit) => {
      if (url === '/api/treasury/current') return Promise.resolve(currentDay());
      const older = url.includes('2026-12-05');
      return url.includes('daily-summary') ? (older ? oldSummary.promise : newSummary.promise) : (older ? oldMovements.promise : newMovements.promise);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<TreasuryDailyView />);
    await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => url.includes('/movements?'))).toHaveLength(1));
    fireEvent.click(screen.getByText('Change day'));
    await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => url.includes('/movements?'))).toHaveLength(2));
    const obsolete = fetchMock.mock.calls.filter(([url]) => url.includes('2026-12-05'));
    expect(obsolete).toHaveLength(2);
    expect(obsolete.every(([, options]) => options?.signal?.aborted)).toBe(true);
    await act(async () => { newSummary.resolve(summary(456)); newMovements.resolve(movements('Current movement')); });
    await screen.findByText('Summary 456');
    await screen.findByText('Current movement');
    await act(async () => { oldSummary.resolve(summary(123)); oldMovements.resolve(movements('Old movement')); });
    expect(screen.queryByText('Summary 123')).toBeNull();
    expect(screen.queryByText('Old movement')).toBeNull();
    expect(screen.getByText('Summary 456')).toBeTruthy();
  });

  it('reports movement errors separately and retries without reloading the summary', async () => {
    let calls = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/treasury/current') return currentDay();
      if (url.includes('daily-summary')) return summary(456);
      return ++calls === 1 ? response({ error: 'Movement error' }, 500) : movements('Recovered movement');
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<TreasuryDailyView />);
    await screen.findByText('Movement error');
    expect(screen.getByText('Summary 456')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'إعادة تحميل الحركات' }));
    await screen.findByText('Recovered movement');
    expect(fetchMock.mock.calls.filter(([url]) => url.includes('daily-summary'))).toHaveLength(1);
    expect(calls).toBe(2);
  });

  it('does not overwrite a manual day selected before the current-day lookup finishes', async () => {
    const boot = deferred();
    const fetchMock = vi.fn((url: string) => {
      if (url === '/api/treasury/current') return boot.promise;
      return Promise.resolve(url.includes('daily-summary') ? summary(456) : movements('Selected movement'));
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<TreasuryDailyView />);
    fireEvent.click(screen.getByText('Change day'));
    await screen.findByText('Summary 456');
    await act(async () => { boot.resolve(currentDay()); });
    expect(fetchMock.mock.calls.filter(([url]) => url.includes('2026-12-05'))).toHaveLength(0);
    expect(fetchMock.mock.calls.filter(([url]) => url.includes('daily-summary'))).toHaveLength(1);
    expect(screen.getByText('Summary 456')).toBeTruthy();
  });

  it('does not request financial results for a reversed date range', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/treasury/current') return currentDay();
      return url.includes('daily-summary') ? summary(456) : movements('Existing movement');
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<TreasuryDailyView />);
    await screen.findByText('Summary 456');
    fireEvent.click(screen.getByText('Invalid range'));
    expect(screen.getByText('تاريخ البداية يجب أن يسبق تاريخ النهاية أو يساويه.')).toBeTruthy();
    expect(screen.queryByText('Summary 456')).toBeNull();
    expect(fetchMock.mock.calls.filter(([url]) => url.includes('dateFrom='))).toHaveLength(0);
  });
});
