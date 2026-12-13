// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ShiftCloseReconPanel from '@/components/treasury/ShiftCloseReconPanel';

const method = {
  paymentMethodId: 1, paymentMethodKey: '1', paymentMethodName: 'كاش',
  net: 100, inflow: 100, outflow: 0, transactionCount: 1,
  percentageOfTotal: 100, salesInflow: 100, incomeInflow: 0,
};
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}
const props = () => ({ shiftMoveId: 7, onClose: vi.fn(), onClosed: vi.fn() });
const closeButton = () => screen.getByRole('button', { name: /^قفل الوردية/ }) as HTMLButtonElement;
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('shift closing review safety', () => {
  it('blocks closure on failed summary, then allows a verified empty shift', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ error: 'Summary failed' }, 500))
      .mockResolvedValueOnce(response({ paymentMethods: [] }))
      .mockResolvedValueOnce(response({ success: true }));
    vi.stubGlobal('fetch', fetchMock);
    const p = props();
    render(<ShiftCloseReconPanel {...p} />);
    await screen.findByText('Summary failed');
    expect(closeButton().disabled).toBe(true);
    expect(screen.queryByText(/لا توجد حركات مالية/)).toBeNull();
    fireEvent.click(closeButton());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'إعادة تحميل ملخص الوردية' }));
    await screen.findByText(/لا توجد حركات مالية/);
    expect(closeButton().disabled).toBe(false);
    fireEvent.click(closeButton());
    await waitFor(() => expect(p.onClosed).toHaveBeenCalledTimes(1));
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({ shiftMoveId: 7, reconciliations: [] });
  });

  it('rejects a malformed response and ignores obsolete shift data', async () => {
    const first = deferred(), second = deferred();
    const fetchMock = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    vi.stubGlobal('fetch', fetchMock);
    const p = props();
    const view = render(<ShiftCloseReconPanel {...p} />);
    view.rerender(<ShiftCloseReconPanel {...p} shiftMoveId={8} />);
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
    await act(async () => { second.resolve(response({})); });
    await screen.findByText('ملخص الوردية غير مكتمل');
    await act(async () => { first.resolve(response({ paymentMethods: [method] })); });
    expect(screen.queryByLabelText('العد الفعلي - كاش')).toBeNull();
    expect(closeButton().disabled).toBe(true);
  });

  it('shows one confirmation, labels accepted nonzero variance, and submits once', async () => {
    const pending = deferred();
    const fetchMock = vi.fn().mockResolvedValueOnce(response({ paymentMethods: [method] })).mockReturnValueOnce(pending.promise);
    vi.stubGlobal('fetch', fetchMock);
    const p = props();
    render(<ShiftCloseReconPanel {...p} />);
    const input = await screen.findByLabelText('العد الفعلي - كاش');
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.click(closeButton());
    await screen.findByText(/أدخل العد الفعلي لكل طريقة دفع/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fireEvent.change(input, { target: { value: '90' } });
    await screen.findByText('فرق ضمن الحد المقبول');
    expect(screen.getAllByRole('button', { name: /^قفل الوردية/ })).toHaveLength(1);
    const button = closeButton();
    await act(async () => { fireEvent.click(button); fireEvent.click(button); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({
      shiftMoveId: 7, reconciliations: [{ paymentMethodId: 1, systemAmount: 100, countedAmount: 90 }],
    });
    await act(async () => { pending.resolve(response({ success: true })); });
    expect(p.onClosed).toHaveBeenCalledTimes(1);
  });
});
