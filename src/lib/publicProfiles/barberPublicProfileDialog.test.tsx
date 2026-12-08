// @vitest-environment happy-dom
import React from 'react';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { act,cleanup,fireEvent,render,screen,waitFor } from '@testing-library/react';
import BarberPublicProfileDialog from '@/components/hr/BarberPublicProfileDialog';

// Keep the real HR dialog controller and editor. Only replace portal/focus
// primitives, which require an actual browser for reliable accessibility proof.
vi.mock('@/components/ui/dialog',()=>({
 Dialog:({children}:{children:React.ReactNode})=><div role="dialog">{children}</div>,
 DialogContent:({children}:{children:React.ReactNode})=><div>{children}</div>,
 DialogHeader:({children}:{children:React.ReactNode})=><div>{children}</div>,
 DialogTitle:({children}:{children:React.ReactNode})=><h2>{children}</h2>,
 DialogDescription:({children}:{children:React.ReactNode})=><p>{children}</p>,
}));
const fetchMock=vi.fn();
const confirmMock=vi.fn();
const response=(body:object,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
const branches={ok:true,branches:[{branchId:1,branchName:'Gleem',shortName:null},{branchId:2,branchName:'Camp Caesar',shortName:null}]};
const profile=(bio:string,revision:number)=>({ok:true,profile:{shortBioAr:bio,specialtyServiceIds:[]},revision,published:false,services:[]});
const select=()=>screen.getByRole('combobox',{name:'الفرع'}) as HTMLSelectElement;
const employee={EmpID:11,EmpName:'Fixture Barber'};
beforeEach(()=>{fetchMock.mockReset();confirmMock.mockReset();vi.stubGlobal('fetch',fetchMock);vi.stubGlobal('confirm',confirmMock);});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
describe('HR public profile branch isolation (simulated DOM)',()=>{
 it('loads only the selected branch, preserves edits if switch is declined, and resets editor on confirmed switch',async()=>{
  const confirm=confirmMock.mockReturnValueOnce(false).mockReturnValueOnce(true);
  fetchMock.mockResolvedValueOnce(response(branches))
   .mockResolvedValueOnce(response(profile('Gleem fixture',2)))
   .mockResolvedValueOnce(response(profile('Camp Caesar fixture',5)))
   .mockResolvedValueOnce(response({ok:true,revision:6,published:false}));
  render(<BarberPublicProfileDialog employee={employee} onClose={()=>{}}/>);
  await screen.findByRole('combobox',{name:'الفرع'});
  expect(fetchMock).toHaveBeenCalledTimes(1);
  fireEvent.change(select(),{target:{value:'1'}});
  const bio=await screen.findByLabelText('وصف مختصر بالعربي') as HTMLInputElement;
  expect(bio.value).toBe('Gleem fixture');
  fireEvent.change(bio,{target:{value:'Unsaved Gleem edit'}});
  fireEvent.change(select(),{target:{value:'2'}});
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(select().value).toBe('1');expect(bio.value).toBe('Unsaved Gleem edit');
  expect(fetchMock).toHaveBeenCalledTimes(2);
  fireEvent.change(select(),{target:{value:'2'}});
  await waitFor(()=>expect((screen.getByLabelText('وصف مختصر بالعربي') as HTMLInputElement).value).toBe('Camp Caesar fixture'));
  expect(screen.queryByDisplayValue('Unsaved Gleem edit')).toBeNull();
  fireEvent.change(screen.getByLabelText('وصف مختصر بالعربي'),{target:{value:'New branch copy'}});
  fireEvent.click(screen.getByRole('button',{name:'حفظ المسودة'}));
  await screen.findByText('تم حفظ المسودة');
  expect(fetchMock.mock.calls[3][0]).toBe('/api/admin/branches/2/public-profile?empId=11');
  expect(JSON.parse(String((fetchMock.mock.calls[3][1] as RequestInit).body))).toMatchObject({action:'draft',expectedRevision:5,profile:{shortBioAr:'New branch copy'}});
 });
 it('aborts the old branch load and ignores its late response',async()=>{
  confirmMock.mockReturnValue(true);
  let resolveOld!:(v:Response)=>void;
  const old=new Promise<Response>(resolve=>{resolveOld=resolve;});
  fetchMock.mockResolvedValueOnce(response(branches)).mockReturnValueOnce(old)
   .mockResolvedValueOnce(response(profile('Current branch',4)));
  render(<BarberPublicProfileDialog employee={employee} onClose={()=>{}}/>);
  await screen.findByRole('combobox',{name:'الفرع'});
  fireEvent.change(select(),{target:{value:'1'}});
  await waitFor(()=>expect(fetchMock).toHaveBeenCalledTimes(2));
  const signal=(fetchMock.mock.calls[1][1] as RequestInit).signal;
  fireEvent.change(select(),{target:{value:'2'}});
  await screen.findByDisplayValue('Current branch');
  expect(signal?.aborted).toBe(true);
  await act(async()=>{resolveOld(response(profile('Late old branch',3)));await old;});
  expect(screen.queryByDisplayValue('Late old branch')).toBeNull();
  expect(screen.getByDisplayValue('Current branch')).toBeTruthy();
 });
 it('never mounts the editor or sends a PATCH if the branch list is denied',async()=>{
  fetchMock.mockResolvedValueOnce(response({ok:false,error:'غير مصرح'},403));
  render(<BarberPublicProfileDialog employee={employee} onClose={()=>{}}/>);
  expect((await screen.findByRole('alert')).textContent).toContain('غير مصرح');
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.queryByRole('button',{name:'حفظ المسودة'})).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(1);
 });
});
