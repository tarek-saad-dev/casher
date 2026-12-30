import 'server-only';
import type {Transaction,Request as SqlRequest} from 'mssql';
import {sql} from '@/lib/db';
import {lockUnifiedExpenseCreditScope} from './unifiedEmployeeExpenseCreditDraft';
import {readUnifiedEmployeeExpenseDraftBalance} from './unifiedEmployeeExpenseSqlDraft';
import {executeTypedAttendanceDeductionDraft,type AttendanceDeductionActor} from './unifiedEmployeePayrollDeductionSqlDraft';
import {enqueueUnifiedAttendanceNoticeDraft,type AttendanceNoticeIntent} from './unifiedAttendanceNoticeDraft';
import type {EmployeeExpenseScope} from './unifiedEmployeeExpenseAllocation';
type Key={empId:number;branchId:number;workDate:string};
export type UnifiedLateCaseActor={actor:AttendanceDeductionActor;tenantId?:string};
export type LateCaseDraftDb={request:()=>SqlRequest;deferNotice?:(notice:AttendanceNoticeIntent)=>Promise<void>};
const fail=(m:string):never=>{throw Error(m);};
const pos=(v:unknown)=>{const n=Number(v);if(v==null||!Number.isSafeInteger(n)||n<=0)return fail('Invalid attendance proof identity');return n;};
const exact=(v:unknown)=>{const n=Number(v);if(v==null||!Number.isSafeInteger(n)||n<0)return fail('Invalid attendance amount');return n;};
export async function prepareUnifiedLateCaseScopeDraft(tx:Transaction,key:Key,context:UnifiedLateCaseActor){
 if(!/^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(key.workDate)||key.workDate.slice(0,7)<'2026-12')return fail('Invalid current attendance accounting scope');
 if(context.actor.kind==='user')pos(context.actor.userId);else if(context.actor.kind!=='attendance-system'||context.actor.userId!==null)return fail('Unproved attendance actor');
 const r=await new sql.Request(tx).input('branch',sql.Int,key.branchId).input('emp',sql.Int,key.empId).query(`
 SELECT TOP(2) loc.TenantId FROM dbo.Location loc WITH(HOLDLOCK) JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=@emp AND e.TenantId=loc.TenantId
 WHERE loc.LegacyBranchId=@branch;`);
 if(r.recordset.length!==1)return fail('Attendance tenant and branch ambiguous');
 const tenantId=String(r.recordset[0].TenantId);if(context.tenantId&&context.tenantId.toLowerCase()!==tenantId.toLowerCase())return fail('Attendance tenant mismatch');
 const scope={tenantId,branchId:key.branchId,employeeId:key.empId,payrollMonth:key.workDate.slice(0,7)};
 await lockUnifiedExpenseCreditScope(tx,scope);return scope;
}
async function active(tx:Transaction,s:EmployeeExpenseScope,date:string){
 const r=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,s.tenantId).input('branch',sql.Int,s.branchId).input('emp',sql.Int,s.employeeId).input('month',sql.Char(7),s.payrollMonth).input('date',sql.Date,date).query(`
 SELECT TOP(2) l.ID,l.AttendanceID,l.Amount*100 AS Minor FROM dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK)
 JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=l.EmpID AND e.TenantId=@tenant
 WHERE l.BranchID=@branch AND l.EmpID=@emp AND l.EntryDate=@date AND l.PayrollMonth=@month AND l.EntryReason=N'deduction' AND l.RefType=N'LateDeductionAttendance'
  AND l.RefID=l.AttendanceID AND l.EntryDirection=N'debit' AND l.CashMoveID IS NULL AND l.IsVoided=0;`);
 if(r.recordset.length>1)return fail('Multiple typed attendance debits for one day');
 const row=r.recordset[0];return row?{ledgerId:pos(row.ID),attendanceId:pos(row.AttendanceID),amountMinor:exact(row.Minor)}:null;
}
/** Actual case callback mutates the canonical ledger and case exactly once.
 * Prepare/complete proof around it; no external provider callback here. */
export async function runUnifiedLateCaseDraft<T>(tx:Transaction,scope:EmployeeExpenseScope,key:Key,context:UnifiedLateCaseActor,callback:(db:LateCaseDraftDb)=>Promise<T>){
 const old=await active(tx,scope,key.workDate),balanceBefore=await readUnifiedEmployeeExpenseDraftBalance(tx,scope),notices:AttendanceNoticeIntent[]=[];
 const value=await callback({request:()=>new sql.Request(tx),deferNotice:async notice=>{notices.push(notice);}});
 const current=await active(tx,scope,key.workDate);
 if(old&&current&&old.attendanceId!==current.attendanceId)return fail('Attendance identity changed across canonical case');
 if(old&&current&&old.ledgerId!==current.ledgerId)return fail('Active attendance debit changed identity');
 if((old?.amountMinor??0)!==(current?.amountMinor??0)){
   const attendanceId=current?.attendanceId??old?.attendanceId,ledgerId=current?.ledgerId??old?.ledgerId;
   if(!attendanceId||!ledgerId)return fail('Typed attendance movement identity unavailable');
   await executeTypedAttendanceDeductionDraft(tx,{scope,attendanceId,workDate:key.workDate,afterMinor:current?.amountMinor??0,actor:context.actor,
    authorizeScopedCase:async()=>{},prepared:{old,balanceBefore},postCanonicalDeduction:async()=>({ledgerEntryId:ledgerId})});
 }else if(await readUnifiedEmployeeExpenseDraftBalance(tx,scope)!==balanceBefore)return fail('Attendance case changed unrelated ledger balance');
 const ids:number[]=[];
 for(const n of notices){const id=await enqueueUnifiedAttendanceNoticeDraft(tx,scope,key.workDate,n);if(id&&!ids.includes(id))ids.push(id);}
 return{value,noticeIds:ids};
}
