// @vitest-environment happy-dom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import TreasuryFiltersBar, { type TreasuryFilterSelection } from '@/components/treasury/TreasuryFiltersBar';

const currentDay = { id: 1, newDay: '2026-12-07', dayDate: '2026-12-07' };
const currentShift = { shiftMoveId: 7, shiftName: 'Current shift' };
const initial: TreasuryFilterSelection = { newDay: '2026-12-06', dateFrom: null, dateTo: null, shiftMoveId: 6, userId: 2 };
const dayRows = { days: [
  { newDay: '2026-12-06', dayDate: '2026-12-06', isOpen: false },
  { newDay: '2026-12-07', dayDate: '2026-12-07', isOpen: true },
] };
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}
function Harness() {
  const [value, setValue] = useState(initial);
  return <><TreasuryFiltersBar value={value} onFilterChange={setValue} currentDay={currentDay} currentShift={currentShift} /><output data-testid="selection">{JSON.stringify(value)}</output></>;
}
const selection = () => JSON.parse(screen.getByTestId('selection').textContent || '{}');
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('controlled treasury filters', () => {
  it('clears conflicting day, date and shift values and makes quick actions atomic', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('business-days')) return response(dayRows);
      if (url.includes('/users')) return response([{ UserID: 2, UserName: 'Test user' }]);
      return response({ shifts: [{ ShiftMoveID: url.includes('2026-12-06') ? 6 : 7, ShiftName: 'Shift', UserName: 'Test user' }] });
    }));
    render(<Harness />);
    const day = screen.getByLabelText('اليوم') as HTMLSelectElement;
    await waitFor(() => expect(day.disabled).toBe(false));
    expect(day.value).toBe('2026-12-06');
    fireEvent.change(day, { target: { value: '2026-12-07' } });
    expect(selection()).toEqual({ ...initial, newDay: '2026-12-07', shiftMoveId: null });
    fireEvent.change(screen.getByLabelText('من تاريخ'), { target: { value: '2026-12-01' } });
    expect(selection()).toEqual({ ...initial, newDay: null, dateFrom: '2026-12-01', shiftMoveId: null });
    fireEvent.click(screen.getByRole('button', { name: 'الوردية الحالية' }));
    expect(selection()).toEqual({ newDay: '2026-12-07', dateFrom: null, dateTo: null, shiftMoveId: 7, userId: null });
    fireEvent.click(screen.getByRole('button', { name: 'مسح الفلاتر' }));
    expect(selection()).toEqual({ newDay: null, dateFrom: null, dateTo: null, shiftMoveId: null, userId: null });
  });

  it('cancels obsolete shift options and never shows them under another day', async () => {
    const first = deferred(), second = deferred();
    const fetchMock = vi.fn((url: string, _options?: RequestInit) => {
      if (url.includes('business-days')) return Promise.resolve(response(dayRows));
      if (url.includes('/users')) return Promise.resolve(response([]));
      return url.includes('2026-12-06') ? first.promise : second.promise;
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<Harness />);
    const day = screen.getByLabelText('اليوم') as HTMLSelectElement;
    await waitFor(() => expect(day.disabled).toBe(false));
    fireEvent.change(day, { target: { value: '2026-12-07' } });
    expect(fetchMock.mock.calls.find(([url]) => url.includes('shifts?newDay=2026-12-06'))?.[1]?.signal?.aborted).toBe(true);
    await act(async () => { second.resolve(response({ shifts: [{ ShiftMoveID: 7, ShiftName: 'New shift', UserName: 'New user' }] })); });
    await screen.findByRole('option', { name: 'New shift - New user' });
    await act(async () => { first.resolve(response({ shifts: [{ ShiftMoveID: 6, ShiftName: 'Old shift', UserName: 'Old user' }] })); });
    expect(screen.queryByRole('option', { name: 'Old shift - Old user' })).toBeNull();
  });
});
