import 'server-only';
import type { Transaction } from 'mssql';
import { sql } from '@/lib/db';
import {verifyInitialCreditDebt} from './unifiedEmployeeInitialCreditDebtDraft';
import { readVersionedOrdinaryCreditEvidence, type OrdinaryCreditRevisionProof } from './unifiedEmployeeOrdinaryCreditEvidenceDraft';
import { lockUnifiedExpenseCreditScope } from './unifiedEmployeeExpenseCreditDraft';
import { readUnifiedEmployeeExpenseDraftBalance } from './unifiedEmployeeExpenseSqlDraft';
import { planVerifiedPayrollDeduction,type EmployeeExpenseScope,type ExpenseSourceSlice } from './unifiedEmployeeExpenseAllocation';

const fail=(m:string):never=>{throw new Error(m);};
function minor(v:unknown):number {const n=Number(v);if(v===null||v===undefined||!Number.isSafeInteger(n)||n<0)return fail('Invalid exact deduction evidence');return n;}
function id(v:unknown):number {const n=minor(v);if(n<=0)return fail('Missing typed deduction identity');return n;}
function sum(a:number,b:number){const n=a+b;if(!Number.isSafeInteger(n))return fail('Deduction evidence exceeds safe currency range');return n;}
export type AttendanceDeductionActor={kind:'user';userId:number}|{kind:'attendance-system';userId:null};
type Command={scope:EmployeeExpenseScope;attendanceId:number;workDate:string;afterMinor:number;actor:AttendanceDeductionActor;authorizeScopedCase:()=>Promise<void>;postCanonicalDeduction:(tx:Transaction)=>Promise<{ledgerEntryId:number}>;
 /** Internal caller-owned pre-mutation snapshot only, captured under same locks. */
 prepared?:{old:{ledgerId:number;amountMinor:number}|null;balanceBefore:number}};
const bind=(tx:Transaction,c:Command)=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,c.scope.tenantId).input('branch',sql.Int,c.scope.branchId)
 .input('emp',sql.Int,c.scope.employeeId).input('month',sql.Char(7),c.scope.payrollMonth).input('attendance',sql.Int,c.attendanceId).input('workDate',sql.Date,c.workDate);

