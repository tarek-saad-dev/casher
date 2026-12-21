// @vitest-environment happy-dom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ branch: 1, manager: false, previousSummarySignal: null as AbortSignal | null }));
vi.mock('@/hooks/useSession', () => ({ useSession: () => ({
  viewBranch: { branchId: session.branch }, activeBranch: { branchId: session.branch }, shift: null, refresh: vi.fn(),
  access: session.manager ? { isSuperAdmin: false, roles: ['manager'], allowedPagePaths: ['/treasury/daily', '/admin/reports/employee-services'] } : undefined,
}) }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock('@/components/shared/PageHeader', () => ({ default: ({ children }: { children: React.ReactNode }) => <header>{children}</header> }));
vi.mock('@/components/treasury/TreasuryKpiCards', () => ({ default: ({ summary }: { summary: { totalInflow: number } }) => <p>Inflow {summary.totalInflow}</p> }));
vi.mock('@/components/treasury/TreasuryFiltersBar', () => ({ default: () => null }));
vi.mock('@/components/treasury/TreasuryHoldBreakdown', () => ({ default: () => null }));
vi.mock('@/components/treasury/PaymentMethodBreakdownTable', () => ({ default: () => null }));
vi.mock('@/components/treasury/TreasuryMovementsTable', () => ({ default: () => null }));
vi.mock('@/components/treasury/TreasuryClosePanel', () => ({ default: () => <div>Close panel</div> }));
vi.mock('@/components/treasury/ShiftCloseReconPanel', () => ({ default: () => null }));
vi.mock('@/components/reports/FinancialClassificationPanel', () => ({ default: () => null }));
vi.mock('@/components/treasury/PaymentMethodDetailsModal', () => ({ default: () => null }));
vi.mock('@/components/treasury/PaymentTransferModal', () => ({ default: () => null }));
vi.mock('@/components/treasury/PastDateTransferModal', () => ({ default: () => null }));
vi.mock('@/components/treasury/PastDateIncomeModal', () => ({ default: () => null }));
vi.mock('@/components/treasury/PastDateExpenseModal', () => ({ default: () => null }));

import TreasuryDailyView from '../TreasuryDailyView';
afterEach(() => { cleanup(); vi.unstubAllGlobals(); session.manager = false; });

const data = (value: number) => ({
  summary: { totalInflow: value },
  paymentMethods: [{ paymentMethodId: 1, paymentMethodName: 'نقدي', net: value }],
  incomeSources: [{ key: 'products', label: 'مبيعات المنتجات', amount: value }],
});
const response = (payload: object) => ({ ok: true, json: async () => payload });

it('immediately clears a previously loaded treasury and close panel after a soft branch switch', async () => {
  session.branch = 1;
  let finishOldMovements!: (v: object) => void;
  let finishNewSummary!: (v: object) => void;
  let oldMovementsSignal: AbortSignal | null = null;
  vi.stubGlobal('fetch', vi.fn((url: string, options?: RequestInit) => {
    const old = session.branch === 1;
    if (url === '/api/treasury/current') return Promise.resolve(response({ currentDay: { newDay: '2026-12-21' } }));
    if (url.includes('/movements') && old) {
      oldMovementsSignal = options?.signal ?? null;
      return new Promise(resolve => { finishOldMovements = resolve; });
    }
    if (url.includes('/movements')) return Promise.resolve(response({ movements: [], pagination: {} }));
    if (old) {
      session.previousSummarySignal = options?.signal ?? null;
      return Promise.resolve(response(data(120)));
    }
    return new Promise(resolve => { finishNewSummary = resolve; });
  }));
  const view = render(<TreasuryDailyView />);
  await screen.findByText('Inflow 120');
  fireEvent.click(screen.getByRole('button', { name: /قفل اليوم/ }));
  expect(screen.getByText('Close panel')).toBeDefined();

  session.branch = 2;
  view.rerender(<TreasuryDailyView />);
  expect(screen.queryByText('Inflow 120')).toBeNull();
  expect(screen.queryByText('Close panel')).toBeNull();
  expect(session.previousSummarySignal?.aborted).toBe(true);
  expect((oldMovementsSignal as AbortSignal | null)?.aborted).toBe(true);
  await waitFor(() => expect(typeof finishNewSummary).toBe('function'));
  await act(async () => {
    finishOldMovements(response({ movements: [{ id: 1 }], pagination: {} }));
    finishNewSummary(response(data(45)));
  });
  await screen.findByText('Inflow 45');
  expect(screen.queryByText('Inflow 120')).toBeNull();
});


it('requests a compact period summary only when a permitted viewer expands the actual daily card', async () => {
  session.branch = 4;
  session.manager = true;
  const fetchMock = vi.fn((url: string) => {
    if (url === '/api/treasury/current') return Promise.resolve(response({ currentDay: { newDay: '2026-12-21' } }));
    if (url.includes('/movements')) return Promise.resolve(response({ movements: [], pagination: {} }));
    if (url.includes('/invoice-reconciliation')) return Promise.resolve(response({
      branchId: 4,
      periodSummary: {
        employeeInvoiceNet: 60, priorInvoiceServiceCash: 20, selectedPeriodServiceCash: 55,
        laterInvoiceServiceCash: 0, undatedInvoiceServiceCash: 0, serviceCash: 75, productCash: 25, totalCash: 100,
      },
    }));
    return Promise.resolve(response({
      ...data(100),
      incomeSources: [{ key: 'services', label: 'خدمات الصنايعية', amount: 75 }, { key: 'products', label: 'مبيعات المنتجات', amount: 25 }],
    }));
  });
  vi.stubGlobal('fetch', fetchMock);
  const view = render(<TreasuryDailyView />);
  const label = await screen.findByText('تفصيل إجمالي الوارد');
  expect(fetchMock.mock.calls.some(([url]) => url.includes('view=period-summary'))).toBe(false);
  const details = label.closest('details')!;
  expect(details.dir).toBe('rtl');
  act(() => {
    details.open = true;
    fireEvent(details, new Event('toggle'));
  });
  await screen.findByText('صافي خدمات فواتير الفترة');
  expect(screen.getByText('تحصيل فواتير خدمات من فترات سابقة')).toBeDefined();
  const request = fetchMock.mock.calls.find(([url]) => url.includes('view=period-summary'))?.[0];
  const params = new URL(request!, 'http://test.local').searchParams;
  expect(Object.fromEntries(params)).toEqual({
    newDay: '2026-12-21', dateFrom: '2026-12-21', dateTo: '2026-12-21',
    cashDateBasis: 'business-day', view: 'period-summary', expectedBranchId: '4',
  });
  session.manager = false;
  view.rerender(<TreasuryDailyView />);
  expect(screen.queryByText('صافي خدمات فواتير الفترة')).toBeNull();
  expect(await screen.findByText('مبيعات المنتجات')).toBeDefined();
});
