// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import TreasuryReceiptPartyButton from '../TreasuryReceiptPartyButton';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const props = { scope: 'dateFrom=2026-12-01&dateTo=2026-12-21', branchId: 4, receiptId: 13, methodId: 2 };

it('only fetches on deliberate click, with exact receipt, branch, range and method and no cache', async () => {
  const fetch = vi.fn(async (_url: string, _options: RequestInit) => ({ ok: true, json: async () => ({
    kind: 'proven', branchId: 4, receiptId: 13, rows: [{ reference: '#13', amount: 3,
      party: { role: 'beneficiary', displayName: 'مستفيد تجريبي' } }],
  }) }));
  vi.stubGlobal('fetch', fetch);
  render(<TreasuryReceiptPartyButton {...props} />);
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button'));
  expect(await screen.findByText('مستفيد تجريبي')).toBeDefined();
  const [url, opts] = fetch.mock.calls[0];
  expect(Object.fromEntries(new URL(url, 'http://local').searchParams)).toEqual({
    dateFrom: '2026-12-01', dateTo: '2026-12-21', expectedBranchId: '4', receiptId: '13', paymentMethodKey: '2',
  });
  expect(opts.cache).toBe('no-store');
});

it('does not render identity from a wrong branch response', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({
    kind: 'proven', branchId: 5, receiptId: 13, rows: [{ reference: '#13', amount: 3,
      party: { role: 'beneficiary', displayName: 'مستفيد تجريبي' } }],
  }) })));
  render(<TreasuryReceiptPartyButton {...props} />);
  fireEvent.click(screen.getByRole('button'));
  await screen.findByRole('status');
  expect(screen.queryByText('مستفيد تجريبي')).toBeNull();
});

it('withholds a settlement name when the proof amount changed since the list snapshot', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    kind: 'proven', branchId: 4, receiptId: 13, rows: [{ reference: '#13', amount: 9,
      party: { role: 'beneficiary', displayName: 'مستفيد تجريبي' } }],
  })));
  render(<TreasuryReceiptPartyButton {...props} autoLoad expectedAmountCents={300} />);
  await screen.findByText(/أطراف الحركة مش مؤكدة/);
  expect(screen.queryByText('مستفيد تجريبي')).toBeNull();
});
