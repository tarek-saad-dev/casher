// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import MonthlySalaryPostModal from '@/components/hr/MonthlySalaryPostModal';

vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children, onOpenChange }: { open: boolean; children: ReactNode; onOpenChange: (open: boolean) => void }) =>
    open ? <div><button type="button" onClick={() => onOpenChange(false)}>محاولة إغلاق النافذة</button>{children}</div> : null,
  DialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  DialogFooter: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/components/ui/select', () => ({
  Select: ({ children, value, disabled, onValueChange }: { children: ReactNode; value: string; disabled?: boolean; onValueChange: (value: string) => void }) =>
    <select value={value} disabled={disabled} onChange={e => onValueChange(e.target.value)}><option value="">اختر</option>{children}</select>,
  SelectTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ children, value }: { children: ReactNode; value: string }) => <option value={value}>{children}</option>,
}));

const props = () => ({ open: true, defaultMonth: '2026-11', dualWriteEnabled: true, onClose: vi.fn(), onSuccess: vi.fn() });
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const employees = () => response([{ EmpID: 1, EmpName: 'Employee one', PayrollMethod: 'monthly', BaseSalary: 2000 }, { EmpID: 2, EmpName: 'Employee two', PayrollMethod: 'monthly', BaseSalary: 3000 }]);
type Body = { month: string; postingDate: string; dryRun: boolean; empId?: number; confirmedLedgerBranchId?: number };
function result(body: Body, overrides: Record<string, unknown> = {}) {
  return { success: true, dryRun: body.dryRun, month: body.month, postingDate: body.postingDate, branchId: 3, branchName: 'Branch three', totalAmount: 2000,
    counts: { eligible: 1, inserted: 1, updated: 0, alreadyPosted: 0, skipped: 0, errors: 0 },
    rows: [{ empId: body.empId ?? 1, empName: 'Employee one', amount: 2000, status: 'new', existingLedgerEntryId: null, existingAmount: null, notes: '' }], ...overrides };
}
const applyButton = () => screen.getByRole('button', { name: 'تنفيذ الترحيل' }) as HTMLButtonElement;
const preview = () => fireEvent.click(screen.getByRole('button', { name: 'معاينة' }));
const posts = (calls: [string, RequestInit?][]) => calls.filter(([, opts]) => opts?.method === 'POST').map(([, opts]) => JSON.parse(String(opts?.body)) as Body);
function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('monthly salary review and posting', () => {
  it('invalidates preview on posting date or employee scope change and submits only a newly reviewed scope', async () => {
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => url === '/api/employees' ? employees() : response(result(JSON.parse(String(init?.body)))));
    vi.stubGlobal('fetch', fetcher);
    const p = props();
    render(<MonthlySalaryPostModal {...p} />);
    expect(applyButton().disabled).toBe(true);
    preview();
    await screen.findByText(/معاينة قبل التنفيذ · Branch three/);
    expect(applyButton().disabled).toBe(false);
    fireEvent.change(screen.getByLabelText('تاريخ القيد'), { target: { value: '2026-11-25' } });
    expect(applyButton().disabled).toBe(true);
    expect(screen.queryByText(/معاينة قبل التنفيذ/)).toBeNull();
    preview();
    await screen.findByText(/معاينة قبل التنفيذ/);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'one' } });
    expect(applyButton().disabled).toBe(true);
    await waitFor(() => expect(screen.getAllByRole('combobox')[1]).toBeTruthy());
    fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: '2' } });
    preview();
    await screen.findByText(/معاينة قبل التنفيذ/);
    fireEvent.click(applyButton());
    await waitFor(() => expect(p.onClose).toHaveBeenCalledTimes(1));
    expect(posts(fetcher.mock.calls).at(-1)).toEqual({ month: '2026-11', postingDate: '2026-11-25', dryRun: false, empId: 2, confirmedLedgerBranchId: 3 });
  });

  it('rejects a mismatched preview and an empty actionable preview', async () => {
    let reads = 0;
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/employees') return employees();
      const body = JSON.parse(String(init?.body));
      return response(++reads === 1 ? result(body, { postingDate: '2026-11-01' }) :
        result(body, { counts: { eligible: 0, inserted: 0, updated: 0, alreadyPosted: 0, skipped: 0, errors: 0 }, rows: [] }));
    });
    vi.stubGlobal('fetch', fetcher);
    render(<MonthlySalaryPostModal {...props()} />);
    preview();
    await screen.findByText(/تعذر التحقق من نتيجة الترحيل/);
    expect(applyButton().disabled).toBe(true);
    preview();
    await screen.findByText(/معاينة قبل التنفيذ/);
    expect(applyButton().disabled).toBe(true);
  });

  it('blocks dismissal, editing and duplicate requests during posting and exposes partial failure', async () => {
    const pending = deferred();
    const fetcher = vi.fn((url: string, init?: RequestInit) => {
      if (url === '/api/employees') return Promise.resolve(employees());
      const body: Body = JSON.parse(String(init?.body));
      return body.dryRun ? Promise.resolve(response(result(body))) : pending.promise;
    });
    vi.stubGlobal('fetch', fetcher);
    const p = props();
    render(<MonthlySalaryPostModal {...p} />);
    preview();
    await screen.findByText(/معاينة قبل التنفيذ/);
    const button = applyButton();
    await act(async () => { fireEvent.click(button); fireEvent.click(button); });
    expect(posts(fetcher.mock.calls).filter(body => !body.dryRun)).toHaveLength(1);
    expect((screen.getByLabelText('تاريخ القيد') as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'محاولة إغلاق النافذة' }));
    expect(p.onClose).not.toHaveBeenCalled();
    const body = posts(fetcher.mock.calls).at(-1)!;
    await act(async () => { pending.resolve(response(result(body, {
      counts: { eligible: 2, inserted: 1, updated: 0, alreadyPosted: 0, skipped: 0, errors: 1 },
      rows: [{ empId: 2, empName: 'Employee two', amount: 3000, status: 'error', error: 'Employee correction required' }],
    }))); });
    await screen.findByText('Employee correction required');
    expect(screen.getByRole('alert').textContent).toContain('انتهى الترحيل مع أخطاء');
    expect(p.onClose).not.toHaveBeenCalled();
    expect(p.onSuccess).toHaveBeenCalledWith(expect.stringContaining('ترحيل جزئي'));
    expect(applyButton().disabled).toBe(true);
  });

  it('requires new preview after server rejects changed branch', async () => {
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/employees') return employees();
      const body: Body = JSON.parse(String(init?.body));
      return body.dryRun ? response(result(body)) : response({ error: 'Branch changed' }, 409);
    });
    vi.stubGlobal('fetch', fetcher);
    const p = props();
    render(<MonthlySalaryPostModal {...p} />);
    preview();
    await screen.findByText(/معاينة قبل التنفيذ/);
    fireEvent.click(applyButton());
    await screen.findByText(/Branch changed/);
    expect(applyButton().disabled).toBe(true);
    expect(p.onSuccess).not.toHaveBeenCalled();
    expect(p.onClose).not.toHaveBeenCalled();
  });
});
