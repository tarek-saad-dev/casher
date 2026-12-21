// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react';
import { TREASURY_BRANCH_MISMATCH, TREASURY_BRANCH_MISMATCH_MESSAGE } from '@/lib/treasury/expectedBranch';
import { afterEach, expect, it, vi } from 'vitest';
import TreasuryClosePanel from '../TreasuryClosePanel';
import ShiftCloseReconPanel from '../ShiftCloseReconPanel';
import type { DailyTreasuryData, PaymentMethodBreakdown } from '@/lib/types/treasury';

const method: PaymentMethodBreakdown = {
  paymentMethodId: 1, paymentMethodKey: '1', paymentMethodName: 'نقدي',
  inflow: 120, outflow: 25, net: 95, transactionCount: 2, percentageOfTotal: 100,
  salesInflow: 120, incomeInflow: 0,
};
const sources = [{ key: 'services', label: 'خدمات الصنايعية', amount: 120 }] satisfies DailyTreasuryData['incomeSources'];
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('displays the existing day-close income detail without using it as counted cash', () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  render(<TreasuryClosePanel newDay="2026-12-21" paymentMethods={[method]}
    incomeSources={sources} totalInflow={120} onClose={vi.fn()} onSaved={vi.fn()} />);
  expect(screen.getByText('تفصيل إجمالي الوارد')).toBeDefined();
  expect(screen.getByText('خدمات الصنايعية')).toBeDefined();
  expect(screen.getByDisplayValue('95.00')).toBeDefined();
  expect(fetch).not.toHaveBeenCalled();
});

it('loads only the matching shift income detail and keeps the cash count based on net', async () => {
  const fetch = vi.fn(async () => ({ ok: true, json: async () => ({
    paymentMethods: [method], incomeSources: sources, summary: { totalInflow: 120 },
  }) }));
  vi.stubGlobal('fetch', fetch);
  render(<ShiftCloseReconPanel shiftMoveId={9} onClose={vi.fn()} onClosed={vi.fn()} />);
  expect(await screen.findByText('تفصيل إجمالي الوارد')).toBeDefined();
  expect(screen.getByText('خدمات الصنايعية')).toBeDefined();
  expect(screen.getByDisplayValue('95.00')).toBeDefined();
  expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/treasury/daily-summary?shiftMoveId=9&includeIncomeSources=1', { cache: 'no-store' });
});

it('does not retain income or count inputs when the newly requested close shift fails scope validation', async () => {
  let rejectNext!: () => void;
  const fetch = vi.fn((url: string) => url.includes('shiftMoveId=9') ? Promise.resolve({
    ok: true, json: async () => ({ paymentMethods: [method], incomeSources: sources, summary: { totalInflow: 120 } }),
  }) : new Promise(resolve => { rejectNext = () => resolve({
    ok: false, status: 409, json: async () => ({ code: TREASURY_BRANCH_MISMATCH, error: TREASURY_BRANCH_MISMATCH_MESSAGE }),
  }); }));
  vi.stubGlobal('fetch', fetch);
  const props = { onClose: vi.fn(), onClosed: vi.fn(), onBranchMismatch: vi.fn(), expectedBranchId: 4 };
  const view = render(<ShiftCloseReconPanel shiftMoveId={9} {...props} />);
  expect(await screen.findByText('تفصيل إجمالي الوارد')).toBeDefined();
  view.rerender(<ShiftCloseReconPanel shiftMoveId={10} {...props} />);
  expect(screen.queryByText('تفصيل إجمالي الوارد')).toBeNull();
  expect(screen.queryByDisplayValue('95.00')).toBeNull();
  await act(async () => rejectNext());
  expect(screen.getByText(TREASURY_BRANCH_MISMATCH_MESSAGE)).toBeDefined();
  expect(props.onBranchMismatch).toHaveBeenCalledOnce();
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([9, 10].map(id =>
    `/api/treasury/daily-summary?shiftMoveId=${id}&includeIncomeSources=1&expectedBranchId=4`));
});
