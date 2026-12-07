// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PayrollGapReviewPanel from '@/components/hr/PayrollGapReviewPanel';

const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
function makeReview(url: string, overrides: Record<string, unknown> = {}) {
  const params = new URL(url, 'https://example.test').searchParams;
  const empId = Number(params.get('empId'));
  const branchId = Number(params.get('branchId'));
  const year = Number(params.get('year'));
  const month = Number(params.get('month'));
  const prefix = year + '-' + String(month).padStart(2, '0');
  const base = {
    dayOfWeek: 1, dayNameAr: 'الاثنين', isScheduledOff: false, hasAttendance: false,
    attendanceStatus: null, checkIn: null, checkOut: null, hasPayroll: false,
    payrollStatus: null, dailyWage: null, actualHours: null, dayCloseState: null,
    category: 'no_attendance', categoryLabelAr: 'حضور غير مسجل', actionable: true, suggestedActionAr: 'تعيين الحضور',
  };
  return {
    empId, empName: 'Employee ' + empId, branchId, branchName: 'Branch ' + branchId, branchCode: 'B' + branchId,
    year, month, periodStart: prefix + '-01', periodEnd: prefix + '-28', reviewThroughDate: prefix + '-28',
    employeeOffDaysOfWeek: [], employeeOffDayLabelsAr: [], employeeOffDaysLabel: '',
    summary: { totalDays: 3, payrollDays: 1, attendanceDays: 1, missingPayroll: 2, incompleteAttendance: 0,
      scheduledOffDays: 0, scheduledOffWithPayroll: 0, futureDays: 0, actionableDays: 2 },
    days: [{ ...base, workDate: prefix + '-01' }, { ...base, workDate: prefix + '-02' },
      { ...base, workDate: prefix + '-03', category: 'ok', categoryLabelAr: 'مكتمل', actionable: false, hasAttendance: true, hasPayroll: true }],
    ...overrides,
  };
}
function bootstrap(url: string) {
  if (url === '/api/employees') return response([{ EmpID: 1, EmpName: 'Employee 1' }, { EmpID: 2, EmpName: 'Employee 2' }]);
  if (url === '/api/branches/active') return response({ activeBranch: { BranchID: 1 } });
  if (url === '/api/branches/available') return response({ branches: [{ BranchID: 1, BranchCode: 'B1', BranchName: 'Branch 1' }] });
  return null;
}
function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}
const analyze = () => fireEvent.click(screen.getByRole('button', { name: 'تحليل الشهر' }));
async function chooseEmployee() {
  const select = screen.getByLabelText('الموظف') as HTMLSelectElement;
  await waitFor(() => expect(select.disabled).toBe(false));
  fireEvent.change(select, { target: { value: '1' } });
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('payroll gap review scope and correction safety', () => {
  it('clears prior analysis and correction actions on selection change; filters only actionable days', async () => {
    const fetcher = vi.fn(async (url: string) => bootstrap(url) ?? response(makeReview(url)));
    vi.stubGlobal('fetch', fetcher);
    render(<PayrollGapReviewPanel />);
    await chooseEmployee();
    analyze();
    await screen.findByText(/التحليل الحالي: Employee 1/);
    expect(screen.getAllByRole('button', { name: 'تعيين الحضور' })).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'عرض ما يحتاج إجراء' }));
    expect(screen.queryByText('مكتمل')).toBeNull();
    fireEvent.change(screen.getByLabelText('الموظف'), { target: { value: '2' } });
    expect(screen.queryByText(/التحليل الحالي/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'تنفيذ التصحيحات' })).toBeNull();
    expect(fetcher.mock.calls.filter(([url]) => url.includes('payroll-gap-review?'))).toHaveLength(1);
    analyze();
    await screen.findByText(/التحليل الحالي: Employee 2/);
  });

  it('rejects a mismatched review and permits analysis retry', async () => {
    let reads = 0;
    const fetcher = vi.fn(async (url: string) => bootstrap(url) ?? response(makeReview(url, ++reads === 1 ? { empId: 2 } : {})));
    vi.stubGlobal('fetch', fetcher);
    render(<PayrollGapReviewPanel />);
    await chooseEmployee();
    analyze();
    await screen.findByText(/نتيجة التحليل لا تطابق/);
    expect(screen.queryByRole('button', { name: 'تنفيذ التصحيحات' })).toBeNull();
    analyze();
    await screen.findByText(/التحليل الحالي: Employee 1/);
  });

  it('serializes corrections across different rows and requires reanalysis after an uncertain failure', async () => {
    const pending = deferred();
    const fetcher = vi.fn((url: string, options?: RequestInit) =>
      bootstrap(url) ? Promise.resolve(bootstrap(url)!) :
      options?.method === 'POST' ? pending.promise : Promise.resolve(response(makeReview(url))));
    vi.stubGlobal('fetch', fetcher);
    render(<PayrollGapReviewPanel />);
    await chooseEmployee();
    analyze();
    await screen.findByText(/التحليل الحالي: Employee 1/);
    const [first, second] = screen.getAllByRole('button', { name: 'تعيين الحضور' });
    await act(async () => { fireEvent.click(first); fireEvent.click(second); });
    expect(fetcher.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1);
    expect((screen.getByLabelText('الموظف') as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'تنفيذ التصحيحات' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { pending.resolve(response({ error: 'Test correction failure' }, 500)); });
    await screen.findByText(/أعد تحليل الشهر قبل أي تصحيح آخر/);
    expect(screen.queryByRole('button', { name: 'تعيين الحضور' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'تنفيذ التصحيحات' })).toBeNull();
  });

  it('requires confirmation for bulk correction and reports partial failures without claiming complete success', async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);
    let currentReview: ReturnType<typeof makeReview>;
    const fetcher = vi.fn(async (url: string, options?: RequestInit) => {
      const initial = bootstrap(url);
      if (initial) return initial;
      if (options?.method === 'POST') {
        const { empId, branchId, year, month } = JSON.parse(String(options.body));
        return response({ empId, branchId, year, month, review: currentReview,
          summary: { scheduledOffMarked: 0, scheduledOffPayrollRemoved: 0, attendanceCompleted: 1, payrollGenerated: 0, failures: ['Test partial failure'] } });
      }
      currentReview = makeReview(url);
      return response(currentReview);
    });
    vi.stubGlobal('fetch', fetcher);
    render(<PayrollGapReviewPanel />);
    await chooseEmployee();
    analyze();
    await screen.findByText(/التحليل الحالي: Employee 1/);
    const apply = () => fireEvent.click(screen.getByRole('button', { name: 'تنفيذ التصحيحات' }));
    apply();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(0);
    confirm.mockReturnValue(true);
    apply();
    await screen.findByText('اكتمل التنفيذ مع أخطاء تحتاج مراجعة');
    expect(screen.queryByText('تم التنفيذ', { exact: true })).toBeNull();
    const post = fetcher.mock.calls.find(([, options]) => options?.method === 'POST')!;
    expect(JSON.parse(String(post[1]?.body))).toMatchObject({
      empId: 1, branchId: 1, options: { skipFutureDays: true, reopenClosedDays: true, defaultCheckoutTime: '02:00', notesPrefix: '[GapReview] ' },
    });
  });
});
