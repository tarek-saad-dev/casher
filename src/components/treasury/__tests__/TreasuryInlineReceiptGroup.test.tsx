// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import TreasuryDailyIncomeSources from '../TreasuryDailyIncomeSources';

const totals = [
  { key: 'employee-funding', label: 'تمويل من موظف', amount: 1357 },
  { key: 'internal-payment-transfers', label: 'تحويل داخلي', amount: 2040 },
  { key: 'pending', label: 'قيد المراجعة', amount: 3645.38 },
];
const monthly = 'dateFrom=2026-12-01&dateTo=2026-12-21';
const options = { scope: monthly, branchId: 4, revision: 1, allowParty: true };
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('uses the same-color scoped rows after click and never requests names until the explicit second click', async () => {
  const fetch = vi.fn(async (url: string, _options: RequestInit) => Response.json(url.includes('receipt-party') ? {
    kind: 'proven', branchId: 4, receiptId: 20, rows: [{ reference: '#20', amount: 100,
      party: { role: 'payer', displayName: 'دافع تجريبي' } }],
  } : { branchId: 4, group: 'employee', offset: 0, count: 1, rows: [{
    id: 20, date: '2026-12-21', treatment: 'employee-funding', methodId: 3, amountCents: 10000, canCheckParty: true,
  }] }));
  vi.stubGlobal('fetch', fetch);
  const { container } = render(<TreasuryDailyIncomeSources sources={totals} professionalSources={totals}
    total={7042.38} inlineReceipts={options} />);
  expect(fetch).not.toHaveBeenCalled();
  const details = container.querySelector('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
  expect(fetch).not.toHaveBeenCalled();
  const group = within(container.querySelector('[data-cash-in-section="employee"]') as HTMLElement);
  const expand = group.getByRole('button', { name: 'عرض تفاصيل الحركات' });
  expect(expand.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(expand);
  expect(expand.getAttribute('aria-expanded')).toBe('true');
  const lookup = await group.findByRole('button', { name: 'عرض الطرف المثبت' });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][0]).toContain(monthly + '&expectedBranchId=4&inlineGroup=employee');
  expect(fetch.mock.calls[0][1].cache).toBe('no-store');
  expect(screen.queryByText('دافع تجريبي')).toBeNull();
  fireEvent.click(lookup);
  expect(await group.findByText('دافع تجريبي')).toBeDefined();
  expect(fetch.mock.calls[1][0]).toContain('receiptId=20');
  expect(fetch.mock.calls[1][0]).toContain('paymentMethodKey=3');
  expect(screen.getAllByText('٧٬٠٤٢٫٣٨')).toHaveLength(1);
  fireEvent.click(group.getByRole('button', { name: 'إخفاء تفاصيل الحركات' }));
  expect(screen.queryByText('دافع تجريبي')).toBeNull();
});

it('shows cross-reference only for confirmed review rows in same scope, not a duplicate settlement amount', async () => {
  const fetch = vi.fn(async () => Response.json({ branchId: 4, group: 'cash', offset: 0, count: 1,
    hasReviewSettlements: true, rows: [{ id: 31, date: '2026-12-21', treatment: 'internal-payment-transfer',
      methodId: 2, amountCents: 194000, pairedReceiptId: 32, canCheckParty: false }] }));
  vi.stubGlobal('fetch', fetch);
  const { container } = render(<TreasuryDailyIncomeSources sources={totals} professionalSources={totals}
    total={7042.38} inlineReceipts={{ ...options, allowParty: false }} />);
  const details = container.querySelector('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
  const cash = within(container.querySelector('[data-cash-in-section="cash"]') as HTMLElement);
  fireEvent.click(cash.getByRole('button', { name: 'عرض تفاصيل الحركات' }));
  const link = await cash.findByRole('link', { name: 'تسويات قيد المراجعة، خارج الإجمالي ده' });
  expect(link.getAttribute('href')).toBe('#' + container.querySelector('[data-cash-in-section="review"]')?.id);
  expect(cash.queryByRole('button', { name: 'عرض الطرف المثبت' })).toBeNull();
  expect(cash.queryByText('٣٬٦٤٥٫٣٨')).toBeNull();
});
