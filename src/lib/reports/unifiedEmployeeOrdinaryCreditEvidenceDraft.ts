import 'server-only';
import type { Transaction } from 'mssql';
import {sql} from '@/lib/db';
import type {EmployeeExpenseScope} from './unifiedEmployeeExpenseAllocation';

const fail=(m:string):never=>{throw new Error(m);};
const exact=(v:unknown)=>{const n=Number(v);if(v===null||v===undefined||!Number.isSafeInteger(n)||n<0)return fail('Invalid exact ordinary credit revision');return n;};
const id=(v:unknown)=>{const n=exact(v);if(!n)return fail('Missing credit revision identity');return n;};
const add=(a:number,b:number)=>{const n=a+b;if(!Number.isSafeInteger(n))return fail('Credit revision exceeds currency range');return n;};
type Kind='target'|'hourly_wage';
export type OrdinaryCreditRevisionProof={ledgerId:number;kind:Kind;refId:number;refType:string;workDate:string;issuedMinor:number;activeMinor:number;lastVersion:number;lastRevisionId:number;slices:Map<number,{originalMinor:number;creditReducedMinor:number;ordinal:number}>};
const ref=(k:Kind)=>k==='target'?'TblEmpDailyTarget':'TblEmpDailyPayroll';
const bind=(tx:Transaction,s:EmployeeExpenseScope)=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,s.tenantId).input('branch',sql.Int,s.branchId).input('emp',sql.Int,s.employeeId).input('month',sql.Char(7),s.payrollMonth);

/** Verify exact typed payroll source fact before posting a new revision. The
 * actual canonical writer already persisted this fact in the same transaction.
 * No guessed generic adjustment or historical source fact. */
export async function assertOrdinaryCreditFact(tx:Transaction,s:EmployeeExpenseScope,input:{kind:Kind;refId:number;workDate:string;desiredMinor:number}){
 const q=bind(tx,s).input('ref',sql.Int,input.refId).input('day',sql.Date,input.workDate).input('amount',sql.BigInt,input.desiredMinor);
 const result=await q.query(input.kind==='target'?`
   SELECT TOP(2) p.ID,CAST(NULL AS int) AttendanceID FROM dbo.TblEmpDailyTarget p WITH(UPDLOCK,HOLDLOCK) JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=p.EmpID AND e.TenantId=@tenant
   WHERE p.ID=@ref AND p.BranchID=@branch AND p.EmpID=@emp AND p.WorkDate=@day AND p.TargetAmount*100=@amount;`:`
   SELECT TOP(2) p.ID,p.AttendanceID FROM dbo.TblEmpDailyPayroll p WITH(UPDLOCK,HOLDLOCK) JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=p.EmpID AND e.TenantId=@tenant
   WHERE p.ID=@ref AND p.BranchID=@branch AND p.EmpID=@emp AND p.WorkDate=@day AND p.DailyWage*100=@amount AND p.Status=N'Generated' AND p.SupersededByPayrollRevisionID IS NULL;`);
 if(result.recordset.length!==1)return fail('Exact typed daily target/hourly payroll fact unavailable');
 return{attendanceId:result.recordset[0].AttendanceID===null?null:id(result.recordset[0].AttendanceID)};
}

/** Reconcile immutable per-ledger credit revisions and issuance/reduction
 * slices against its current real active credit. For zero, target deletion
 * or hourly void is proved by the last exact revision; no source minted. */
