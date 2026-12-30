import 'server-only';
import type {ConnectionPool,Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {createHash} from 'node:crypto';
import type {EmployeeExpenseScope} from './unifiedEmployeeExpenseAllocation';
export type AttendanceNoticeIntent={caseId:number;empId:number;branchId:number;text:string;event:string};
type ProviderResult={sent:boolean;skipped?:boolean;reason?:string};
type Sender=(p:{empId:number;branchId:number;text:string;metadata:Record<string,unknown>})=>Promise<ProviderResult>;
const fail=(m:string):never=>{throw Error(m);};
const exact=(v:unknown)=>{const n=Number(v);if(v==null||!Number.isSafeInteger(n)||n<0)return fail('Invalid attendance notice evidence');return n;};
const pos=(v:unknown)=>{const n=exact(v);if(n<=0)return fail('Invalid attendance notice ID');return n;};
const bind=(tx:Transaction,s:EmployeeExpenseScope)=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,s.tenantId).input('branch',sql.Int,s.branchId).input('emp',sql.Int,s.employeeId).input('month',sql.Char(7),s.payrollMonth);
/** Intent is recorded only after exact financial case proof, before commit.
 * A positive legacy debit without revision does not get retrospective notices. */
export async function enqueueUnifiedAttendanceNoticeDraft(tx:Transaction,s:EmployeeExpenseScope,workDate:string,n:AttendanceNoticeIntent){
 if(n.empId!==s.employeeId||n.branchId!==s.branchId||!n.event.trim()||n.event.length>80||!n.text.trim()||n.text.length>2000)return fail('Invalid notice scope');
 const q=await bind(tx,s).input('case',sql.Int,n.caseId).input('date',sql.Date,workDate).query(`
 SELECT TOP(2)c.CaseID,c.AttendanceID,c.Status,c.LateMinutes,c.Amount*100 AS Minor,c.LedgerEntryID,r.RevisionID,r.AfterMinor,r.LedgerEntryID RevisionLedger
 FROM dbo.TblEmpLateDeductionCase c WITH(UPDLOCK,HOLDLOCK)
 JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=c.EmpID AND e.TenantId=@tenant
 OUTER APPLY(SELECT TOP(1) RevisionID,AfterMinor,LedgerEntryID FROM dbo.EmployeeExpensePayrollDeductionRevision WITH(HOLDLOCK)
  WHERE TenantID=@tenant AND BranchID=@branch AND EmpID=@emp AND PayrollMonth=@month AND AttendanceID=c.AttendanceID ORDER BY RevisionNumber DESC) r
 WHERE c.CaseID=@case AND c.EmpID=@emp AND c.BranchID=@branch AND c.WorkDate=@date;`);
 if(q.recordset.length!==1)return fail('Attendance notice case not proved');
 const c=q.recordset[0],attendance=pos(c.AttendanceID),amount=c.Minor==null?null:exact(c.Minor),revision=c.RevisionID==null?null:pos(c.RevisionID);
 if((amount??0)>0&&(!revision||exact(c.AfterMinor)!==amount||pos(c.RevisionLedger)!==pos(c.LedgerEntryID)))return null;
 if(revision&&exact(c.AfterMinor)!==(amount??0))return fail('Attendance notice revision no longer matches case');
 const late=exact(c.LateMinutes),status=String(c.Status),key=createHash('sha256').update(JSON.stringify([s.tenantId.toLowerCase(),s.branchId,s.employeeId,workDate,attendance,n.caseId,revision,status,late,amount,n.event,n.text])).digest();
 const old=await bind(tx,s).input('key',sql.VarBinary(32),key).query(`SELECT TOP(2) NoticeID,NoticeState FROM dbo.EmployeeExpenseAttendanceNotice WITH(UPDLOCK,HOLDLOCK) WHERE TenantID=@tenant AND NoticeKey=@key;`);
 if(old.recordset.length>1)return fail('Duplicate notice intent');
 if(old.recordset.length)return old.recordset[0].NoticeState==='pending'?pos(old.recordset[0].NoticeID):null;
 const r=await bind(tx,s).input('key',sql.VarBinary(32),key).input('date',sql.Date,workDate).input('att',sql.Int,attendance).input('case',sql.Int,n.caseId)
 .input('revision',sql.BigInt,revision).input('event',sql.NVarChar(80),n.event).input('text',sql.NVarChar(2000),n.text)
 .input('status',sql.NVarChar(40),status).input('late',sql.Int,late).input('amount',sql.BigInt,amount).query(`
 DECLARE @notice bigint;
 INSERT dbo.EmployeeExpenseAttendanceNotice(TenantID,BranchID,EmpID,PayrollMonth,WorkDate,AttendanceID,CaseID,DeductionRevisionID,NoticeKey,EventName,MessageText,ExpectedStatus,ExpectedLateMinutes,ExpectedMinor)
 VALUES(@tenant,@branch,@emp,@month,@date,@att,@case,@revision,@key,@event,@text,@status,@late,@amount);
 SET @notice=CONVERT(bigint,SCOPE_IDENTITY());
 UPDATE dbo.TblEmpLateDeductionCase SET NotifiedFinalAt=SYSUTCDATETIME(),UpdatedAt=SYSUTCDATETIME() WHERE CaseID=@case AND EmpID=@emp AND BranchID=@branch;
 IF @@ROWCOUNT<>1 THROW 51683,'Attendance notice case marker not set',1;
 SELECT @notice NoticeID;`);
 return pos(r.recordset[0]?.NoticeID);
}
/** At-most-once provider attempt. Claim only committed pending intent, check
 * exact current case/revision, then commit claim BEFORE provider call.
 * Unknown response or interrupted claim is never blindly retried. */
