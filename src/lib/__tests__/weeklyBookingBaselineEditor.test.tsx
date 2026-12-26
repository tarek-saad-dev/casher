// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { WeeklyScheduleLayerControl } from '@/components/admin/workforce/layer-controls/WeeklyScheduleLayerControl';

const asOf = '2026-12-26';
const names = ['الأحد','الإثنين','الثلاثاء','الأربعاء','الخميس','الجمعة','السبت'];
const permanent = names.map((dayNameAr, dayOfWeek) => ({
  dayOfWeek, dayNameAr, globalResult: { branchId: 3, startTime: '13:00', endTime: '00:00', canReceiveBookings: false },
  isGlobalDayOff: false, conflict: null,
}));
const effective = permanent.map(d => d.dayOfWeek === 3
  ? { ...d, globalResult: { branchId: 3, startTime:'17:00', endTime:'01:00', canReceiveBookings:true } }
  : { ...d, globalResult: { ...d.globalResult, endTime:'01:00', canReceiveBookings:true } });
const data = {
  employee: {empName:'موظف تجريبي',defaultCheckInTime:'13:00',defaultCheckOutTime:'00:00'},
  assignedBranches: [{branchId:3,branchCode:'CAMP_CAESAR',branchName:'كامب شيزار',defaultOpenTime:'13:00',defaultCloseTime:'00:00'}],
  days:effective, weeklyDays:permanent, weeklyEffectiveFrom:asOf, weeklyRevision:'fixture-revision',
  weekStart:'2026-12-20',
};
function mockFetch(){
  const fetcher = vi.fn(async (_url:string, init?:RequestInit)=>({
    ok:true, json:async()=>init?.method==='PUT'?{ok:true}:data,
  })); vi.stubGlobal('fetch',fetcher); return fetcher;
}
afterEach(()=>{cleanup(); vi.unstubAllGlobals();});
describe('permanent week editor does not copy effective daily plan',()=>{
  it('uses one baseline date and exact saved times including midnight; does not infer branch defaults',async()=>{
    mockFetch(); const view=render(<WeeklyScheduleLayerControl empId={42} employeeName="موظف" onSaved={vi.fn()}/>);
    await screen.findByText('الأربعاء');
    expect((view.container.querySelector('input[type=date]') as HTMLInputElement).value).toBe(asOf);
    const ends=Array.from(view.container.querySelectorAll('input[type=time]')).map(e=>(e as HTMLInputElement).value);
    expect(ends).toEqual(Array.from({length:7},()=>['13:00','00:00']).flat());
  });
  it('saves only the explicitly edited weekday and keeps booking eligibility false',async()=>{
    const fetcher=mockFetch(); const view=render(<WeeklyScheduleLayerControl empId={42} employeeName="موظف" onSaved={vi.fn()}/>);
    await screen.findByText('الأربعاء');
    const times=view.container.querySelectorAll('input[type=time]');
    fireEvent.change(times[0],{target:{value:'14:00'}});
    fireEvent.click(screen.getByRole('button',{name:'حفظ الجدول الأسبوعي'}));
    await waitFor(()=>expect(fetcher.mock.calls.some(c=>c[1]?.method==='PUT')).toBe(true));
    const payload=JSON.parse(String(fetcher.mock.calls.find(c=>c[1]?.method==='PUT')![1]!.body));
    expect(payload.changedDayOfWeeks).toEqual([0]);
    expect(payload.weeklyRevision).toBe('fixture-revision');
    expect(payload.days[0]).toMatchObject({startTime:'14:00',endTime:'00:00',canReceiveBookings:false});
    expect(payload.days[3]).toMatchObject({startTime:'13:00',endTime:'00:00',canReceiveBookings:false});
    expect(payload.allowAffectingBookings).not.toBe(true);
  });
  it('main page reads the same isolated baseline contract',()=>{
    const page=readFileSync(join(process.cwd(),'src/app/admin/hr/employees/[empId]/branch-schedule/page.tsx'),'utf8');
    expect(page).toContain('weeklyDays');
    expect(page).toContain('changedDayOfWeeks');
    expect(page).not.toContain('(data.days || []).map');
  });
});
