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
vi.mock('@/components/treasury/TreasuryFiltersBar', () => ({ default: ({ onFilterChange }: { onFilterChange: (filters: object) => void }) => (
  <><button onClick={() => onFilterChange({ newDay: null, dateFrom: '2026-12-01', dateTo: '2026-12-21', shiftMoveId: null, userId: null })}>change scope</button>
  <button onClick={() => onFilterChange({ newDay: '2026-12-21', dateFrom: null, dateTo: null, shiftMoveId: 9, userId: 7 })}>narrow scope</button>
  <button onClick={() => onFilterChange({ newDay: '2026-12-21', dateFrom: null, dateTo: null, shiftMoveId: null, userId: null })}>full scope</button></>
) }));
vi.mock('@/components/treasury/TreasuryHoldBreakdown', () => ({ default: () => null }));
vi.mock('@/components/treasury/PaymentMethodBreakdownTable', () => ({ default: () => null }));
vi.mock('@/components/treasury/TreasuryMovementsTable', () => ({ default: () => null }));
vi.mock('@/components/treasury/TreasuryClosePanel', () => ({ default: ({
  incomeSources, totalInflow,
}: { incomeSources?: { key: string }[]; totalInflow?: number }) => (
  <div><span>Close panel</span><span>{incomeSources?.map(source => source.key).join(',')}:{totalInflow}</span></div>
) }));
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
    if (url.startsWith('/api/treasury/current?')) return Promise.resolve(response({ currentDay: { newDay: '2026-12-21' } }));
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
    if (url.startsWith('/api/treasury/current?')) return Promise.resolve(response({ currentDay: { newDay: '2026-12-21' } }));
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


it('restores audited manager routes and exact closing breakdown without replacing the past-date menu', async () => {
  session.branch = 4;
  session.manager = true;
  const fetchMock = vi.fn((url: string) => {
    if (url.startsWith('/api/treasury/current?')) return Promise.resolve(response({ currentDay: { newDay: '2026-12-21' } }));
    if (url.includes('/movements')) return Promise.resolve(response({ movements: [], pagination: {} }));
    return Promise.resolve(response(data(120)));
  });
  vi.stubGlobal('fetch', fetchMock);
  render(<TreasuryDailyView />);
  const audit = await screen.findByRole('link', { name: 'مراجعة إيصالات الخزنة' });
  expect(audit.getAttribute('href')).toBe('/treasury/daily/receipt-audit?newDay=2026-12-21');
  expect(screen.getByRole('link', { name: 'مطابقة الفواتير والخزنة' }).getAttribute('href')).toContain('cashDateBasis=business-day');
  expect(screen.getByRole('button', { name: /حركة بتاريخ سابق|حركة سابقة/ })).toHaveProperty('type', 'button');
  fireEvent.click(screen.getByRole('button', { name: 'قفل اليوم' }));
  expect(screen.getByText('products:120')).toBeDefined();
  const urls = fetchMock.mock.calls.map(([url]) => url);
  expect(urls.some(url => url.includes('/movements') && url.includes('groupInternalTransfers=1'))).toBe(true);
  expect(urls.some(url => url.includes('includeProfessionalIncomeGroups=1') && url.includes('expectedBranchId=4'))).toBe(true);
});

it('restores ordinary cash-in groups for cashier without issuing any privileged drilldown scope', async () => {
  session.branch = 4;
  const fetchMock = vi.fn((url: string) => {
    if (url.startsWith('/api/treasury/current?')) return Promise.resolve(response({ currentDay: { newDay: '2026-12-21' }, currentShift: { shiftMoveId: 6 } }));
    if (url.includes('/movements')) return Promise.resolve(response({ movements: [], pagination: {} }));
    return Promise.resolve(response(data(120)));
  });
  vi.stubGlobal('fetch', fetchMock);
  render(<TreasuryDailyView canCloseDay={false} canCloseShift canTransfer={false}
    canAddPastRevenue={false} canAddPastExpense={false} canDeleteMove={false} />);
  expect(await screen.findByText('تفصيل إجمالي الوارد')).toBeDefined();
  expect(screen.queryByRole('link', { name: /مراجعة إيصالات الخزنة|مطابقة الفواتير والخزنة/ })).toBeNull();
  const urls = fetchMock.mock.calls.map(([url]) => url);
  expect(urls.some(url => url.includes('includeIncomeSources=1') && url.includes('shiftMoveId=6'))).toBe(true);
  expect(urls.some(url => url.includes('includeProfessionalIncomeGroups=1') || url.includes('/invoice-reconciliation'))).toBe(false);
});

