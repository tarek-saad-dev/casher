// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import EmployeeLedgerPanel from '@/components/hr/EmployeeLedgerPanel';

vi.mock('@/components/ui/select', () => ({
  Select: ({ children, value, disabled, onValueChange }: { children: ReactNode; value: string; disabled?: boolean; onValueChange: (value: string) => void }) =>
    <select aria-label="موظف الدفتر" value={value} disabled={disabled} onChange={event => onValueChange(event.target.value)}>{children}</select>,
  SelectTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ children, value }: { children: ReactNode; value: string }) => <option value={value}>{children}</option>,
}));
vi.mock('@/components/hr/EmployeePayoutModal', () => ({ default: ({ open }: { open: boolean }) => open ? <div>اختبار نافذة الصرف</div> : null }));

const branch = { branchId: 1, branchCode: 'GLEEM', branchName: 'جليم', label: 'جليم' };
const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}
function summary(url: string, empName: string, amount = 500) {
  const params = new URL(url, 'https://example.test').searchParams;
  const balances = { salaryCredits: amount, targetCredits: 0, fundingCredits: 0, repaymentCredits: 0,
    advanceDebits: 0, payoutDebits: 0, deductionDebits: 0, balance: amount, revenue: 0,
    payoutWithinDues: 0, revenueWithdrawal: 0, advanceExcess: 0 };
  return { month: params.get('month'), branchId: params.get('branchId') === 'all' ? null : Number(params.get('branchId')),
    ledgerDualWriteEnabled: true, accessibleBranches: [branch], operatingBranch: branch, tableBranches: [branch],
    totals: balances, employees: [{ ...balances, empId: 12, empName, overallBalance: amount,
      branches: { GLEEM: { ...branch, ...balances, salary: amount, target: 0, funding: 0, payout: 0,
        advance: 0, deductions: 0, settlementNet: 0, settlementCredits: 0, settlementDebits: 0 } } }] };
}
function entries(url: string) {
  const params = new URL(url, 'https://example.test').searchParams;
  return { entries: [], totalCredits: 0, totalDebits: 0, balance: 0,
    filters: { month: params.get('month'), empId: params.has('empId') ? Number(params.get('empId')) : null,
      branchId: params.get('branchId') === 'all' ? null : Number(params.get('branchId')), dateFrom: null, dateTo: null } };
}
const summaryCalls = (calls: [string, RequestInit?][]) => calls.filter(([url]) => url.includes('/employee-ledger/summary?'));
const monthInput = () => screen.getByLabelText('شهر الرواتب') as HTMLInputElement;
const changeMonth = (value: string) => fireEvent.change(monthInput(), { target: { value } });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('employee ledger current selection', () => {
  it('hides old balances and cancels obsolete month reads', async () => {
    const second = deferred(), third = deferred();
    const fetcher = vi.fn((url: string, _options?: RequestInit) => {
      if (url === '/api/employees') return Promise.resolve(response([]));
      if (!url.includes('/summary?')) return Promise.resolve(response(entries(url)));
      if (url.includes('month=2026-01')) return second.promise;
      if (url.includes('month=2026-02')) return third.promise;
      return Promise.resolve(response(summary(url, 'Initial employee')));
    });
    vi.stubGlobal('fetch', fetcher);
    render(<EmployeeLedgerPanel />);
    await screen.findAllByText('Initial employee');
    changeMonth('2026-01');
    expect(screen.queryByText('Initial employee')).toBeNull();
    changeMonth('2026-02');
    const calls = summaryCalls(fetcher.mock.calls);
    expect(calls[1][1]?.signal?.aborted).toBe(true);
    await act(async () => { third.resolve(response(summary(calls[2][0], 'Current employee'))); });
    await act(async () => { second.resolve(response(summary(calls[1][0], 'Obsolete employee'))); });
    expect(screen.getAllByText('Current employee').length).toBeGreaterThan(0);
    expect(screen.queryByText('Obsolete employee')).toBeNull();
  });

  it('does not erase a summary failure when entries succeed or expose fallback zero balances', async () => {
    const pending = deferred();
    const fetcher = vi.fn((url: string, _options?: RequestInit) => {
      if (url === '/api/employees') return Promise.resolve(response([]));
      if (url.includes('/summary?')) return Promise.resolve(response({ ...summary(url, 'Unavailable employee', 0), error: 'Ledger unavailable' }, 503));
      return pending.promise;
    });
    vi.stubGlobal('fetch', fetcher);
    render(<EmployeeLedgerPanel />);
    await screen.findByText(/Ledger unavailable/);
    const entryCall = fetcher.mock.calls.find(([url]) => url.includes('/employee-ledger?'))!;
    await act(async () => { pending.resolve(response(entries(entryCall[0]))); });
    expect(screen.getByText(/Ledger unavailable/)).toBeTruthy();
    expect(screen.queryByText('Unavailable employee')).toBeNull();
    expect((screen.getByRole('button', { name: 'إثبات الرواتب الشهرية' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'ترحيل رصيد بين الشهور' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('does not reload branch summary when selecting an employee and rejects mismatched entries', async () => {
    const fetcher = vi.fn(async (url: string, _options?: RequestInit) => {
      if (url === '/api/employees') return response([{ EmpID: 12, EmpName: 'Employee 12' }]);
      if (url.includes('/summary?')) return response(summary(url, 'Employee 12'));
      const result = entries(url);
      if (url.includes('empId=12')) result.filters.empId = 99;
      return response(result);
    });
    vi.stubGlobal('fetch', fetcher);
    render(<EmployeeLedgerPanel />);
    await screen.findAllByText('Employee 12');
    fireEvent.change(screen.getByLabelText('موظف الدفتر'), { target: { value: '12' } });
    await screen.findByText(/تعذر التحقق من قيود الاختيار الحالي/);
    expect(summaryCalls(fetcher.mock.calls)).toHaveLength(1);
    expect(screen.getByText('قيود الاختيار الحالي غير متاحة')).toBeTruthy();
    expect(screen.getAllByText('Employee 12').length).toBeGreaterThan(0);
  });

  it('blocks financial actions during branch reload and locks local filters while payout dialog is open', async () => {
    const pending = deferred();
    const fetcher = vi.fn((url: string, _options?: RequestInit) => {
      if (url === '/api/employees') return Promise.resolve(response([]));
      if (url.includes('/summary?')) return url.includes('branchId=1') ? pending.promise : Promise.resolve(response(summary(url, 'Employee 12')));
      return Promise.resolve(response(entries(url)));
    });
    vi.stubGlobal('fetch', fetcher);
    render(<EmployeeLedgerPanel />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'جليم' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'جليم' }));
    expect((screen.getByRole('button', { name: 'إثبات الرواتب الشهرية' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'صرف مستحقات' })).toBeNull();
    const call = summaryCalls(fetcher.mock.calls).at(-1)!;
    await act(async () => { pending.resolve(response(summary(call[0], 'Employee 12'))); });
    const payout = await screen.findByRole('button', { name: 'صرف مستحقات' }) as HTMLButtonElement;
    expect(payout.disabled).toBe(false);
    fireEvent.click(payout);
    expect(screen.getByText('اختبار نافذة الصرف')).toBeTruthy();
    expect(monthInput().disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'الكل' }) as HTMLButtonElement).disabled).toBe(true);
    expect(fetcher.mock.calls.every(([, opts]) => !opts?.method || opts.method === 'GET')).toBe(true);
  });
});
