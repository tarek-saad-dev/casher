import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {createHash} from 'node:crypto';
import {lockUnifiedExpenseCreditScope} from './unifiedEmployeeExpenseCreditDraft';
import {readFreshCreditInitialDebt} from './unifiedEmployeeInitialCreditDebtDraft';
import type {EmployeeExpenseScope} from './unifiedEmployeeExpenseAllocation';
const fail=(m:string):never=>{throw Object.assign(new Error(m),{statusCode:409});};
const exact=(v:unknown)=>{const n=Number(v);if(v==null||!Number.isSafeInteger(n)||n<0)return fail('Invalid exact additional target proof');return n;};
const pos=(v:unknown)=>{const n=exact(v);if(n<=0)return fail('Invalid additional target identity');return n;};
const bind=(tx:Transaction,s:EmployeeExpenseScope)=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,s.tenantId).input('branch',sql.Int,s.branchId).input('emp',sql.Int,s.employeeId).input('month',sql.Char(7),s.payrollMonth);
/** One explicit intended additional target earns one noncash ordinary bonus
 * credit. Same exact key returns original totals, no new ledger/credit/cash. */
export async function postAdditionalTargetSourceDraft(tx:Transaction,s:EmployeeExpenseScope,i:{requestKey:string;workDate:string;amountMinor:number;actorUserId:number;notes:string}){
 if(!/^[A-Za-z0-9_-]{8,80}$/.test(i.requestKey)||!i.workDate.startsWith(s.payrollMonth+'-')||i.notes.length>500)return fail('Invalid additional target request identity');
 pos(i.amountMinor);pos(i.actorUserId);
 const fingerprint=createHash('sha256').update(JSON.stringify([s.tenantId.toLowerCase(),s.branchId,s.employeeId,s.payrollMonth,i.workDate,i.amountMinor,i.actorUserId,i.notes])).digest();
 await bind(tx,s).input('key',sql.NVarChar(80),i.requestKey).query(`
 IF @@TRANCOUNT=0 OR XACT_STATE()<>1 THROW 51686,'Additional target requires existing transaction',1;
 DECLARE @r int,@resource nvarchar(255);
 SET @resource=N'EmployeeManualTarget:'+LOWER(CONVERT(nvarchar(36),@tenant))+N':'+CONVERT(nvarchar(20),@branch)+N':'+@key;
 EXEC @r=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
 IF @r<0 THROW 51687,'Additional target request lock unavailable',1;`);
 await lockUnifiedExpenseCreditScope(tx,s);
 const previous=await bind(tx,s).input('key',sql.NVarChar(80),i.requestKey).query(`
 SELECT TOP(2) p.IntentHash,p.EmpID,p.PayrollMonth,p.AmountMinor,p.ActorUserID,p.LedgerEntryID,p.PreviousDayMinor,p.PreviousMonthMinor,
  CASE WHEN l.ID=p.LedgerEntryID AND l.IsVoided=0 AND l.EntryDirection=N'credit' AND l.EntryReason=N'bonus' AND l.RefType=N'AdditionalTarget'
   AND l.RefID IS NULL AND l.CashMoveID IS NULL AND l.AttendanceID IS NULL AND l.Amount*100=p.AmountMinor AND l.CreatedByUserID=p.ActorUserID AND l.EntryDate=p.WorkDate
   AND src.SourceSliceID=p.SourceSliceID AND src.SourceKind=N'bonus' AND src.CostCenter=N'ordinary-payroll' AND src.CreditLedgerEntryID=p.LedgerEntryID AND src.CreditMinor=p.AmountMinor THEN 1 ELSE 0 END Exact
 FROM dbo.EmployeeExpenseManualTargetRequest p WITH(UPDLOCK,HOLDLOCK)
 LEFT JOIN dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK) ON l.ID=p.LedgerEntryID AND l.EmpID=p.EmpID AND l.BranchID=p.BranchID AND l.PayrollMonth=p.PayrollMonth
 LEFT JOIN dbo.EmployeeExpenseAllocationSource src WITH(HOLDLOCK) ON src.SourceSliceID=p.SourceSliceID AND src.TenantID=p.TenantID AND src.BranchID=p.BranchID AND src.EmpID=p.EmpID AND src.PayrollMonth=p.PayrollMonth
 WHERE p.TenantID=@tenant AND p.BranchID=@branch AND p.RequestKey=@key;`);
 if(previous.recordset.length){
   const p=previous.recordset[0];
   if(previous.recordset.length!==1||!p.Exact||!Buffer.from(p.IntentHash).equals(fingerprint)||pos(p.EmpID)!==s.employeeId||String(p.PayrollMonth)!==s.payrollMonth||pos(p.ActorUserID)!==i.actorUserId||pos(p.AmountMinor)!==i.amountMinor)return fail('مفتاح منع التكرار مستخدم بطلب مختلف أو قيد غير مطابق');
   return{ledgerEntryId:pos(p.LedgerEntryID),previousDayTargetTotal:exact(p.PreviousDayMinor)/100,newDayTargetTotal:(exact(p.PreviousDayMinor)+i.amountMinor)/100,monthTargetTotalAfter:(exact(p.PreviousMonthMinor)+i.amountMinor)/100,idempotentReplay:true};
 }
 const current=await bind(tx,s).input('date',sql.Date,i.workDate).query(`
 SELECT COALESCE(SUM(CASE WHEN l.EntryDate=@date THEN CONVERT(decimal(38,0),l.Amount*100) ELSE 0 END),0) DayMinor,
  COALESCE(SUM(CONVERT(decimal(38,0),l.Amount*100)),0) MonthMinor
 FROM dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK) JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=l.EmpID AND e.TenantId=@tenant
 WHERE l.BranchID=@branch AND l.EmpID=@emp AND l.IsVoided=0 AND l.EntryDirection=N'credit' AND l.EntryReason IN(N'target',N'commission',N'bonus')
  AND l.EntryDate>=CONVERT(date,@month+N'-01') AND l.EntryDate<=@date;`);
 const day=exact(current.recordset[0]?.DayMinor),month=exact(current.recordset[0]?.MonthMinor);
 if(!Number.isSafeInteger(day+i.amountMinor)||!Number.isSafeInteger(month+i.amountMinor))return fail('Additional target total exceeds exact range');
 const q=await bind(tx,s).input('date',sql.Date,i.workDate).input('amount',sql.Decimal(12,2),i.amountMinor/100).input('actor',sql.Int,i.actorUserId).input('notes',sql.NVarChar(500),i.notes).query(`
 INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,CashMoveID,AttendanceID,Notes,IsVoided,CreatedByUserID,CreatedAt)
 OUTPUT INSERTED.ID VALUES(@branch,@emp,@date,N'credit',N'bonus',@amount,@month,N'AdditionalTarget',NULL,NULL,NULL,@notes,0,@actor,SYSDATETIME());`);
 const ledger=pos(q.recordset[0]?.ID),initial=await readFreshCreditInitialDebt(tx,s,i.amountMinor);
 const captured=await bind(tx,s).input('ledger',sql.Int,ledger).input('date',sql.Date,i.workDate).input('amount',sql.BigInt,i.amountMinor).input('actor',sql.Int,i.actorUserId)
 .input('before',sql.BigInt,initial.beforeMinor).input('after',sql.BigInt,initial.afterMinor).input('debt',sql.BigInt,initial.debtAbsorbedMinor).query(`
 INSERT dbo.EmployeeExpenseAllocationSource(TenantID,BranchID,EmpID,PayrollMonth,CreditLedgerEntryID,CreditMinor,Ordinal,OriginalSliceMinor,SourceKind,CostCenter,OriginCreditEntryID,OriginBranchID,OriginPayrollMonth,ActorUserID,InitialBalanceBeforeMinor,InitialBalanceAfterMinor,InitialDebtAbsorbedMinor)
 OUTPUT INSERTED.SourceSliceID
 SELECT @tenant,@branch,@emp,@month,l.ID,@amount,1,@amount,N'bonus',N'ordinary-payroll',l.ID,@branch,@month,@actor,@before,@after,@debt
 FROM dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK)
 WHERE l.ID=@ledger AND l.BranchID=@branch AND l.EmpID=@emp AND l.PayrollMonth=@month AND l.EntryDate=@date AND l.EntryReason=N'bonus' AND l.EntryDirection=N'credit'
  AND l.RefType=N'AdditionalTarget' AND l.RefID IS NULL AND l.CashMoveID IS NULL AND l.AttendanceID IS NULL AND l.IsVoided=0 AND l.Amount*100=@amount AND l.CreatedByUserID=@actor;`);
 if(captured.recordset.length!==1)return fail('Additional target credit source proof unavailable');
 await bind(tx,s).input('key',sql.NVarChar(80),i.requestKey).input('hash',sql.VarBinary(32),fingerprint).input('date',sql.Date,i.workDate).input('ledger',sql.Int,ledger)
 .input('slice',sql.BigInt,pos(captured.recordset[0].SourceSliceID)).input('amount',sql.BigInt,i.amountMinor).input('day',sql.BigInt,day).input('monthBefore',sql.BigInt,month).input('actor',sql.Int,i.actorUserId).query(`
 INSERT dbo.EmployeeExpenseManualTargetRequest(TenantID,BranchID,EmpID,PayrollMonth,WorkDate,RequestKey,IntentHash,LedgerEntryID,SourceSliceID,AmountMinor,PreviousDayMinor,PreviousMonthMinor,ActorUserID)
 VALUES(@tenant,@branch,@emp,@month,@date,@key,@hash,@ledger,@slice,@amount,@day,@monthBefore,@actor);`);
 return{ledgerEntryId:ledger,previousDayTargetTotal:day/100,newDayTargetTotal:(day+i.amountMinor)/100,monthTargetTotalAfter:(month+i.amountMinor)/100,idempotentReplay:false};
}
