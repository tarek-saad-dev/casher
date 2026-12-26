// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import TreasuryHoldBreakdown from '../TreasuryHoldBreakdown';

const filters = { newDay: '2026-12-21', dateFrom: '2026-12-01', dateTo: '2026-12-21', shiftMoveId: 9, userId: 8 };
const amount = (n: number) => new Intl.NumberFormat('ar-EG-u-nu-latn', {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
}).format(n);
const respond = (employeeEntitlements: number) => ({
  ok: true, json: async () => ({ employeeEntitlements, employeeAdvancesReceivable: 7.25, treasuryTotal: 1000, netProfit: 870.45 }),
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('shows ledger balances independently, not money held or a cash-minus-payables profit', async () => {
  const fetch = vi.fn(async () => respond(129.55));
  vi.stubGlobal('fetch', fetch);
  const { container } = render(<TreasuryHoldBreakdown filters={filters} />);
  expect((await screen.findByText(amount(129.55))).closest('section')?.dir).toBe('rtl');
  expect(screen.getByText(amount(7.25))).toBeDefined();
  expect(screen.getByText('أرصدة دائنة للموظفين')).toBeDefined();
  expect(screen.getByText('أرصدة مدينة على الموظفين')).toBeDefined();
  expect(screen.getByText(/ما بتبينش إجمالي المستحقات المتراكمة/)).toBeDefined();
  expect(screen.getByText(/الوردية والكاشير بيحددوا حركات الخزنة فقط/)).toBeDefined();
  expect(container.textContent).not.toContain('صافي الربح الفعلي');
  expect(container.textContent).not.toContain('محتجز');
  expect(container.textContent).not.toContain(amount(870.45));
  expect(container.textContent).not.toContain(amount(1000));
  const [url, request] = (fetch.mock.calls as unknown as [string, RequestInit][])[0];
  expect(Object.fromEntries(new URL(url, 'http://local').searchParams)).toEqual({
    newDay: '2026-12-21', dateFrom: '2026-12-01', dateTo: '2026-12-21', shiftMoveId: '9', userId: '8',
  });
  expect(request.cache).toBe('no-store');
});

it('never shows a previous filter balance as current and cancels a stale read', async () => {
  let nextResponse!: (value: ReturnType<typeof respond>) => void;
  const fetch = vi.fn((_url: string, _request: RequestInit) => Promise.resolve(respond(129.55)))
    .mockImplementationOnce(async () => respond(129.55))
    .mockImplementationOnce(() => new Promise(resolve => { nextResponse = resolve; }));
  vi.stubGlobal('fetch', fetch);
  const view = render(<TreasuryHoldBreakdown filters={filters} />);
  await screen.findByText(amount(129.55));
  view.rerender(<TreasuryHoldBreakdown filters={{ ...filters, newDay: '2026-12-22', dateFrom: null, dateTo: null }} />);
  expect(screen.queryByText(amount(129.55))).toBeNull();
  expect(fetch.mock.calls[0][1].signal?.aborted).toBe(true);
  await act(async () => nextResponse(respond(10.75)));
  expect(await screen.findByText(amount(10.75))).toBeDefined();
});

it('leaves amounts blank if the ledger response is incomplete instead of inferring a zero', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ treasuryTotal: 999, netProfit: 900 }) })));
  render(<TreasuryHoldBreakdown filters={{ ...filters, dateFrom: null, dateTo: null, newDay: null }} />);
  expect(await screen.findByRole('alert')).toBeDefined();
  expect(screen.queryByText(amount(0))).toBeNull();
});

it('keeps the asserted branch on ledger reads and ignores a stale branch mismatch', async () => {
  const rejectBranch = vi.fn();
  let finishOld!: (value: { ok: boolean; status: number }) => void;
  const fetch = vi.fn((_url: string, _init: RequestInit) => Promise.resolve({ ok: false, status: 409 }))
    .mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }));
  vi.stubGlobal('fetch', fetch);
  const view = render(<TreasuryHoldBreakdown filters={filters} expectedBranchId={4} onBranchMismatch={rejectBranch} />);
  view.rerender(<TreasuryHoldBreakdown filters={filters} expectedBranchId={9} onBranchMismatch={rejectBranch} />);
  await screen.findByRole('alert');
  expect(rejectBranch).toHaveBeenCalledOnce();
  expect(fetch.mock.calls.map(([url]) => new URL(url, 'http://local').searchParams.get('expectedBranchId'))).toEqual(['4', '9']);
  expect(fetch.mock.calls[0][1].signal?.aborted).toBe(true);
  await act(async () => finishOld({ ok: false, status: 409 }));
  expect(rejectBranch).toHaveBeenCalledOnce();
  expect(screen.queryByText(amount(0))).toBeNull();
});
