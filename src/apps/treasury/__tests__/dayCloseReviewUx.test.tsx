// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import TreasuryClosePanel from '@/components/treasury/TreasuryClosePanel';

vi.mock('@/hooks/useSession', () => ({ useSession: () => ({ user: { ActiveBranchID: 1 } }) }));
const day = '2026-12-06';
const method = {
  paymentMethodId: 1, paymentMethodKey: '1', paymentMethodName: 'كاش',
  net: 100, inflow: 100, outflow: 0, transactionCount: 1,
  percentageOfTotal: 100, salesInflow: 100, incomeInflow: 0,
};
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const summary = (newDay = day, methods = [method]) => response({
  filters: { newDay, dayDate: newDay, dateFrom: null, dateTo: null, shiftMoveId: null, userId: null },
  paymentMethods: methods,
});
const props = () => ({ newDay: day, shiftMoveId: 7, paymentMethods: [{ ...method, net: 20 }], onSaved: vi.fn(), onClose: vi.fn() });
const submit = () => screen.getByRole('button', { name: /^(تأكيد قفل اليوم|قفل اليوم مع الفرق)$/ }) as HTMLButtonElement;
function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('day close full-day review', () => {
  it('loads the whole day instead of using filtered amounts and submits once with explicit zero', async () => {
    const pending = deferred();
    const fetchMock = vi.fn().mockResolvedValueOnce(summary()).mockReturnValueOnce(pending.promise);
    vi.stubGlobal('fetch', fetchMock);
    const p = props();
    render(<TreasuryClosePanel {...p} />);
    expect(submit().disabled).toBe(true);
    const input = await screen.findByLabelText('العد الفعلي - كاش') as HTMLInputElement;
    expect(input.value).toBe('100.00');
    expect(fetchMock.mock.calls[0][0]).toBe('/api/treasury/daily-summary?newDay=2026-12-06');
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.click(submit());
    await screen.findByText(/أدخل العد الفعلي لكل طريقة دفع/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.click(submit());
    await screen.findByText('يجب إدخال سبب لتقفيل اليوم');
    fireEvent.change(screen.getByLabelText('سبب تقفيل اليوم'), { target: { value: 'Test reason' } });
    const button = submit();
    await act(async () => { fireEvent.click(button); fireEvent.click(button); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe('/api/treasury/reconciliation');
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({
      newDay: day, reason: 'Test reason', reconciliations: [{ paymentMethodId: 1, systemAmount: 100, countedAmount: 0 }],
    });
    await act(async () => { pending.resolve(response({ success: true })); });
    expect(p.onSaved).toHaveBeenCalledTimes(1);
    expect(p.onClose).toHaveBeenCalledTimes(1);
  });

  it('blocks failed or empty summaries and allows a retry of the same day', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(response({ error: 'Summary failed' }, 500)).mockResolvedValueOnce(summary(day, []));
    vi.stubGlobal('fetch', fetchMock);
    render(<TreasuryClosePanel {...props()} />);
    await screen.findByText('Summary failed');
    expect(submit().disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'إعادة تحميل ملخص اليوم' }));
    await screen.findByText(/قفل اليوم بهذه الشاشة يتطلب وجود تسوية/);
    expect(submit().disabled).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('aborts an obsolete day and rejects a mismatched response', async () => {
    const first = deferred(), second = deferred();
    const fetchMock = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    vi.stubGlobal('fetch', fetchMock);
    const p = props();
    const view = render(<TreasuryClosePanel {...p} />);
    view.rerender(<TreasuryClosePanel {...p} newDay="2026-12-07" />);
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
    await act(async () => { second.resolve(summary(day)); });
    await screen.findByText('تعذر التحقق من ملخص يوم العمل بالكامل');
    await act(async () => { first.resolve(summary(day)); });
    expect(screen.queryByLabelText('العد الفعلي - كاش')).toBeNull();
    expect(submit().disabled).toBe(true);
  });

  it('does not fetch or submit when no specific day is selected', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    render(<TreasuryClosePanel {...props()} newDay="" />);
    await screen.findByText('اختر يوم عمل محددًا قبل قفل اليوم.');
    fireEvent.click(submit());
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
