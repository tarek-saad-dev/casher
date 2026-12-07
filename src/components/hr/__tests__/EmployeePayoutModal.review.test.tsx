// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import EmployeePayoutModal from '@/components/hr/EmployeePayoutModal';

vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children, onOpenChange }: { open: boolean; children: ReactNode; onOpenChange: (open: boolean) => void }) =>
    open ? <div><button type="button" onClick={() => onOpenChange(false)}>محاولة إغلاق النافذة</button>{children}</div> : null,
  DialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
}));
vi.mock('@/components/ui/select', () => ({
  Select: ({ children, value, disabled, onValueChange }: { children: ReactNode; value: string; disabled?: boolean; onValueChange: (value: string) => void }) =>
    <select aria-label="طريقة الدفع" value={value} disabled={disabled} onChange={e => onValueChange(e.target.value)}><option value="">اختر</option>{children}</select>,
  SelectTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ children, value }: { children: ReactNode; value: string }) => <option value={value}>{children}</option>,
}));

const employee = { empId: 12, empName: 'Test employee', branchId: 1, branchLabel: 'Branch one', payrollMonth: '2026-11', monthBalance: 500 };
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const methods = (id = 2) => response({ paymentMethods: [{ PaymentID: id, PaymentMethod: 'Cash ' + id }] });
const props = () => ({ open: true, employee, defaultPayoutDate: '2026-12-06', dualWriteEnabled: true, onClose: vi.fn(), onSuccess: vi.fn() });
const payment = () => screen.getByLabelText('طريقة الدفع') as HTMLSelectElement;
const confirm = () => screen.getByRole('button', { name: 'تأكيد صرف المستحقات' }) as HTMLButtonElement;
async function selectPayment(id = '2') {
  await waitFor(() => expect(payment().disabled).toBe(false));
  fireEvent.change(payment(), { target: { value: id } });
}
function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('employee payout reviewed settlement', () => {
  it('blocks payout when methods fail and retries only the metadata read', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ error: 'Methods unavailable' }, 503)).mockResolvedValueOnce(methods());
    vi.stubGlobal('fetch', fetcher);
    render(<EmployeePayoutModal {...props()} />);
    await screen.findByText('Methods unavailable');
    expect(confirm().disabled).toBe(true);
    expect(payment().disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'إعادة تحميل طرق الدفع' }));
    await selectPayment();
    expect(confirm().disabled).toBe(false);
    expect(screen.getByText('رصيد الشهر المتوقع بعد التسوية في هذا الفرع')).toBeTruthy();
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['/api/incomes/meta', '/api/incomes/meta']);
  });

  it('isolates same-employee month and branch changes from obsolete payment reads', async () => {
    const old = deferred(), current = deferred();
    const fetcher = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    vi.stubGlobal('fetch', fetcher);
    const p = props();
    const view = render(<EmployeePayoutModal {...p} />);
    view.rerender(<EmployeePayoutModal {...p} employee={{ ...employee, branchId: 3, branchLabel: 'Branch three', payrollMonth: '2026-12', monthBalance: 750 }} />);
    expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
    expect(confirm().disabled).toBe(true);
    await act(async () => { current.resolve(methods(3)); });
    await act(async () => { old.resolve(methods()); });
    expect(screen.queryByRole('option', { name: 'Cash 2' })).toBeNull();
    expect(payment().value).toBe('');
    await selectPayment('3');
    expect(confirm().disabled).toBe(false);
    expect(screen.getByText('Branch three')).toBeTruthy();
  });

  it('serializes submits and retries identical request after an uncertain response', async () => {
    const pending = deferred();
    let postCount = 0;
    const fetcher = vi.fn((url: string, init?: RequestInit) => {
      if (url === '/api/incomes/meta') return Promise.resolve(methods());
      return ++postCount === 1 ? pending.promise : Promise.resolve(response({
        success: true, branchId: 1, payrollMonth: '2026-11', settlementAmount: 500, idempotentReplay: true,
      }));
    });
    vi.stubGlobal('fetch', fetcher);
    const p = props();
    render(<EmployeePayoutModal {...p} />);
    await selectPayment();
    const button = confirm();
    await act(async () => { fireEvent.click(button); fireEvent.click(button); });
    const posts = () => fetcher.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(posts()).toHaveLength(1);
    expect(payment().disabled).toBe(true);
    expect((screen.getByLabelText('تاريخ الصرف') as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'محاولة إغلاق النافذة' }));
    expect(p.onClose).not.toHaveBeenCalled();
    await act(async () => { pending.resolve(response({ error: 'Unknown result' }, 500)); });
    await screen.findByText(/راجع الدفتر قبل بدء عملية جديدة/);
    expect(p.onSuccess).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'إعادة نفس الطلب' }));
    await waitFor(() => expect(p.onSuccess).toHaveBeenCalledTimes(1));
    expect(posts()).toHaveLength(2);
    expect(posts()[1][1]?.body).toBe(posts()[0][1]?.body);
    const body = JSON.parse(String(posts()[0][1]?.body));
    expect(body).toMatchObject({ empId: 12, amount: 500, expectedBalance: 500, payrollMonth: '2026-11', confirmedLedgerBranchId: 1, paymentMethodId: 2, payoutDate: '2026-12-06' });
    expect(body.branchId).toBeUndefined();
    expect(body.idempotencyKey).toBeTruthy();
    expect(p.onClose).toHaveBeenCalledTimes(1);
  });

  it('does not confirm a mismatched response or a nonpositive balance', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(methods()).mockResolvedValueOnce(response({ success: true, branchId: 3, payrollMonth: '2026-11', settlementAmount: 500 })).mockResolvedValueOnce(methods());
    vi.stubGlobal('fetch', fetcher);
    const p = props();
    const view = render(<EmployeePayoutModal {...p} />);
    await selectPayment();
    fireEvent.click(confirm());
    await screen.findByText(/تعذر تأكيد نتيجة صرف المستحقات/);
    expect(p.onSuccess).not.toHaveBeenCalled();
    expect(p.onClose).not.toHaveBeenCalled();
    view.rerender(<EmployeePayoutModal {...p} employee={{ ...employee, monthBalance: -100 }} />);
    await screen.findByText(/لا يوجد مستحقات موجبة/);
    expect(confirm().disabled).toBe(true);
    expect(payment().disabled).toBe(true);
  });
});
