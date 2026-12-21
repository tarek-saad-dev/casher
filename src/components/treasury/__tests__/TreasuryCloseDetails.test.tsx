// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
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
  expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/treasury/daily-summary?shiftMoveId=9&includeIncomeSources=1');
});
