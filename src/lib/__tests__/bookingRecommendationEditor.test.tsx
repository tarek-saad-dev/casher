// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import BookingRecommendationEditor from '@/components/catalog/BookingRecommendationEditor';

const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
describe('booking recommendation admin editor',()=>{
 it('sets rank with previous value and confirms the saved value, separately from ordinary service edits',async()=>{
  const fetchMock=vi.fn().mockResolvedValueOnce(json({available:true,eligible:true,rank:null}))
    .mockResolvedValueOnce(json({ok:true,rank:1}));
  vi.stubGlobal('fetch',fetchMock);
  render(<BookingRecommendationEditor serviceId={17}/>);
  const rank=await screen.findByRole('spinbutton',{name:'ترتيب التوصية'});
  fireEvent.change(rank,{target:{value:'1'}});
  fireEvent.click(screen.getByRole('button',{name:'حفظ التوصية'}));
  await screen.findByText('تم حفظ التوصية');
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(fetchMock.mock.calls[1][0]).toBe('/api/services/17/booking-recommendation');
  expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({rank:1,expectedRank:null});
  expect(rank).toHaveValue(1);
 });
 it('can clear a persisted rank for a service that is no longer eligible',async()=>{
  const fetchMock=vi.fn().mockResolvedValueOnce(json({available:true,eligible:false,rank:2}))
    .mockResolvedValueOnce(json({ok:true,rank:null}));
  vi.stubGlobal('fetch',fetchMock);
  render(<BookingRecommendationEditor serviceId={17}/>);
  const rank=await screen.findByRole('spinbutton',{name:'ترتيب التوصية'});
  fireEvent.change(rank,{target:{value:''}});
  fireEvent.click(screen.getByRole('button',{name:'حفظ التوصية'}));
  await screen.findByText('تم حفظ التوصية');
  expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({rank:null,expectedRank:2});
 });
 it('does not offer a write when migration has not been enabled',async()=>{
  const fetchMock=vi.fn().mockResolvedValueOnce(json({available:false}));
  vi.stubGlobal('fetch',fetchMock);
  render(<BookingRecommendationEditor serviceId={17}/>);
  await screen.findByText('إعداد التوصية غير متاح بعد');
  expect(screen.queryByRole('button',{name:'حفظ التوصية'})).not.toBeInTheDocument();
  expect(fetchMock).toHaveBeenCalledTimes(1);
 });
 it('surfaces a stale update without silently retrying or treating it as saved',async()=>{
  const fetchMock=vi.fn().mockResolvedValueOnce(json({available:true,eligible:true,rank:2}))
    .mockResolvedValueOnce(json({error:'تغيرت التوصية؛ أعد تحميل الإعداد'},409));
  vi.stubGlobal('fetch',fetchMock);
  render(<BookingRecommendationEditor serviceId={17}/>);
  const rank=await screen.findByRole('spinbutton',{name:'ترتيب التوصية'});
  fireEvent.change(rank,{target:{value:'1'}});
  fireEvent.click(screen.getByRole('button',{name:'حفظ التوصية'}));
  await screen.findByText('تغيرت التوصية؛ أعد تحميل الإعداد');
  await waitFor(()=>expect(screen.getByRole('button',{name:'حفظ التوصية'})).toBeDisabled());
  expect(fetchMock).toHaveBeenCalledTimes(2);
 });
});
