// @vitest-environment happy-dom
import React from 'react';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { act,cleanup,fireEvent,render,screen,waitFor,within } from '@testing-library/react';
import GrowthPage from '@/app/admin/growth/page';
import { setViewBranchSwitchUi } from '@/lib/branch/viewBranchSwitchUi';

const state=vi.hoisted(()=>({session:{isAuthenticated:true,user:{UserID:3},activeBranch:{branchId:7,branchCode:'GLEEM'},viewBranch:{branchId:7,branchCode:'GLEEM'},loading:false}}));
vi.mock('@/hooks/useSession',()=>({useSession:()=>state.session}));
const fetchMock=vi.fn();
const counts={bookings:3,completed:1,noShow:0,cancelled:0,invoiceLinked:1};
const period={from:'2026-11-01',through:'2026-11-30',currentMonth:'2026-12'};
const available={status:'available',period,attributed:2,unattributed:1,
 totals:{bookings:3,confirmed:1,cancelled:0,completed:1,invoiceLinked:1},
 groups:[{source:'google',medium:'organic',campaign:'gbp_gleem',bookings:2,confirmed:1,cancelled:0,completed:1,invoiceLinked:1},
 {source:'unattributed',medium:'unknown',campaign:'none',bookings:1,confirmed:0,cancelled:0,completed:0,invoiceLinked:0}]};
const report=(id=7,code='GLEEM',name='Gleem',marketing:object={status:'disabled',period})=>({
 ok:true,branch:{id,code,name},period:{...period,days:30,timeZone:'Africa/Cairo'},
 generatedAt:'2026-12-08T12:00:00Z',totals:counts,bySource:[{source:'online',...counts}],byStatus:{completed:1},marketing});
const response=(body:object)=>new Response(JSON.stringify(body),{status:200,headers:{'Content-Type':'application/json'}});
const section=()=>screen.getByRole('region',{name:'مصادر التسويق حسب الشهر'});

beforeEach(()=>{
 state.session={isAuthenticated:true,user:{UserID:3},activeBranch:{branchId:7,branchCode:'GLEEM'},viewBranch:{branchId:7,branchCode:'GLEEM'},loading:false};
 setViewBranchSwitchUi(false);fetchMock.mockReset();vi.stubGlobal('fetch',fetchMock);
});
afterEach(()=>{cleanup();setViewBranchSwitchUi(false);vi.unstubAllGlobals();});

describe('Growth monthly attribution UI (simulated DOM)',()=>{
 it('distinguishes disabled/unavailable from an actual empty report',async()=>{
  fetchMock.mockResolvedValueOnce(response(report()))
   .mockResolvedValueOnce(response(report(7,'GLEEM','Gleem',{status:'unavailable',period})))
   .mockResolvedValueOnce(response(report(7,'GLEEM','Gleem',{status:'available',period,attributed:0,unattributed:0,totals:{bookings:0},groups:[]})));
  render(<GrowthPage/>);
  await screen.findByText('تقرير مصادر التسويق لم يُفعّل بعد.');
  expect(within(section()).queryByRole('table')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'تحديث التقرير'}));
  await screen.findByText('بيانات التسويق غير متاحة حاليًا.');
  expect(within(section()).queryByRole('table')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'تحديث التقرير'}));
  await screen.findByText('لا توجد حجوزات في هذا الشهر.');
  expect(within(section()).getByRole('table')).toBeTruthy();
 });
 it('can request the current month and render the selected period',async()=>{
  fetchMock.mockResolvedValueOnce(response(report(7,'GLEEM','Gleem',available)))
   .mockResolvedValueOnce(response(report(7,'GLEEM','Gleem',{...available,period:{from:'2026-12-01',through:'2026-12-31',currentMonth:'2026-12'}})));
  render(<GrowthPage/>);
  await screen.findByText('gbp_gleem');
  const input=screen.getByLabelText('شهر موعد الحجز') as HTMLInputElement;
  expect(input.value).toBe('2026-11');
  fireEvent.change(input,{target:{value:'2026-12'}});
  await waitFor(()=>expect(fetchMock).toHaveBeenLastCalledWith('/api/admin/growth?days=30&month=2026-12',expect.any(Object)));
  await screen.findByText('2026-12-01 – 2026-12-31');
  expect(input.value).toBe('2026-12');
 });
 it('clears old branch marketing and ignores a late response while switching branches',async()=>{
  let resolveOld!:(v:Response)=>void;
  const old=new Promise<Response>(resolve=>{resolveOld=resolve;});
  fetchMock.mockResolvedValueOnce(response(report(7,'GLEEM','Gleem',available)))
   .mockReturnValueOnce(old)
   .mockResolvedValueOnce(response(report(8,'CAMP_CAESAR','Camp Caesar',{...available,groups:[{...available.groups[0],campaign:'gbp_camp_caesar'}]})));
  const {rerender}=render(<GrowthPage/>);
  await screen.findByText('gbp_gleem');
  fireEvent.click(screen.getByRole('button',{name:'تحديث التقرير'}));
  await waitFor(()=>expect(fetchMock).toHaveBeenCalledTimes(2));
  const signal=(fetchMock.mock.calls[1]?.[1] as RequestInit).signal;
  act(()=>setViewBranchSwitchUi(true,'Camp Caesar'));
  expect(screen.queryByText('gbp_gleem')).toBeNull();
  expect(signal?.aborted).toBe(true);
  state.session={...state.session,activeBranch:{branchId:8,branchCode:'CAMP_CAESAR'},viewBranch:{branchId:8,branchCode:'CAMP_CAESAR'}};
  rerender(<GrowthPage/>);
  act(()=>setViewBranchSwitchUi(false));
  await screen.findByText('gbp_camp_caesar');
  await act(async()=>{resolveOld(response(report(7,'GLEEM','Gleem',available)));await old;});
  expect(screen.queryByText('gbp_gleem')).toBeNull();
  expect(screen.getByText('gbp_camp_caesar')).toBeTruthy();
 });
 it('rejects a successful HTTP response with a mismatched active branch',async()=>{
  fetchMock.mockResolvedValueOnce(response(report(8,'CAMP_CAESAR','Camp Caesar',available)));
  render(<GrowthPage/>);
  await screen.findByRole('alert');
  expect(screen.queryByText('gbp_gleem')).toBeNull();
  expect(within(section()).queryByRole('table')).toBeNull();
 });
});
