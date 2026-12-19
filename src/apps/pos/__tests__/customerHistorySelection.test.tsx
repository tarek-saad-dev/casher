// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CustomerHistoryPanel from '@/components/pos/CustomerHistoryPanel';

vi.mock('@/components/pos/CustomerRecentSales', () => ({ default: () => null }));
vi.mock('@/components/pos/CustomerVisitSummary', () => ({ default: () => null }));
vi.mock('@/components/pos/CustomerRecommendation', () => ({ default: () => null }));

function history(id: number) {
  return {
    customerID: id,
    recentSales: [],
    lastSaleForAutoFill: {
      paymentMethodId: 1,
      paymentMethodName: 'Cash',
      barberEmpID: id,
      barberName: 'Barber ' + id,
      services: [],
    },
  };
}

function deferredRequest() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => { resolve = done; });
  return { promise, resolve };
}

function response(id: number) {
  return new Response(JSON.stringify(history(id)), { status: 200 });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('POS customer history selection', () => {
  it('hides prior autofill immediately and ignores a late response after switching', async () => {
    const first = deferredRequest();
    const second = deferredRequest();
    const third = deferredRequest();
    const fetchMock = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(third.promise);
    vi.stubGlobal('fetch', fetchMock);
    const onAutoFill = vi.fn();
    const view = render(<CustomerHistoryPanel customerID={1} onAutoFill={onAutoFill} />);
    await act(async () => { first.resolve(response(1)); });
    fireEvent.click(screen.getByRole('button', { name: /تطبيق آخر زيارة/ }));
    expect(onAutoFill).toHaveBeenLastCalledWith(history(1).lastSaleForAutoFill);

    view.rerender(<CustomerHistoryPanel customerID={2} onAutoFill={onAutoFill} />);
    expect(screen.queryByRole('button', { name: /تطبيق آخر زيارة/ })).toBeNull();
    view.rerender(<CustomerHistoryPanel customerID={3} onAutoFill={onAutoFill} />);
    const previousSignal = fetchMock.mock.calls[1][1].signal as AbortSignal;
    expect(previousSignal.aborted).toBe(true);
    await act(async () => { third.resolve(response(3)); });
    await act(async () => { second.resolve(response(2)); });
    fireEvent.click(screen.getByRole('button', { name: /تطبيق آخر زيارة/ }));
    expect(onAutoFill).toHaveBeenLastCalledWith(history(3).lastSaleForAutoFill);

    view.rerender(<CustomerHistoryPanel customerID={null} onAutoFill={onAutoFill} />);
    expect(screen.queryByRole('button', { name: /تطبيق آخر زيارة/ })).toBeNull();
  });

  it('rejects a mismatched customer response and retries the selected customer', async () => {
    const first = deferredRequest();
    const retry = deferredRequest();
    const fetchMock = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise);
    vi.stubGlobal('fetch', fetchMock);
    const onAutoFill = vi.fn();
    render(<CustomerHistoryPanel customerID={4} onAutoFill={onAutoFill} />);
    await act(async () => { first.resolve(response(9)); });
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /تطبيق آخر زيارة/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /إعادة المحاولة/ }));
    expect(fetchMock.mock.calls[1][0]).toBe('/api/customers/4/history-summary');
    await act(async () => { retry.resolve(response(4)); });
    fireEvent.click(screen.getByRole('button', { name: /تطبيق آخر زيارة/ }));
    expect(onAutoFill).toHaveBeenLastCalledWith(history(4).lastSaleForAutoFill);
  });
});
