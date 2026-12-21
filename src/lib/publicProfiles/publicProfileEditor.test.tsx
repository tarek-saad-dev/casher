// @vitest-environment happy-dom
import React from 'react';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { cleanup,fireEvent,render,screen,waitFor } from '@testing-library/react';
import PublicProfileEditor from '@/components/admin/PublicProfileEditor';

const fetchMock=vi.fn();
const ok=(body:object,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
const initial=(over:object={})=>({ok:true,profile:null,revision:0,published:false,services:[],...over});
const button=(name:string)=>screen.getByRole('button',{name}) as HTMLButtonElement;
const review=()=>screen.getByLabelText(/راجعت صحة البيانات/);
const command=(index:number)=>JSON.parse(String((fetchMock.mock.calls[index]?.[1] as RequestInit)?.body));
beforeEach(()=>{fetchMock.mockReset();vi.stubGlobal('fetch',fetchMock);});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});

describe('public profile editor interaction (simulated DOM, no server)',()=>{
 it('saves a branch draft, requires explicit review, publishes saved revision and revokes approval',async()=>{
  fetchMock.mockResolvedValueOnce(ok(initial()))
   .mockResolvedValueOnce(ok({ok:true,revision:1,published:false}))
   .mockResolvedValueOnce(ok({ok:true,revision:2,published:true}))
   .mockResolvedValueOnce(ok({ok:true,revision:3,published:false}));
  render(<PublicProfileEditor branchId={1}/>);
  const address=await screen.findByLabelText('العنوان بالإنجليزي');
  expect(button('اعتماد للنشر').disabled).toBe(true);
  fireEvent.change(address,{target:{value:'Alexandria'}});
  fireEvent.change(screen.getByLabelText('خط العرض'),{target:{value:'31.23'}});
  fireEvent.change(screen.getByLabelText('خط الطول'),{target:{value:'29.95'}});
  expect(screen.getByRole('link',{name:/راجع الموقع/}).getAttribute('href')).toBe('https://www.google.com/maps/dir/?api=1&destination=31.23%2C29.95');
  fireEvent.click(button('حفظ المسودة'));
  await screen.findByText('تم حفظ المسودة');
  expect(command(1)).toMatchObject({action:'draft',expectedRevision:0,profile:{addressEn:'Alexandria',coordinates:{latitude:31.23,longitude:29.95}}});
  expect(button('اعتماد للنشر').disabled).toBe(true);
  fireEvent.click(review());
  expect(button('اعتماد للنشر').disabled).toBe(false);
  fireEvent.click(button('اعتماد للنشر'));
  await screen.findByText('تم اعتماد النسخة للنشر');
  expect(command(2)).toEqual({action:'publish',expectedRevision:1,reviewed:true});
  fireEvent.click(button('إلغاء الاعتماد'));
  await screen.findByText('تم إلغاء الاعتماد');
  expect(command(3)).toEqual({action:'unpublish',expectedRevision:2});
  expect(button('اعتماد للنشر').disabled).toBe(true);
  expect(fetchMock.mock.calls.every(c=>c[0]==='/api/admin/branches/1/public-profile')).toBe(true);
 });
 it('keeps conflicting edits and resets the approval checkbox after changes',async()=>{
  fetchMock.mockResolvedValueOnce(ok(initial({profile:{addressEn:'Old address'},revision:4})))
   .mockResolvedValueOnce(ok({ok:false,code:'CONFLICT',error:'تم تعديل البيانات. أعد تحميلها قبل الحفظ.'},409));
  render(<PublicProfileEditor branchId={1}/>);
  const address=await screen.findByLabelText('العنوان بالإنجليزي') as HTMLInputElement;
  fireEvent.click(review());
  expect(button('اعتماد للنشر').disabled).toBe(false);
  fireEvent.change(address,{target:{value:'My edited address'}});
  expect(button('اعتماد للنشر').disabled).toBe(true);
  fireEvent.click(button('حفظ المسودة'));
  await screen.findByRole('alert');
  expect(address.value).toBe('My edited address');
  expect(command(1)).toMatchObject({action:'draft',expectedRevision:4});
  expect(button('اعتماد للنشر').disabled).toBe(true);
 });
 it('rejects incomplete coordinates and invalid overnight hours without sending a write',async()=>{
  fetchMock.mockResolvedValueOnce(ok(initial())).mockResolvedValueOnce(ok({ok:true,revision:1,published:false}));
  render(<PublicProfileEditor branchId={1}/>);
  const latitude=await screen.findByLabelText('خط العرض');
  fireEvent.change(latitude,{target:{value:'31.23'}});
  fireEvent.click(button('حفظ المسودة'));
  expect((await screen.findByRole('alert')).textContent).toContain('أدخل خط العرض وخط الطول معًا');
  expect(fetchMock).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByLabelText('خط الطول'),{target:{value:'29.95'}});
  fireEvent.click(screen.getByLabelText('تحديد مواعيد العرض الأسبوعية'));
  fireEvent.click(screen.getByLabelText('السبت'));
  fireEvent.change(screen.getByLabelText('السبت فتح'),{target:{value:'11:30'}});
  fireEvent.change(screen.getByLabelText('السبت إغلاق'),{target:{value:'02:00'}});
  fireEvent.click(button('حفظ المسودة'));
  expect((await screen.findByRole('alert')).textContent).toContain('weeklyHours.sat');
  expect(fetchMock).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByLabelText('اليوم التالي'));
  fireEvent.click(button('حفظ المسودة'));
  await screen.findByText('تم حفظ المسودة');
  expect(command(1)).toMatchObject({action:'draft',profile:{weeklyHours:{sat:{opens:'11:30',closes:'02:00',closesNextDay:true},sun:null}}});
 });
 it('keeps the editor closed on unavailable storage and recovers only after a successful retry',async()=>{
  fetchMock.mockResolvedValueOnce(ok({ok:false,error:'بيانات الموقع غير جاهزة بعد'},503))
   .mockResolvedValueOnce(ok(initial({revision:2,profile:{addressEn:'Verified fixture'}})));
  render(<PublicProfileEditor branchId={1}/>);
  expect((await screen.findByRole('alert')).textContent).toContain('غير جاهزة');
  expect(screen.queryByRole('button',{name:'حفظ المسودة'})).toBeNull();
  fireEvent.click(button('إعادة المحاولة'));
  const address=await screen.findByLabelText('العنوان بالإنجليزي') as HTMLInputElement;
  expect(address.value).toBe('Verified fixture');
  expect(button('اعتماد للنشر').disabled).toBe(true);
  expect(fetchMock.mock.calls.every(c=>!(c[1] as RequestInit)?.method)).toBe(true);
 });
 it('uses the current barber catalog and removes stale specialty IDs before saving',async()=>{
  fetchMock.mockResolvedValueOnce(ok(initial({revision:3,profile:{specialtyServiceIds:[99]},
    services:[{id:9,name:'قص الشعر'},{id:10,name:'تهذيب اللحية'}]})))
   .mockResolvedValueOnce(ok({ok:true,revision:4,published:false}));
  render(<PublicProfileEditor branchId={2} empId={11}/>);
  const stale=await screen.findByLabelText(/خدمة لم تعد متاحة #99/);
  fireEvent.click(stale);
  fireEvent.click(screen.getByLabelText('قص الشعر'));
  fireEvent.change(screen.getByLabelText('وصف مختصر بالعربي'),{target:{value:'قص الشعر'}});
  fireEvent.click(button('حفظ المسودة'));
  await waitFor(()=>expect(fetchMock).toHaveBeenCalledTimes(2));
  await screen.findByText('تم حفظ المسودة');
  expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/admin/branches/2/public-profile?empId=11');
  expect(command(1)).toMatchObject({action:'draft',expectedRevision:3,profile:{shortBioAr:'قص الشعر',specialtyServiceIds:[9]}});
 });
 it('limits approved specialties to twenty and allows replacing a selection',async()=>{
  const services=Array.from({length:21},(_,i)=>({id:i+1,name:'Fixture service '+String(i+1).padStart(2,'0')}));
  fetchMock.mockResolvedValueOnce(ok(initial({revision:3,profile:{specialtyServiceIds:services.slice(0,20).map(s=>s.id)},services})))
   .mockResolvedValueOnce(ok({ok:true,revision:4,published:false}));
  render(<PublicProfileEditor branchId={2} empId={11}/>);
  const extra=await screen.findByLabelText('Fixture service 21') as HTMLInputElement;
  expect(extra.disabled).toBe(true);
  expect(screen.getByText('التخصصات المعتمدة (20/20)')).toBeTruthy();
  fireEvent.click(screen.getByLabelText('Fixture service 01'));
  expect(extra.disabled).toBe(false);
  fireEvent.click(extra);
  expect(screen.getByText('التخصصات المعتمدة (20/20)')).toBeTruthy();
  fireEvent.click(button('حفظ المسودة'));
  await screen.findByText('تم حفظ المسودة');
  expect(command(1)).toMatchObject({action:'draft',expectedRevision:3,profile:{specialtyServiceIds:services.slice(1).map(s=>s.id)}});
 });
 it('keeps unsaved barber edits after a failed PATCH and retries the same revision',async()=>{
  fetchMock.mockResolvedValueOnce(ok(initial({revision:5,profile:{shortBioAr:'Saved fixture',specialtyServiceIds:[]}})))
   .mockResolvedValueOnce(ok({ok:false,error:'تعذر الحفظ مؤقتًا'},503))
   .mockResolvedValueOnce(ok({ok:true,revision:6,published:false}));
  render(<PublicProfileEditor branchId={2} empId={11}/>);
  const bio=await screen.findByLabelText('وصف مختصر بالعربي') as HTMLTextAreaElement;
  fireEvent.change(bio,{target:{value:'Unsaved fixture'}});
  fireEvent.click(button('حفظ المسودة'));
  expect((await screen.findByRole('alert')).textContent).toContain('تعذر الحفظ مؤقتًا');
  expect(bio.value).toBe('Unsaved fixture');
  expect(button('اعتماد للنشر').disabled).toBe(true);
  expect(command(1)).toMatchObject({action:'draft',expectedRevision:5,profile:{shortBioAr:'Unsaved fixture'}});
  fireEvent.click(button('حفظ المسودة'));
  await screen.findByText('تم حفظ المسودة');
  expect(command(2)).toEqual(command(1));
  expect(button('اعتماد للنشر').disabled).toBe(true);
 });

});
