// @vitest-environment happy-dom
import React from 'react';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { cleanup,render,screen,waitFor,within } from '@testing-library/react';
import PayrollCarryoverReport from '../PayrollCarryoverReport';
import type { CarryoverReport } from '@/lib/hr/employeeMonthCarryoverReport';

const fetchMock=vi.fn<typeof fetch>();
const from='2026-11-01',to='2026-11-30';
const ref='MonthCarryover:12345678-1234-1234-1234-123456789abc';
const report:CarryoverReport={from,to,direction:'debit',total:2098.83,rows:[
  {id:1,employeeName:'موظف تجريبي',branchName:'جليم',date:to,amount:2098.83,direction:'debit',reference:ref,reversedEntry:false},
]};
const reply=(data:CarryoverReport)=>new Response(JSON.stringify(data),{status:200});
beforeEach(()=>{fetchMock.mockReset();vi.stubGlobal('fetch',fetchMock);});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
describe('PayrollCarryoverReport view',()=>{
  it('renders the expense separately with the existing ledger reference and no cash editing controls',async()=>{
    fetchMock.mockResolvedValueOnce(reply(report));
    render(<PayrollCarryoverReport from={from} to={to} direction="debit"/>);
    const section=await screen.findByRole('region',{name:'مصروف دفتري — ترحيل مستحقات'});
    await within(section).findByText('موظف تجريبي');
    expect(within(section).getByText(ref)).toBeTruthy();
    expect(within(section).getByText(/لا تدخل في إجمالي حركة الخزنة/)).toBeTruthy();
    expect(within(section).queryByRole('button')).toBeNull();
    expect(fetchMock.mock.calls[0][0]).toBe('/api/reports/payroll-carryover?from=2026-11-01&to=2026-11-30&direction=debit');
  });
  it('hides the panel when the report or HR permission is denied',async()=>{
    fetchMock.mockResolvedValueOnce(new Response(null,{status:403}));
    render(<PayrollCarryoverReport from={from} to={to} direction="debit"/>);
    await waitFor(()=>expect(screen.queryByRole('region')).toBeNull());
    expect(screen.queryByText('موظف تجريبي')).toBeNull();
  });
  it('aborts the stale request and does not show its result after a period change',async()=>{
    let resolveOld:(value:Response)=>void=()=>{};
    const old=new Promise<Response>(resolve=>{resolveOld=resolve;});
    fetchMock.mockReturnValueOnce(old).mockResolvedValueOnce(reply({
      from:'2026-12-01',to:'2026-12-31',direction:'credit',total:100,
      rows:[{...report.rows[0],id:2,date:'2026-12-01',amount:100,direction:'credit',employeeName:'موظف ديسمبر'}],
    }));
    const view=render(<PayrollCarryoverReport from={from} to={to} direction="debit"/>);
    view.rerender(<PayrollCarryoverReport from="2026-12-01" to="2026-12-31" direction="credit"/>);
    await screen.findByText('موظف ديسمبر');
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    resolveOld(reply(report));
    await old;
    expect(screen.queryByText('موظف تجريبي')).toBeNull();
    expect(screen.getByText('موظف ديسمبر')).toBeTruthy();
  });
  it('labels a compensating reversal and displays an empty period without inventing entries',async()=>{
    fetchMock.mockResolvedValueOnce(reply({...report,rows:[{...report.rows[0],reference:ref+':reverse',reversedEntry:true}]}));
    const view=render(<PayrollCarryoverReport from={from} to={to} direction="debit"/>);
    await screen.findByText('عكس ترحيل');
    fetchMock.mockResolvedValueOnce(reply({...report,from:'2026-10-01',to:'2026-10-31',rows:[],total:0}));
    view.rerender(<PayrollCarryoverReport from="2026-10-01" to="2026-10-31" direction="debit"/>);
    await screen.findByText('لا توجد قيود ترحيل في الفترة المحددة.');
    expect(screen.queryByText('عكس ترحيل')).toBeNull();
  });
});
