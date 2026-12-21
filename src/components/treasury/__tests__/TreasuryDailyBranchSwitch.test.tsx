// @vitest-environment happy-dom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ branch: 1, previousSummarySignal: null as AbortSignal | null }));
vi.mock('@/hooks/useSession', () => ({ useSession: () => ({
  viewBranch: { branchId: session.branch }, activeBranch: { branchId: session.branch }, shift: null, refresh: vi.fn(),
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
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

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