async function activeDebit(tx:Transaction,c:Command){
 const r=await bind(tx,c).query(`
  SELECT TOP(2) l.ID,l.Amount*100 AS Minor,l.EntryDate,l.PayrollMonth
  FROM dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK) JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=l.EmpID AND e.TenantId=@tenant
  WHERE l.BranchID=@branch AND l.EmpID=@emp AND l.RefType=N'LateDeductionAttendance' AND l.RefID=@attendance AND l.AttendanceID=@attendance
    AND l.EntryReason=N'deduction' AND l.EntryDirection=N'debit' AND l.CashMoveID IS NULL AND l.IsVoided=0
    AND l.EntryDate=@workDate AND l.PayrollMonth=@month;`);
 if(r.recordset.length>1)return fail('Ambiguous active late payroll debit');
 return r.recordset.length?{ledgerId:id(r.recordset[0].ID),amountMinor:minor(r.recordset[0].Minor)}:null;
}
async function caseProof(tx:Transaction,c:Command,ledgerId:number,desired:number){
 const r=await bind(tx,c).input('ledger',sql.Int,ledgerId).input('amount',sql.BigInt,desired).query(`
  SELECT TOP(2) h.CaseID FROM dbo.TblEmpLateDeductionCase h WITH(UPDLOCK,HOLDLOCK)
  JOIN dbo.TblEmpAttendance a WITH(UPDLOCK,HOLDLOCK) ON a.ID=h.AttendanceID AND a.EmpID=h.EmpID AND a.BranchID=h.BranchID
  JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=h.EmpID AND e.TenantId=@tenant
  WHERE h.EmpID=@emp AND h.BranchID=@branch AND h.WorkDate=@workDate AND h.AttendanceID=@attendance AND ISNULL(h.Amount,0)*100=@amount
    AND ((@amount>0 AND h.LedgerEntryID=@ledger) OR (@amount=0 AND(h.LedgerEntryID IS NULL OR h.LedgerEntryID=@ledger)));`);
 if(r.recordset.length!==1)return fail('Typed attendance case proof unavailable');
 return id(r.recordset[0].CaseID);
}
async function sources(tx:Transaction,c:Command):Promise<ExpenseSourceSlice[]>{
 const r=await bind(tx,c).query(`
  SELECT TOP(1001) s.SourceSliceID,s.CreditLedgerEntryID,s.CreditMinor,s.OriginalSliceMinor,s.SourceKind,s.CostCenter,s.OriginCreditEntryID,
    s.OriginBranchID,s.OriginPayrollMonth,s.InitialBalanceBeforeMinor,s.InitialBalanceAfterMinor,s.InitialDebtAbsorbedMinor,l.ID AS ActualID,l.EntryDirection,l.EntryReason,l.Amount*100 AS ActualMinor,l.IsVoided,
    COALESCE(a.Consumed,0) AS Consumed,COALESCE(a.Reduced,0)+COALESCE(d.Reduced,0) AS Reduced
  FROM dbo.EmployeeExpenseAllocationSource s WITH(UPDLOCK,HOLDLOCK)
  LEFT JOIN dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK) ON l.ID=s.CreditLedgerEntryID AND l.BranchID=s.BranchID AND l.EmpID=s.EmpID
    AND (l.PayrollMonth=s.PayrollMonth OR(l.PayrollMonth IS NULL AND l.EntryDate>=CONVERT(date,s.PayrollMonth+N'-01') AND l.EntryDate<DATEADD(month,1,CONVERT(date,s.PayrollMonth+N'-01'))))
  OUTER APPLY(SELECT SUM(CASE WHEN x.LineKind=N'consume' THEN CONVERT(decimal(38,0),x.AmountMinor) WHEN x.LineKind=N'restore' THEN -CONVERT(decimal(38,0),x.AmountMinor) ELSE 0 END) Consumed,
    SUM(CASE WHEN x.LineKind=N'reduce' THEN CONVERT(decimal(38,0),x.AmountMinor) ELSE 0 END) Reduced
    FROM dbo.EmployeeExpenseAllocationLine x WITH(UPDLOCK,HOLDLOCK) WHERE x.SourceSliceID=s.SourceSliceID AND x.TenantID=s.TenantID AND x.BranchID=s.BranchID AND x.EmpID=s.EmpID AND x.PayrollMonth=s.PayrollMonth) a
  OUTER APPLY(SELECT SUM(CASE WHEN x.LineKind=N'reduce' THEN CONVERT(decimal(38,0),x.AmountMinor) WHEN x.LineKind=N'restore-reduction' THEN -CONVERT(decimal(38,0),x.AmountMinor) ELSE 0 END) Reduced
    FROM dbo.EmployeeExpensePayrollDeductionLine x WITH(UPDLOCK,HOLDLOCK) WHERE x.SourceSliceID=s.SourceSliceID AND x.TenantID=s.TenantID AND x.BranchID=s.BranchID AND x.EmpID=s.EmpID AND x.PayrollMonth=s.PayrollMonth) d
  WHERE s.TenantID=@tenant AND s.BranchID=@branch AND s.EmpID=@emp AND s.PayrollMonth=@month AND s.SourceKind IN(N'hourly_wage',N'monthly_salary',N'target',N'commission',N'bonus')
  ORDER BY s.SourceSliceID;`);
 if(r.recordset.length>1000)return fail('Payroll deduction source exceeds bound');
 const result:ExpenseSourceSlice[]=[];const versions=new Map<number,OrdinaryCreditRevisionProof|null>();
 for(const row of r.recordset){
  const issue=id(row.CreditMinor),slice=id(row.OriginalSliceMinor),reduced=minor(row.Reduced),consumed=minor(row.Consumed),ledgerId=id(row.CreditLedgerEntryID),initialDebt=verifyInitialCreditDebt({before:row.InitialBalanceBeforeMinor,after:row.InitialBalanceAfterMinor,debt:row.InitialDebtAbsorbedMinor,creditMinor:slice});
  if(['target','hourly_wage'].includes(row.SourceKind)&&!versions.has(ledgerId))versions.set(ledgerId,await readVersionedOrdinaryCreditEvidence(tx,c.scope,ledgerId));
  const revision=versions.get(ledgerId),proof=revision?.slices.get(id(row.SourceSliceID));
  let credit=issue,creditReduced=0;
  if(revision){
    if(revision.kind!==row.SourceKind||!proof||proof.originalMinor!==slice||issue!==slice)return fail('Versioned ordinary payroll source identity changed');
    credit=revision.issuedMinor;creditReduced=proof.creditReducedMinor;
  }else if(id(row.ActualID)!==ledgerId||minor(row.ActualMinor)!==issue||row.EntryDirection!=='credit'||row.EntryReason!==row.SourceKind)
    return fail('Ordinary payroll source no longer proves its credit');
  if(row.CostCenter!=='ordinary-payroll'||id(row.OriginCreditEntryID)!==ledgerId||id(row.OriginBranchID)!==c.scope.branchId||row.OriginPayrollMonth!==c.scope.payrollMonth||reduced>slice||consumed>slice)
    return fail('Ordinary payroll source lineage invalid');
  result.push({scope:c.scope,sourceSliceId:id(row.SourceSliceID),creditEntryId:ledgerId,creditDirection:'credit',kind:row.SourceKind as ExpenseSourceSlice['kind'],
    creditMinor:credit,originalSliceMinor:slice,netCapacityMinor:revision?Math.max(0,slice-creditReduced-reduced-initialDebt):row.IsVoided?0:Math.max(0,slice-reduced-initialDebt),consumedMinor:consumed,costCenter:'ordinary-payroll',
    originCreditEntryId:id(row.OriginCreditEntryID),originScope:c.scope});
 }
 return result;
}
async function line(tx:Transaction,c:Command,revision:number,ordinal:number,kind:'reduce'|'restore-reduction'|'uncovered-payroll',amount:number,sourceId:number|null,originalId:number|null){
 await bind(tx,c).input('revision',sql.BigInt,revision).input('ordinal',sql.Int,ordinal).input('kind',sql.NVarChar(28),kind)
  .input('amount',sql.BigInt,amount).input('source',sql.BigInt,sourceId).input('original',sql.BigInt,originalId).query(`
  INSERT dbo.EmployeeExpensePayrollDeductionLine(RevisionID,TenantID,BranchID,EmpID,PayrollMonth,AttendanceID,SourceSliceID,Ordinal,AmountMinor,LineKind,OriginalLineID)
  VALUES(@revision,@tenant,@branch,@emp,@month,@attendance,@source,@ordinal,@amount,@kind,@original);`);
}

