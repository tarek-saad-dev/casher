// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AttendancePanel from '@/components/hr/AttendancePanel';

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams('date=2026-12-06') }));
vi.mock('@/components/manager/ManagerClosingHistory', () => ({ default: () => null }));
vi.mock('@/components/operations/TemporaryBranchTransferModal', () => ({ TemporaryBranchTransferModal: () => null }));
vi.mock('@/components/hr/AttendanceBreaksDialog', () => ({ default: () => null }));

const row = {
  EmpID: 1, EmpName: 'Test employee', BranchID: 1, BranchCode: 'GLEEM', BranchName: 'جليم',
  WorkDate: '2026-12-06', DayOfWeek: 0, IsWorkingDay: true, isScheduledWorkingDay: true,
  isAttendanceRequired: true, isFreelance: false, expectedToday: true,
  displayReason: null, scheduleWarning: null, employmentTypeLabel: 'دوام كامل',
  payrollMethodLabel: 'بالساعة', dayOffPolicyLabel: null,
  ScheduledStartTime: '09:00', ScheduledEndTime: '17:00',
  DefaultCheckInTime: '09:00', DefaultCheckOutTime: '17:00',
  CheckInTime: null, CheckOutTime: null, Status: 'Pending',
  LateMinutes: 0, EarlyLeaveMinutes: 0, Notes: '', HasRecord: false,
};
function setup() {
  const fetcher = vi.fn(async (url: string) => ({
    ok: true, json: async () => ({
      success: true, employeeScope: url.includes('employeeScope=GLEEM') ? 'GLEEM' : 'all',
      branchId: 1, branchCode: 'GLEEM', attendance: [{ ...row }],
      scopeOptions: [{ code: 'GLEEM', label: 'جليم' }],
      summary: { total: 1, present: 0, late: 0, absent: 0, dayOff: 0, pending: 1, requiredCount: 1 },
    }),
  }));
  vi.stubGlobal('fetch', fetcher);
  const confirm = vi.fn(() => false);
  vi.stubGlobal('confirm', confirm);
  render(<AttendancePanel managerWorkspace />);
  return { fetcher, confirm };
}
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('manager attendance navigation protection', () => {
  it('preserves dirty attendance when switching day, branch, or refreshing is cancelled', async () => {
    const { fetcher, confirm } = setup();
    const checkIn = await screen.findByTestId('attendance-checkin-1') as HTMLInputElement;
    fireEvent.change(checkIn, { target: { value: '09:30' } });
    await screen.findByText(/في 1 صف بتعديلات غير محفوظة/);
    const day = screen.getByLabelText('يوم الحضور') as HTMLInputElement;
    expect(day.value).toBe('2026-12-06');
    fireEvent.click(screen.getByTestId('attendance-prev-day'));
    fireEvent.click(screen.getByTestId('attendance-scope-GLEEM'));
    fireEvent.click(screen.getByRole('button', { name: 'تحديث الحضور' }));
    expect(confirm).toHaveBeenCalledTimes(3);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(day.value).toBe('2026-12-06');
    expect(checkIn.value).toBe('09:30');
    expect((screen.getByTestId('add-freelance-attendance') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('attendance-temporary-transfer') as HTMLButtonElement).disabled).toBe(true);
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
  });

  it('only reloads once after an explicitly confirmed branch switch and clears the dirty warning', async () => {
    const { fetcher, confirm } = setup();
    const checkIn = await screen.findByTestId('attendance-checkin-1') as HTMLInputElement;
    fireEvent.change(checkIn, { target: { value: '09:30' } });
    await screen.findByText(/في 1 صف بتعديلات غير محفوظة/);
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByTestId('attendance-scope-GLEEM'));
    await waitFor(() => expect(screen.getByTestId('attendance-scope-GLEEM').getAttribute('aria-pressed')).toBe('true'));
    await waitFor(() => expect((screen.getByTestId('attendance-checkin-1') as HTMLInputElement).value).toBe(''));
    expect(fetcher.mock.calls.filter(([url]) => url.includes('employeeScope=GLEEM'))).toHaveLength(1);
    expect(screen.queryByText(/في 1 صف بتعديلات غير محفوظة/)).toBeNull();
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
  });
});