export async function readVersionedOrdinaryCreditEvidence(tx:Transaction,s:EmployeeExpenseScope,ledgerId:number,verifyCurrentFact=true):Promise<OrdinaryCreditRevisionProof|null>{
 const rows=await bind(tx,s).input('ledger',sql.Int,ledgerId).query(`
  SELECT TOP(1001) RevisionID,RefType,RefID,SourceKind,CONVERT(nvarchar(10),WorkDate,23) WorkDate,VersionNumber,PreviousRevisionID,BeforeMinor,AfterMinor
  FROM dbo.EmployeeExpenseOrdinaryCreditRevision WITH(UPDLOCK,HOLDLOCK)
  WHERE TenantID=@tenant AND BranchID=@branch AND EmpID=@emp AND PayrollMonth=@month AND LedgerEntryID=@ledger ORDER BY VersionNumber;`);
 if(!rows.recordset.length)return null;
 if(rows.recordset.length>1000)return fail('Credit revision proof exceeds bound');
 const first=rows.recordset[0],kind=first.SourceKind as Kind;
 if(!['target','hourly_wage'].includes(kind)||first.RefType!==ref(kind)||!String(first.WorkDate).startsWith(s.payrollMonth+'-'))return fail('Invalid typed credit revision root');
 let priorMinor=0,previousId:number|null=null,version=0;
 const issued=new Map<number,{originalMinor:number;creditReducedMinor:number;ordinal:number}>();let totalIssued=0,totalReduced=0;
 for(const row of rows.recordset){
   const before=exact(row.BeforeMinor),after=exact(row.AfterMinor),revision=id(row.RevisionID),delta=after-before;
   if(row.SourceKind!==kind||row.RefType!==first.RefType||id(row.RefID)!==id(first.RefID)||row.WorkDate!==first.WorkDate||
     id(row.VersionNumber)!==++version||before!==priorMinor||delta===0||(row.PreviousRevisionID===null?null:id(row.PreviousRevisionID))!==previousId)
      return fail('Credit revision chain is not exact');
   const lines=await bind(tx,s).input('revision',sql.BigInt,revision).query(`
     SELECT x.SourceSliceID,x.AmountMinor,x.LineKind,o.CreditLedgerEntryID,o.SourceKind,o.CostCenter,o.OriginalSliceMinor,o.CreditMinor,o.Ordinal,
        o.OriginCreditEntryID,o.OriginBranchID,o.OriginPayrollMonth
     FROM dbo.EmployeeExpenseOrdinaryCreditRevisionLine x WITH(UPDLOCK,HOLDLOCK)
     JOIN dbo.EmployeeExpenseAllocationSource o WITH(UPDLOCK,HOLDLOCK) ON o.SourceSliceID=x.SourceSliceID AND o.TenantID=x.TenantID AND o.BranchID=x.BranchID AND o.EmpID=x.EmpID AND o.PayrollMonth=x.PayrollMonth
     WHERE x.RevisionID=@revision AND x.TenantID=@tenant AND x.BranchID=@branch AND x.EmpID=@emp AND x.PayrollMonth=@month ORDER BY x.Ordinal;`);
   let lineSum=0;
   for(const x of lines.recordset){
     const sourceId=id(x.SourceSliceID),amount=id(x.AmountMinor);
     if(id(x.CreditLedgerEntryID)!==ledgerId||x.SourceKind!==kind||x.CostCenter!=='ordinary-payroll'||id(x.OriginCreditEntryID)!==ledgerId||
        id(x.OriginBranchID)!==s.branchId||x.OriginPayrollMonth!==s.payrollMonth||x.LineKind!==(delta>0?'issue':'reduce'))return fail('Invalid credit revision source lineage');
     lineSum=add(lineSum,amount);
     if(delta>0){
       if(issued.has(sourceId)||id(x.OriginalSliceMinor)!==amount||id(x.CreditMinor)!==amount)return fail('Credit revision issuance mismatch');
       issued.set(sourceId,{originalMinor:amount,creditReducedMinor:0,ordinal:id(x.Ordinal)});totalIssued=add(totalIssued,amount);
     }else{
       const source=issued.get(sourceId);if(!source||source.creditReducedMinor+amount>source.originalMinor)return fail('Credit revision reduction exceeds issued source');
       source.creditReducedMinor+=amount;totalReduced=add(totalReduced,amount);
     }
   }
   if(lineSum!==Math.abs(delta)||totalIssued-totalReduced!==after)return fail('Credit revision lines do not conserve actual credit');
   priorMinor=after;previousId=revision;
 }
 const actual=await bind(tx,s).input('ledger',sql.Int,ledgerId).query(`
  SELECT l.ID,l.EmpID,l.BranchID,l.PayrollMonth,l.EntryDirection,l.EntryReason,l.RefType,l.RefID,l.CashMoveID,l.AttendanceID,l.IsVoided,
    CONVERT(nvarchar(10),l.EntryDate,23) EntryDate,l.Amount*100 Minor
  FROM dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK) WHERE l.ID=@ledger;`);
 const l=actual.recordset[0];
 if(actual.recordset.length>1||(!l&&(priorMinor!==0||kind==='hourly_wage')))return fail('Versioned actual credit disappeared');
 if(l&&(id(l.ID)!==ledgerId||id(l.EmpID)!==s.employeeId||id(l.BranchID)!==s.branchId||l.PayrollMonth!==s.payrollMonth||l.EntryDirection!=='credit'||l.EntryReason!==kind||l.RefType!==first.RefType||id(l.RefID)!==id(first.RefID)||
   l.CashMoveID!==null||l.EntryDate!==first.WorkDate||(l.IsVoided?0:exact(l.Minor))!==priorMinor))return fail('Versioned actual credit does not reconcile');
 if(priorMinor>0&&verifyCurrentFact){const fact=await assertOrdinaryCreditFact(tx,s,{kind,refId:id(first.RefID),workDate:String(first.WorkDate),desiredMinor:priorMinor});if((l.AttendanceID===null?null:id(l.AttendanceID))!==fact.attendanceId)return fail('Ordinary credit attendance identity mismatch');}
 return{ledgerId,kind,refId:id(first.RefID),refType:first.RefType,workDate:String(first.WorkDate),issuedMinor:totalIssued,activeMinor:priorMinor,lastVersion:version,lastRevisionId:id(previousId),slices:issued};
}
