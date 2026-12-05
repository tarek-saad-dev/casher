import { describe,expect,it } from 'vitest';
import { buildCarryoverReport,isValidCarryoverReportDate,type CarryoverReportRow } from '../employeeMonthCarryoverReport';
const ref='MonthCarryover:12345678-1234-1234-1234-123456789abc';
const row=(id:number,date:string,direction:'credit'|'debit',amount:number,reference=ref):CarryoverReportRow=>({
  id,date,direction,amount,reference,employeeName:'Test',branchName:'Test branch',reversedEntry:reference.endsWith(':reverse'),
});
describe('noncash carryover reports',()=>{
  const entries=[row(1,'2026-11-30','debit',2098.83),row(2,'2026-12-01','credit',2098.83),row(3,'2026-12-01','credit',50,'EmpBranchSettlement')];
  it('shows source expense only in the old month and destination income only in the selected month',()=>{
    expect(buildCarryoverReport('2026-11-01','2026-11-30','debit',entries)).toMatchObject({total:2098.83,rows:[entries[0]]});
    expect(buildCarryoverReport('2026-12-01','2026-12-31','credit',entries)).toMatchObject({total:2098.83,rows:[entries[1]]});
    expect(buildCarryoverReport('2026-11-01','2026-11-30','credit',entries).total).toBe(0);
  });
  it('shows compensating reversal in the opposite direction without erasing original rows',()=>{
    const rev=[...entries,row(4,'2026-11-30','credit',2098.83,ref+':reverse'),row(5,'2026-12-01','debit',2098.83,ref+':reverse')];
    expect(buildCarryoverReport('2026-11-01','2026-11-30','credit',rev).rows[0]).toMatchObject({id:4,reversedEntry:true});
    expect(buildCarryoverReport('2026-12-01','2026-12-31','debit',rev).rows[0]).toMatchObject({id:5,reversedEntry:true});
  });
  it('validates calendar dates and sums integer cents',()=>{
    expect(isValidCarryoverReportDate('2028-02-29')).toBe(true);
    for(const date of ['2026-02-29','2026-04-31','2026-13-01','2026-1-01',''])expect(isValidCarryoverReportDate(date)).toBe(false);
    expect(()=>buildCarryoverReport('2026-12-31','2026-12-01','credit',entries)).toThrow();
    expect(buildCarryoverReport('2026-12-01','2026-12-01','credit',[row(1,'2026-12-01','credit',0.1),row(2,'2026-12-01','credit',0.2)]).total).toBe(0.3);
  });
});