const mismatch = { ok: false, status: 409, json: async () => ({ code: 'TREASURY_BRANCH_MISMATCH' }) };

it('does not expose totals or the close action while the signed cashier scope mismatches the view', async () => {
  session.branch = 4;
  const fetchMock = vi.fn(async (_url: string) => mismatch);
  vi.stubGlobal('fetch', fetchMock);
  render(<TreasuryDailyView canCloseDay={false} canCloseShift defaultShiftMoveId={6}
    canTransfer={false} canAddPastRevenue={false} canAddPastExpense={false} />);
  expect(await screen.findByText(/الفرع المعروض لا يطابق جلسة الخزنة/)).toBeDefined();
  expect(screen.queryByText(/Inflow/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'قفل الوردية' })).toBeNull();
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/api/treasury/current?expectedBranchId=4',
    expect.objectContaining({ cache: 'no-store' }));
});

it('invalidates visible financial data if the independently scoped movements response rejects', async () => {
  session.branch = 4;
  session.manager = true;
  let rejectMovements!: () => void;
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    expect(url).toContain('expectedBranchId=4');
    if (url.includes('/current')) return Promise.resolve(response({ currentDay: { newDay: '2026-12-21' } }));
    if (url.includes('/movements')) return new Promise(resolve => { rejectMovements = () => resolve(mismatch); });
    return Promise.resolve(response(data(120)));
  }));
  render(<TreasuryDailyView />);
  expect(await screen.findByText('Inflow 120')).toBeDefined();
  await act(async () => rejectMovements());
  expect(screen.getByText(/الفرع المعروض لا يطابق جلسة الخزنة/)).toBeDefined();
  expect(screen.queryByText('Inflow 120')).toBeNull();
  expect(screen.queryByRole('link', { name: 'مراجعة إيصالات الخزنة' })).toBeNull();
});

it('hides links until the new filter has its own successful summary', async () => {
  session.branch = 4;
  session.manager = true;
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    if (url.includes('/current')) return Promise.resolve(response({ currentDay: { newDay: '2026-12-21' } }));
    if (url.includes('/movements')) return Promise.resolve(response({ movements: [], pagination: {} }));
    if (url.includes('dateFrom=')) return new Promise(() => {});
    return Promise.resolve(response(data(120)));
  }));
  render(<TreasuryDailyView />);
  expect(await screen.findByRole('link', { name: 'مراجعة إيصالات الخزنة' })).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: 'change scope' }));
  expect(screen.queryByRole('link', { name: 'مراجعة إيصالات الخزنة' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'مطابقة الفواتير والخزنة' })).toBeNull();
});

it('requires the unfiltered business day before opening manager day close', async () => {
  session.branch = 4;
  session.manager = true;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.includes('/current')) return response({ currentDay: { newDay: '2026-12-21' } });
    if (url.includes('/movements')) return response({ movements: [], pagination: {} });
    return response(data(120));
  }));
  render(<TreasuryDailyView />);
  await screen.findByRole('button', { name: 'قفل اليوم' });
  for (const label of ['change scope', 'narrow scope']) {
    fireEvent.click(screen.getByRole('button', { name: label }));
    const close = await screen.findByRole<HTMLButtonElement>('button', { name: 'قفل اليوم' });
    expect(close.disabled).toBe(true);
    expect(screen.getByText(/وشيل فلاتر الفترة والوردية والمستخدم/)).toBeDefined();
    fireEvent.click(close);
    expect(screen.queryByText('Close panel')).toBeNull();
  }
  fireEvent.click(screen.getByRole('button', { name: 'full scope' }));
  const close = await screen.findByRole<HTMLButtonElement>('button', { name: 'قفل اليوم' });
  expect(close.disabled).toBe(false);
  fireEvent.click(close);
  expect(screen.getByText('Close panel')).toBeDefined();
});
