// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

const physical={...method,inflow:0,outflow:450,net:-450};
const preview={basis:'physical_signed_movements',branchId:4,shiftMoveId:9,paymentMethods:[physical]};
it('day-close obtains signed physical preview; report detail is not counted cash', async () => {
  const fetch = vi.fn(async (url:string,options?:RequestInit) => ({ok:true,json:async()=>url.includes('reconciliation-preview')?{...preview,shiftMoveId:null}:{success:true}}));
  vi.stubGlobal('fetch',fetch);
  const saved=vi.fn();
  render(<TreasuryClosePanel newDay="2026-12-21" paymentMethods={[method]} incomeSources={sources}
    totalInflow={120} expectedBranchId={4} onClose={vi.fn()} onSaved={saved}/>);
  expect(screen.getByText('تفصيل إجمالي الوارد')).toBeDefined();
  expect(screen.getByText('خدمات الصنايعية')).toBeDefined();
  expect(await screen.findByDisplayValue('-450.00')).toBeDefined();
  expect(screen.queryByDisplayValue('95.00')).toBeNull();
  expect(fetch).toHaveBeenCalledWith('/api/treasury/reconciliation-preview?newDay=2026-12-21&expectedBranchId=4',{cache:'no-store'});
  fireEvent.change(screen.getByPlaceholderText('أدخل سبب تقفيل اليوم...'),{target:{value:'QA actual signed movement'}});
  fireEvent.click(screen.getByRole('button',{name:'حفظ القفل'}));
  await waitFor(()=>expect(saved).toHaveBeenCalledOnce());
  const post=fetch.mock.calls.find(([url])=>url==='/api/treasury/reconciliation?expectedBranchId=4')!;
  expect(JSON.parse(String(post[1]?.body)).reconciliations).toEqual([{paymentMethodId:1,systemAmount:-450,countedAmount:-450}]);
});
it('shift-close retains live income detail but submits signed negative physical refund', async()=>{
  const fetch=vi.fn(async (url:string,options?:RequestInit)=>({ok:true,json:async()=>url.includes('reconciliation-preview')?preview:url.includes('daily-summary')?{
    paymentMethods:[method],incomeSources:sources,summary:{totalInflow:120}}:{success:true}}));
  vi.stubGlobal('fetch',fetch);
  const closed=vi.fn();
  render(<ShiftCloseReconPanel shiftMoveId={9} onClose={vi.fn()} onClosed={closed}/>);
  expect(await screen.findByText('تفصيل إجمالي الوارد')).toBeDefined();
  expect(screen.getByText('خدمات الصنايعية')).toBeDefined();
  expect(await screen.findByDisplayValue('-450.00')).toBeDefined();
  expect(screen.queryByDisplayValue('95.00')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:/^قفل الوردية$/}));
  await waitFor(()=>expect(closed).toHaveBeenCalledOnce());
  expect(fetch.mock.calls.map(([url])=>url)).toEqual([
    '/api/treasury/daily-summary?shiftMoveId=9&includeIncomeSources=1',
    '/api/treasury/reconciliation-preview?shiftMoveId=9',
    '/api/treasury/shift-reconciliation'
  ]);
  const post=fetch.mock.calls[2];
  expect(JSON.parse(String(post[1]?.body)).reconciliations).toEqual([{paymentMethodId:1,systemAmount:-450,countedAmount:-450}]);
});
it('does not retain income or count inputs when the newly requested close shift fails scope validation', async () => {
  let rejectNext!: () => void;
  const fetch = vi.fn((url: string) => url.includes('shiftMoveId=9') ? Promise.resolve({
    ok: true, json: async () => url.includes('reconciliation-preview')?preview:{ paymentMethods: [method], incomeSources: sources, summary: { totalInflow: 120 } },
  }) : new Promise(resolve => { rejectNext = () => resolve({
    ok: false, status: 409, json: async () => ({ code: TREASURY_BRANCH_MISMATCH, error: TREASURY_BRANCH_MISMATCH_MESSAGE }),
  }); }));
  vi.stubGlobal('fetch', fetch);
  const props = { onClose: vi.fn(), onClosed: vi.fn(), onBranchMismatch: vi.fn(), expectedBranchId: 4 };
  const view = render(<ShiftCloseReconPanel shiftMoveId={9} {...props} />);
  expect(await screen.findByDisplayValue('-450.00')).toBeDefined();
  view.rerender(<ShiftCloseReconPanel shiftMoveId={10} {...props} />);
  expect(screen.queryByText('تفصيل إجمالي الوارد')).toBeNull();
  expect(screen.queryByDisplayValue('-450.00')).toBeNull();
  await act(async () => rejectNext());
  expect(screen.getByText(TREASURY_BRANCH_MISMATCH_MESSAGE)).toBeDefined();
  expect(props.onBranchMismatch).toHaveBeenCalledOnce();
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    '/api/treasury/daily-summary?shiftMoveId=9&includeIncomeSources=1&expectedBranchId=4',
    '/api/treasury/reconciliation-preview?shiftMoveId=9&expectedBranchId=4',
    '/api/treasury/daily-summary?shiftMoveId=10&includeIncomeSources=1&expectedBranchId=4'
  ]);
});
