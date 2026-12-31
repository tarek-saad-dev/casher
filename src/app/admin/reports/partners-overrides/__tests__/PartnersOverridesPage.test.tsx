// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import PartnersOverridesPage from '../page';

const params = new URLSearchParams('year=2026&month=12');
vi.mock('next/navigation', () => ({
  useSearchParams: () => params,
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => '/admin/reports/partners-overrides',
}));
vi.mock('@/components/providers/PermissionsProvider', () => ({ usePermissions: () => ({ canSeePage: () => true }) }));

const live = { shopRevenue: 10000, salaryAndTarget: 1500, advanceExcess: 0, ledgerSalary: 1200, ledgerTarget: 300 };
const row = { employeeId: 11, employeeName: 'موظف تجريبي', isServiceWorker: true, live,
  override: { actualRevenue: { mode: 'subtract_pct', value: 10 }, note: 'ملاحظة' } };
const sheet = { year: 2026, month: 12, branchId: 3, branchCode: 'CAMP_CAESAR', branchName: 'كامب شيزار',
  employees: [row], revision: 'fixture', catalog: [], presetEmployees: [] };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('partner-adjustment page accessible single form', () => {
  it('gives mobile and desktop the same named controls, and resets exactly one scoped row', async () => {
    const fetchFixture = vi.fn(async (_url: string, init?: RequestInit) => ({
      ok: true, json: async () => init?.method === 'PUT' ? {
        ...sheet, revision: 'new', employees: [{ ...row, override: null }],
      } : sheet,
    }));
    vi.stubGlobal('fetch', fetchFixture);
    render(<PartnersOverridesPage/>);
    await screen.findByText(row.employeeName);
    expect(screen.getAllByRole('combobox')).toHaveLength(6);
    expect(screen.getByRole('combobox', { name: 'الشهر' })).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'السنة' })).toBeVisible();
    const employee = screen.getByRole('row', { name: /موظف تجريبي/ });
    expect(within(employee).getByRole('combobox', { name: 'دخل للمحل' })).toBeVisible();
    expect(within(employee).getByRole('combobox', { name: 'استلم راتب (راتب + تارجت)' })).toBeVisible();
    expect(within(employee).getByRole('combobox', { name: 'سلف' })).toBeVisible();
    expect(within(employee).getByRole('spinbutton', { name: 'قيمة دخل للمحل' })).toHaveValue(10);
    expect(within(employee).getByRole('textbox', { name: 'ملاحظة داخلية' })).toHaveValue('ملاحظة');
    fireEvent.click(within(employee).getByRole('button', { name: 'إعادة لأرقام النظام' }));
    expect(within(employee).queryByRole('spinbutton')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'حفظ وتطبيق على التقرير' }));
    await waitFor(() => expect(fetchFixture).toHaveBeenCalledTimes(2));
    const [url, init] = fetchFixture.mock.calls[1];
    expect(url).toBe('/api/admin/reports/partners-overrides');
    expect(JSON.parse(String(init?.body))).toEqual({ year: 2026, month: 12, branchId: 3, revision: 'fixture', entries: [{ employeeId: 11 }] });
    await screen.findByText('كل الأرقام من النظام');
  });
});
