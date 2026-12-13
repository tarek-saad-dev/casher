// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MonthlyBusinessReportPage from '../page';

const mocked = vi.hoisted(() => ({
  session: {
    loading: false, user: { UserID: 1, TenantId: 'tenant-test' },
    viewBranch: { branchId: 1, branchCode: 'B1', branchName: 'Branch one', shortName: null as string | null },
    activeBranch: null,
  },
  generate: vi.fn(),
  download: vi.fn(),
}));
vi.mock('@/hooks/useSession', () => ({ useSession: () => mocked.session }));
vi.mock('@/components/reports/FinancialClassificationPanel', () => ({ default: () => null }));
vi.mock('@/components/reports/MonthlyFinancialEquations', () => ({ default: () => null }));
vi.mock('@/lib/services/MonthlyReportPDFService', () => ({
  generateMonthlyReportPDF: mocked.generate, downloadPDF: mocked.download,
}));

function report(id: number, amount: number) {
  return {
    scope: { mode: 'single', branch: { BranchID: id, BranchCode: 'B' + id, BranchName: id === 1 ? 'Branch one' : 'Branch two', ShortName: null } },
    totalRevenue: amount, totalExpenses: 10, netProfit: amount - 10, totalInvoices: 1, partners: [],
  };
}
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}
const fmt = (amount: number) => new Intl.NumberFormat('ar-EG', {
  style: 'decimal', minimumFractionDigits: 2, maximumFractionDigits: 2,
}).format(amount) + ' ج.م';
const exportButton = () => screen.getByRole('button', { name: 'تصدير PDF' }) as HTMLButtonElement;
const monthSelect = () => screen.getByLabelText('الشهر') as HTMLSelectElement;
const yearSelect = () => screen.getByLabelText('السنة') as HTMLSelectElement;

beforeEach(() => {
  mocked.session.viewBranch = { branchId: 1, branchCode: 'B1', branchName: 'Branch one', shortName: null };
  mocked.session.loading = false;
  mocked.generate.mockReset().mockResolvedValue(new Blob(['test']));
  mocked.download.mockReset();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('monthly branch performance report', () => {
  it('clears the old report when the month changes and exports the current period only', async () => {
    const pending = deferred();
    const fetcher = vi.fn().mockResolvedValueOnce(response(report(1, 1234))).mockReturnValueOnce(pending.promise);
    vi.stubGlobal('fetch', fetcher);
    render(<MonthlyBusinessReportPage />);
    await screen.findByText(fmt(1234));
    const month = monthSelect().value === '1' ? '2' : '1';
    const year = yearSelect().value;
    fireEvent.change(monthSelect(), { target: { value: month } });
    expect(screen.queryByText(fmt(1234))).toBeNull();
    expect(exportButton().disabled).toBe(true);
    fireEvent.click(exportButton());
    expect(mocked.generate).not.toHaveBeenCalled();
    expect(fetcher.mock.calls[1][0]).toBe(`/api/reports/monthly?year=${year}&month=${month}`);
    await act(async () => { pending.resolve(response(report(1, 5678))); });
    await screen.findByText(fmt(5678));
    fireEvent.click(exportButton());
    await waitFor(() => expect(mocked.download).toHaveBeenCalledTimes(1));
    expect(mocked.generate).toHaveBeenCalledWith(expect.objectContaining({
      month: Number(month), year: Number(year), report: expect.objectContaining({ totalRevenue: 5678 }),
    }));
    expect(mocked.download.mock.calls[0][1]).toBe(`Monthly-Report-Branch-1-${year}-${month.padStart(2, '0')}.pdf`);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('aborts obsolete requests on branch switch and ignores a late response', async () => {
    const first = deferred(), second = deferred();
    const fetcher = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    vi.stubGlobal('fetch', fetcher);
    const view = render(<MonthlyBusinessReportPage />);
    mocked.session.viewBranch = { branchId: 2, branchCode: 'B2', branchName: 'Branch two', shortName: null };
    view.rerender(<MonthlyBusinessReportPage />);
    expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
    await act(async () => { second.resolve(response(report(2, 5678))); });
    await act(async () => { first.resolve(response(report(1, 1234))); });
    expect(screen.getByText('الفرع: Branch two')).toBeTruthy();
    expect(screen.getByText(fmt(5678))).toBeTruthy();
    expect(screen.queryByText(fmt(1234))).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls.every(([url]) => !url.includes('branchId=') && !url.includes('scope='))).toBe(true);
  });

  it('rejects a mismatched branch and failed refresh without exporting previous totals', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response(report(2, 1234)))
      .mockResolvedValueOnce(response(report(1, 5678)))
      .mockResolvedValueOnce(response({ error: 'Report unavailable' }, 403));
    vi.stubGlobal('fetch', fetcher);
    render(<MonthlyBusinessReportPage />);
    await screen.findByRole('alert');
    expect(exportButton().disabled).toBe(true);
    expect(screen.queryByText(fmt(1234))).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة' }));
    await screen.findByText(fmt(5678));
    fireEvent.click(screen.getByRole('button', { name: 'تحديث التقرير' }));
    await screen.findByText(/Report unavailable/);
    expect(screen.queryByText(fmt(5678))).toBeNull();
    expect(exportButton().disabled).toBe(true);
    expect(mocked.generate).not.toHaveBeenCalled();
  });
});