/** Draft coordinator for the existing case transaction. The caller's actual
 * canonical callback updates the same debit and case, not another cash/ledger
 * movement. Only a new typed or already-versioned attendance debit qualifies.
 * No runtime caller yet: do not enable until every case mutation is covered. */
export async function executeTypedAttendanceDeductionDraft(tx:Transaction,c:Command){
 const day=new Date(c.workDate+'T00:00:00Z');
 if(!Number.isFinite(day.getTime())||day.toISOString().slice(0,10)!==c.workDate||!c.workDate.startsWith(c.scope.payrollMonth+'-')||c.scope.payrollMonth<'2026-12'
  ||!Number.isSafeInteger(c.afterMinor)||c.afterMinor<0||!Number.isSafeInteger(c.attendanceId)||c.attendanceId<=0||
  (c.actor.kind==='user'?!Number.isSafeInteger(c.actor.userId)||c.actor.userId<=0:c.actor.kind!=='attendance-system'||c.actor.userId!==null))return fail('Invalid typed attendance command');
 await c.authorizeScopedCase();
 await lockUnifiedExpenseCreditScope(tx,c.scope);
 const attendance=await bind(tx,c).query(`SELECT TOP(2) a.ID FROM dbo.TblEmpAttendance a WITH(UPDLOCK,HOLDLOCK)
   JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=a.EmpID AND e.TenantId=@tenant WHERE a.ID=@attendance AND a.EmpID=@emp AND a.BranchID=@branch;`);
 if(attendance.recordset.length!==1)return fail('Attendance outside signed employee scope');
 const old=c.prepared?c.prepared.old:await activeDebit(tx,c),before=old?.amountMinor??0;
 const q=await bind(tx,c).query(`SELECT TOP(1) RevisionID,RevisionNumber,CaseID,LedgerEntryID,AfterMinor FROM dbo.EmployeeExpensePayrollDeductionRevision WITH(UPDLOCK,HOLDLOCK)
  WHERE TenantID=@tenant AND BranchID=@branch AND EmpID=@emp AND PayrollMonth=@month AND AttendanceID=@attendance ORDER BY RevisionNumber DESC;`);
 const prior=q.recordset[0];
 if(prior&&(minor(prior.AfterMinor)!==before||(old&&id(prior.LedgerEntryID)!==old.ledgerId)))return fail('Current attendance debit differs from versioned evidence');
 if(before===c.afterMinor){
   if(prior){if(await caseProof(tx,c,id(prior.LedgerEntryID),before)!==id(prior.CaseID))return fail('Attendance case identity changed');return{state:'replayed' as const,revisionId:id(prior.RevisionID)};}
   return{state:'legacy-or-nochange' as const,revisionId:null};
 }
 if(old&&!prior)return fail('Historical attendance debit cannot acquire new retrospective source attribution');
 const balanceBefore=c.prepared?c.prepared.balanceBefore:await readUnifiedEmployeeExpenseDraftBalance(tx,c.scope);
 const posted=await c.postCanonicalDeduction(tx);
 const ledgerId=id(posted.ledgerEntryId),active=await activeDebit(tx,c);
 if(c.afterMinor>0&&(!active||active.ledgerId!==ledgerId||active.amountMinor!==c.afterMinor))return fail('Canonical attendance debit not exact');
 if(c.afterMinor===0){
   if(active||old?.ledgerId!==ledgerId)return fail('Canonical attendance void not exact');
   const revoked=await bind(tx,c).input('ledger',sql.Int,ledgerId).input('amount',sql.BigInt,before).query(`
    SELECT l.ID FROM dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK) WHERE l.ID=@ledger AND l.EmpID=@emp AND l.BranchID=@branch AND l.PayrollMonth=@month
       AND l.EntryDate=@workDate AND l.RefType=N'LateDeductionAttendance' AND l.RefID=@attendance AND l.AttendanceID=@attendance AND l.EntryReason=N'deduction'
       AND l.EntryDirection=N'debit' AND l.CashMoveID IS NULL AND l.IsVoided=1 AND l.Amount*100=@amount;`);
   if(revoked.recordset.length!==1)return fail('Exact attendance void proof unavailable');
 }
 const caseId=await caseProof(tx,c,ledgerId,c.afterMinor);
 if(prior&&id(prior.CaseID)!==caseId)return fail('Attendance case identity changed');
 const balanceAfter=await readUnifiedEmployeeExpenseDraftBalance(tx,c.scope);
 if(balanceAfter!==sum(balanceBefore,before-c.afterMinor))return fail('Attendance deduction changed extra ledger balances');
 const r=await bind(tx,c).input('case',sql.Int,caseId).input('ledger',sql.Int,ledgerId).input('version',sql.Int,prior?id(prior.RevisionNumber)+1:1)
   .input('prior',sql.BigInt,prior?id(prior.RevisionID):null).input('before',sql.BigInt,before).input('after',sql.BigInt,c.afterMinor)
   .input('balanceBefore',sql.BigInt,balanceBefore).input('balanceAfter',sql.BigInt,balanceAfter).input('actorKind',sql.NVarChar(24),c.actor.kind).input('actor',sql.Int,c.actor.userId).query(`
    INSERT dbo.EmployeeExpensePayrollDeductionRevision(TenantID,BranchID,EmpID,PayrollMonth,AttendanceID,CaseID,LedgerEntryID,RevisionNumber,PreviousRevisionID,BeforeMinor,AfterMinor,BalanceBeforeMinor,BalanceAfterMinor,ActorKind,ActorUserID)
    OUTPUT INSERTED.RevisionID VALUES(@tenant,@branch,@emp,@month,@attendance,@case,@ledger,@version,@prior,@before,@after,@balanceBefore,@balanceAfter,@actorKind,@actor);`);
 const revision=id(r.recordset[0]?.RevisionID);let ordinal=1;
 if(prior){
   const oldLines=await bind(tx,c).input('prior',sql.BigInt,id(prior.RevisionID)).query(`
    SELECT DeductionLineID,SourceSliceID,AmountMinor,LineKind FROM dbo.EmployeeExpensePayrollDeductionLine WITH(UPDLOCK,HOLDLOCK)
    WHERE RevisionID=@prior AND TenantID=@tenant AND BranchID=@branch AND EmpID=@emp AND PayrollMonth=@month AND AttendanceID=@attendance
      AND LineKind IN(N'reduce',N'uncovered-payroll') ORDER BY Ordinal;`);
   if(oldLines.recordset.reduce((n,x)=>sum(n,minor(x.AmountMinor)),0)!==before)return fail('Prior attendance reduction does not conserve actual debit');
   for(const x of oldLines.recordset)if(x.LineKind==='reduce')await line(tx,c,revision,ordinal++,'restore-reduction',minor(x.AmountMinor),id(x.SourceSliceID),id(x.DeductionLineID));
 }
 if(c.afterMinor>0){
   const plan=planVerifiedPayrollDeduction({scope:c.scope,deductionEntryId:ledgerId,amountMinor:c.afterMinor,classification:'verified-payroll',sources:await sources(tx,c)});
   for(const slice of plan.slices)await line(tx,c,revision,ordinal++,'reduce',slice.amountMinor,id(slice.sourceSliceId),null);
   if(plan.uncoveredPayrollDeductionMinor)await line(tx,c,revision,ordinal++,'uncovered-payroll',plan.uncoveredPayrollDeductionMinor,null,null);
 }
 const check=await bind(tx,c).input('revision',sql.BigInt,revision).query(`
  SELECT COALESCE(SUM(CASE WHEN LineKind IN(N'reduce',N'uncovered-payroll') THEN CONVERT(decimal(38,0),AmountMinor) ELSE 0 END),0) AS Total
  FROM dbo.EmployeeExpensePayrollDeductionLine WITH(UPDLOCK,HOLDLOCK) WHERE RevisionID=@revision;`);
 if(minor(check.recordset[0]?.Total)!==c.afterMinor)return fail('New attendance reduction does not conserve actual debit');
 return{state:'posted' as const,revisionId:revision};
}
