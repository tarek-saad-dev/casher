// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import TreasuryHoldBreakdown from '@/components/treasury/TreasuryHoldBreakdown';

function filters(day: string) {
  return { newDay: day, dateFrom: null, dateTo: null, shiftMoveId: null, userId: null };
}
function response(amount: number) {
  return new Response(JSON.stringify({
    treasuryTotal: amount, employeeEntitlements: 10,
    employeeAdvancesReceivable: 0, netProfit: amount - 10,
  }), { status: 200 });
}
function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}
const fmt = (amount: number) => new Intl.NumberFormat('ar-EG', {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
}).format(amount);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('current treasury balance breakdown', () => {
  it('hides previous balances and ignores late responses after switching periods', async () => {
    const first = deferred(), second = deferred(), third = deferred();
    const fetchMock = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockReturnValueOnce(third.promise);
    vi.stubGlobal('fetch', fetchMock);
    const view = render(<TreasuryHoldBreakdown filters={filters('2026-12-04')} />);
    await act(async () => { first.resolve(response(123)); });
    expect(screen.getByText(fmt(123), { exact: false })).toBeTruthy();
    view.rerender(<TreasuryHoldBreakdown filters={filters('2026-12-05')} />);
    expect(screen.queryByText(fmt(123), { exact: false })).toBeNull();
    view.rerender(<TreasuryHoldBreakdown filters={filters('2026-12-06')} />);
    expect(fetchMock.mock.calls[1][1].signal.aborted).toBe(true);
    await act(async () => { third.resolve(response(456)); });
    await act(async () => { second.resolve(response(789)); });
    expect(screen.getByText(fmt(456), { exact: false })).toBeTruthy();
    expect(screen.queryByText(fmt(789), { exact: false })).toBeNull();
  });

  it('rejects malformed amounts and retries without changing the filters', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ treasuryTotal: 123 }), { status: 200 }))
      .mockResolvedValueOnce(response(321));
    vi.stubGlobal('fetch', fetchMock);
    render(<TreasuryHoldBreakdown filters={{ ...filters('2026-12-06'), shiftMoveId: 7 }} />);
    await screen.findByRole('alert');
    expect(screen.getByText(/استحقاقات الموظفين تخص الفرع والفترة بالكامل/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة' }));
    await screen.findByText(fmt(321), { exact: false });
    expect(fetchMock.mock.calls[1][0]).toBe(fetchMock.mock.calls[0][0]);
    expect(fetchMock.mock.calls[1][0]).toContain('shiftMoveId=7');
    expect(screen.getByText('المتبقي بعد الاستحقاقات')).toBeTruthy();
  });
});
