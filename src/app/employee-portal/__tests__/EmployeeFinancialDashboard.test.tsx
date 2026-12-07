// @vitest-environment happy-dom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import EmployeePortalPage from '../page';

const mocks = vi.hoisted(() => ({
  identity: vi.fn(), ledger: vi.fn(), attendance: vi.fn(), query: vi.fn(), input: vi.fn(),
}));
vi.mock('@/lib/employee-portal/auth', () => ({ getEmployeePortalIdentity: mocks.identity }));
vi.mock('@/lib/services/employeeLedgerService', () => ({ getEmployeeLedgerEntries: mocks.ledger }));
vi.mock('@/lib/employee-portal/attendance', () => ({ getPortalAttendance: mocks.attendance }));
vi.mock('@/lib/db', () => ({ getPool: async () => ({ request: () => ({ input: mocks.input, query: mocks.query }) }) }));
vi.mock('@/components/employee-portal/EmployeePortalShell', () => ({ default: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock('@/components/employee-portal/EnablePushNotifications', () => ({ default: () => null }));
vi.mock('../portal-login', () => ({ default: () => <div>Login form</div> }));
vi.mock('../EmployeeDailyChart', () => ({ default: () => <div>Daily chart</div> }));
vi.mock('../DailyEfficiency', () => ({ default: () => <div>Daily details</div> }));
vi.mock('next/navigation', () => ({ redirect: (url: string) => { throw new Error('redirect:' + url); } }));

const month = '2026-11';
const identity = { empId: 12, tenantId: 'tenant-test', mustChangePassword: false };
const money = (value: number) => new Intl.NumberFormat('ar-EG', { maximumFractionDigits: 2 }).format(value) + ' ج.م';
function row(entryReason: string, amount: number, entryDirection = 'credit') {
  return { empId: 12, entryDate: month + '-30', payrollMonth: month, entryReason, amount, entryDirection, refType: null };
}
function snapshot(overrides: Record<string, unknown> = {}) {
  return {
    entries: [row('monthly_salary', 500), row('advance', 600, 'debit'), row('advance_repayment', 100), row('payout', 50, 'debit')],
    totalCredits: 600, totalDebits: 650, balance: -50,
    filters: { month, empId: 12, branchId: null, dateFrom: null, dateTo: null }, ...overrides,
  };
}
async function show() {
  render(await EmployeePortalPage({ searchParams: Promise.resolve({ month }) }));
}
function valueFor(label: string) {
  const element = screen.getByText(label);
  return element.parentElement?.querySelector('dd')?.textContent;
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.identity.mockResolvedValue(identity);
  mocks.query.mockResolvedValue({ recordset: [{ EmpName: 'Test employee', Job: 'Barber' }] });
  mocks.input.mockReturnValue({ input: mocks.input, query: mocks.query });
  mocks.ledger.mockResolvedValue(snapshot());
  mocks.attendance.mockResolvedValue([]);
});
afterEach(cleanup);

describe('employee portal financial overview', () => {
  it('shows the authoritative monthly ledger balance, totals and repayment without reclassifying payout', async () => {
    await show();
    expect(screen.getByText('رصيد مدين خلال الشهر')).toBeTruthy();
    expect(valueFor('إجمالي القيود الدائنة')).toBe(money(600));
    expect(valueFor('إجمالي القيود المدينة')).toBe(money(650));
    expect(valueFor('رد السلفة')).toBe(money(100));
    expect(valueFor('قيود الصرف')).toBe(money(50));
    expect(within(screen.getByLabelText('ملخص مستحقات الشهر')).getByText(money(-50))).toBeTruthy();
    expect(mocks.ledger).toHaveBeenCalledExactlyOnceWith({ tenantId: identity.tenantId, empId: identity.empId, month });
    expect(mocks.attendance).toHaveBeenCalledExactlyOnceWith(identity.tenantId, identity.empId, month);
    expect(screen.getByText('Daily chart')).toBeTruthy();
  });

  it('distinguishes genuine empty ledger from a failed ledger read', async () => {
    mocks.ledger.mockResolvedValueOnce(snapshot({ entries: [], totalCredits: 0, totalDebits: 0, balance: 0 }));
    await show();
    expect(screen.getByText('رصيد الشهر صفر')).toBeTruthy();
    expect(screen.getByText('لا توجد قيود مسجلة لشهر الحساب المحدد.')).toBeTruthy();
    cleanup();
    mocks.ledger.mockRejectedValueOnce(new Error('unavailable'));
    await show();
    expect(screen.getByText('تعذر تحميل حساب الشهر.')).toBeTruthy();
    expect(screen.queryByText('رصيد الشهر صفر')).toBeNull();
    expect(screen.queryByText('Daily chart')).toBeNull();
    expect(screen.getByRole('link', { name: 'إعادة تحميل الحساب' }).getAttribute('href')).toBe('/employee-portal?month=' + month);
  });

  it('keeps the monthly balance when attendance fails without displaying false daily indicators', async () => {
    mocks.attendance.mockRejectedValueOnce(new Error('unavailable'));
    await show();
    expect(screen.getByText('رصيد مدين خلال الشهر')).toBeTruthy();
    expect(screen.getByText('بيانات الحضور غير متاحة الآن.')).toBeTruthy();
    expect(screen.queryByText('Daily chart')).toBeNull();
    expect(screen.queryByText('Daily details')).toBeNull();
  });

  it('does not display ledger data for a different employee or period', async () => {
    mocks.ledger.mockResolvedValueOnce(snapshot({ filters: { empId: 99, month } }));
    await show();
    expect(screen.getByText('تعذر تحميل حساب الشهر.')).toBeTruthy();
    expect(screen.queryByText('رصيد مدين خلال الشهر')).toBeNull();
    expect(screen.queryByText('Daily details')).toBeNull();
  });

  it('does not query financial data for an unauthenticated visitor', async () => {
    mocks.identity.mockResolvedValueOnce(null);
    await show();
    expect(screen.getByText('Login form')).toBeTruthy();
    expect(mocks.ledger).not.toHaveBeenCalled();
    expect(mocks.attendance).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
  });
});
