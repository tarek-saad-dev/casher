import { MONTH_CARRYOVER_REF_PREFIX } from './employeeMonthCarryover';

export type CarryoverReportDirection = 'credit' | 'debit';
export type CarryoverReportRow = {
  id:number; employeeName:string; branchName:string; date:string; amount:number;
  direction:CarryoverReportDirection; reference:string; reversedEntry:boolean;
};
export type CarryoverReport = {
  from:string;to:string;direction:CarryoverReportDirection;
  total:number;rows:CarryoverReportRow[];
};
export function isValidCarryoverReportDate(value:string):boolean {
  if(!/^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value))return false;
  const parsed=new Date(value+'T00:00:00Z');
  return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===value;
}
export function buildCarryoverReport(
  from:string,to:string,direction:CarryoverReportDirection,rows:CarryoverReportRow[],
):CarryoverReport {
  if(!isValidCarryoverReportDate(from)||!isValidCarryoverReportDate(to)||from>to||
     !['credit','debit'].includes(direction))throw Error('فترة التقرير غير صالحة');
  const filtered=rows.filter(r=>r.direction===direction&&r.date>=from&&r.date<=to&&
    r.reference.startsWith(MONTH_CARRYOVER_REF_PREFIX)&&Number.isFinite(r.amount)&&r.amount>0);
  return {from,to,direction,rows:filtered,total:filtered.reduce((s,r)=>s+Math.round(r.amount*100),0)/100};
}