export async function dispatchUnifiedAttendanceNoticeDraft(pool:ConnectionPool,noticeId:number,send:Sender){
 const tx=new sql.Transaction(pool);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
 let payload:{empId:number;branchId:number;text:string;metadata:Record<string,unknown>}|null=null;
 try{
 const r=await new sql.Request(tx).input('notice',sql.BigInt,noticeId).query(`
 SELECT TOP(1)n.NoticeID,n.EmpID,n.BranchID,n.EventName,n.MessageText,n.CaseID,n.NoticeState,
  CASE WHEN c.CaseID IS NOT NULL AND c.AttendanceID=n.AttendanceID AND c.WorkDate=n.WorkDate AND c.Status=n.ExpectedStatus
   AND c.LateMinutes=n.ExpectedLateMinutes AND((c.Amount IS NULL AND n.ExpectedMinor IS NULL) OR c.Amount*100=n.ExpectedMinor)
   AND((r.RevisionID IS NULL AND n.DeductionRevisionID IS NULL) OR r.RevisionID=n.DeductionRevisionID)
   AND EXISTS(SELECT 1 FROM dbo.Location loc WITH(HOLDLOCK) WHERE loc.LegacyBranchId=n.BranchID AND loc.TenantId=n.TenantID)
   AND(SELECT COUNT_BIG(*) FROM dbo.Location loc WITH(HOLDLOCK) WHERE loc.LegacyBranchId=n.BranchID)=1 THEN 1 ELSE 0 END ExactVersion
 FROM dbo.EmployeeExpenseAttendanceNotice n WITH(UPDLOCK,HOLDLOCK)
 LEFT JOIN dbo.TblEmpLateDeductionCase c WITH(HOLDLOCK) ON c.CaseID=n.CaseID AND c.BranchID=n.BranchID AND c.EmpID=n.EmpID
  AND EXISTS(SELECT 1 FROM dbo.TblEmp e WITH(HOLDLOCK) WHERE e.EmpID=c.EmpID AND e.TenantId=n.TenantID)
 OUTER APPLY(SELECT TOP(1) RevisionID FROM dbo.EmployeeExpensePayrollDeductionRevision WITH(HOLDLOCK)
   WHERE TenantID=n.TenantID AND BranchID=n.BranchID AND EmpID=n.EmpID AND PayrollMonth=n.PayrollMonth AND AttendanceID=n.AttendanceID ORDER BY RevisionNumber DESC) r
 WHERE n.NoticeID=@notice;`);
 const n=r.recordset[0];
 if(n?.NoticeState==='pending'){
  if(!n.ExactVersion){
   await new sql.Request(tx).input('notice',sql.BigInt,noticeId).query("UPDATE dbo.EmployeeExpenseAttendanceNotice SET NoticeState=N'skipped',CompletedAt=SYSUTCDATETIME() WHERE NoticeID=@notice AND NoticeState=N'pending'");
  }else{
   const k=await new sql.Request(tx).input('notice',sql.BigInt,noticeId).query("UPDATE dbo.EmployeeExpenseAttendanceNotice SET NoticeState=N'claimed',ClaimedAt=SYSUTCDATETIME() WHERE NoticeID=@notice AND NoticeState=N'pending'");
   if(Number(k.rowsAffected[0])!==1)return fail('Attendance notice claim conflict');
   payload={empId:pos(n.EmpID),branchId:pos(n.BranchID),text:String(n.MessageText),metadata:{lateCaseId:pos(n.CaseID),event:String(n.EventName),noticeId}};
  }
 }
 await tx.commit();
 }catch(e){try{await tx.rollback()}catch{}throw e;}
 if(!payload)return{attempted:false};
 let state:'sent'|'skipped'|'uncertain'='uncertain';
 try{const r=await send(payload);state=r.sent?'sent':r.skipped?'skipped':'uncertain';}catch{/* provider outcome unknown: keep review marker, never resend */}
 await pool.request().input('notice',sql.BigInt,noticeId).input('state',sql.NVarChar(16),state)
 .query("UPDATE dbo.EmployeeExpenseAttendanceNotice SET NoticeState=@state,CompletedAt=SYSUTCDATETIME() WHERE NoticeID=@notice AND NoticeState=N'claimed'");
 return{attempted:true,state};
}
export async function drainUnifiedAttendanceNoticesDraft(pool:ConnectionPool,branchId:number,workDate:string,send:Sender){
 const r=await pool.request().input('branch',sql.Int,branchId).input('date',sql.Date,workDate)
 .query("SELECT TOP(100) NoticeID FROM dbo.EmployeeExpenseAttendanceNotice WHERE BranchID=@branch AND WorkDate=@date AND NoticeState=N'pending' ORDER BY NoticeID");
 for(const n of r.recordset)await dispatchUnifiedAttendanceNoticeDraft(pool,pos(n.NoticeID),send);
}
