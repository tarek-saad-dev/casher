// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import EmployeeAdvanceRepaymentModal from '@/components/hr/EmployeeAdvanceRepaymentModal';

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

const employee = { empId: 12, empName: 'Test employee', branchId: 1, branchLabel: 'Branch one', outstandingDebt: 900 };
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const methods = () => response({ paymentMethods: [{ PaymentID: 2, PaymentMethod: 'Cash' }] });
const debt = (empId = 12, branchId = 1, outstandingDebt = 500) => response({ empId, branchId, outstandingDebt });
const props = () => ({ open: true, employee, defaultDate: '2026-12-06', dualWriteEnabled: true, onClose: vi.fn(), onSuccess: vi.fn() });
const amount = () => screen.getByLabelText('المبلغ المستلم') as HTMLInputElement;
const selectMethod = () => fireEvent.change(screen.getByLabelText('طريقة الدفع'), { target: { value: '2' } });
const confirm = () => screen.getByRole('button', { name: 'تأكيد الاستلام' }) as HTMLButtonElement;
function deferred() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('advance repayment verified review', () => {
  it('does not fall back to monthly debt on failed read and supports retry', async () => {
    let reads = 0;
    const fetcher = vi.fn(async (url: string, _init?: RequestInit) =>
      url.includes('/incomes/meta') ? methods() : ++reads === 1 ? response({ error: 'Debt unavailable' }, 500) : debt());
    vi.stubGlobal('fetch', fetcher);
    render(<EmployeeAdvanceRepaymentModal {...props()} />);
    await screen.findByText('Debt unavailable');
    expect(amount().disabled).toBe(true);
    expect(amount().value).toBe('');
    expect(confirm().disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'إعادة تحميل البيانات' }));
    await waitFor(() => expect(amount().value).toBe('500'));
    selectMethod();
    expect(confirm().disabled).toBe(false);
    fireEvent.change(amount(), { target: { value: '501' } });
    expect(confirm().disabled).toBe(true);
    expect(screen.getByText('المبلغ أكبر من المديونية المتاحة للسداد.')).toBeTruthy();
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
  });

  it('rejects wrong scope and ignores obsolete debt after branch changes', async () => {
    const old = deferred(), current = deferred();
    const fetcher = vi.fn((url: string, _init?: RequestInit) => url.includes('/incomes/meta') ? Promise.resolve(methods()) : url.includes('branchId=1') ? old.promise : current.promise);
    vi.stubGlobal('fetch', fetcher);
    const p = props();
    const view = render(<EmployeeAdvanceRepaymentModal {...p} />);
    view.rerender(<EmployeeAdvanceRepaymentModal {...p} employee={{ ...employee, branchId: 3, branchLabel: 'Branch three' }} />);
    expect(fetcher.mock.calls.find(([url]) => url.includes('branchId=1'))?.[1]?.signal?.aborted).toBe(true);
    await act(async () => { current.resolve(debt(99, 3, 300)); });
    await screen.findByText('تعذر التحقق من مديونية الموظف والفرع المحددين');
    await act(async () => { old.resolve(debt()); });
    expect(amount().disabled).toBe(true);
    expect(confirm().disabled).toBe(true);
    expect(amount().value).toBe('');
  });

  it('keeps methods and debt reads independent and blocks missing methods', async () => {
    const fetcher = vi.fn(async (url: string) => url.includes('/incomes/meta') ? response({ error: 'Methods unavailable' }, 503) : debt());
    vi.stubGlobal('fetch', fetcher);
    render(<EmployeeAdvanceRepaymentModal {...props()} />);
    await screen.findByText('Methods unavailable');
    await waitFor(() => expect(amount().value).toBe('500'));
    expect(confirm().disabled).toBe(true);
    expect((screen.getByLabelText('طريقة الدفع') as HTMLSelectElement).disabled).toBe(true);
  });

  it('serializes submits, protects editing/closing, retries the exact same payload and key', async () => {
    const pending = deferred();
    const fetcher = vi.fn((url: string, init?: RequestInit) => {
      if (url.includes('/incomes/meta')) return Promise.resolve(methods());
      if (init?.method !== 'POST') return Promise.resolve(debt());
      return fetcher.mock.calls.filter(([, options]) => options?.method === 'POST').length === 1
        ? pending.promise : Promise.resolve(response({ success: true, employeeName: employee.empName, amount: 150, outstandingDebtAfter: 350, idempotentReplay: true }));
    });
    vi.stubGlobal('fetch', fetcher);
    const p = props();
    render(<EmployeeAdvanceRepaymentModal {...p} />);
    await waitFor(() => expect(amount().value).toBe('500'));
    selectMethod();
    fireEvent.change(amount(), { target: { value: '150' } });
    const button = confirm();
    await act(async () => { fireEvent.click(button); fireEvent.click(button); });
    const posts = () => fetcher.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(posts()).toHaveLength(1);
    expect(amount().disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'محاولة إغلاق النافذة' }));
    expect(p.onClose).not.toHaveBeenCalled();
    await act(async () => { pending.resolve(response({ error: 'Unknown result' }, 500)); });
    await screen.findByText(/راجع الدفتر قبل بدء عملية جديدة/);
    expect(p.onSuccess).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'إعادة نفس الطلب' }));
    await waitFor(() => expect(p.onSuccess).toHaveBeenCalledTimes(1));
    expect(posts()).toHaveLength(2);
    expect(posts()[1][1]?.body).toEqual(posts()[0][1]?.body);
    const payload = JSON.parse(String(posts()[0][1]?.body));
    expect(payload).toMatchObject({ empId: 12, branchId: 1, amount: 150, date: '2026-12-06', paymentMethodId: 2 });
    expect(payload.idempotencyKey).toBeTruthy();
    expect(p.onClose).toHaveBeenCalledTimes(1);
  });
});
