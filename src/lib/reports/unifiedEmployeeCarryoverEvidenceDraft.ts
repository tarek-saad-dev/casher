import 'server-only';
import type { Transaction } from 'mssql';
import {sql} from '@/lib/db';
import type {EmployeeExpenseScope} from './unifiedEmployeeExpenseAllocation';
const fail=(m:string):never=>{throw new Error(m);};
const same=(a:unknown,b:unknown)=>a===null&&b===null||a!==null&&b!==null&&String(a).toLowerCase()===String(b).toLowerCase();

/** Independently prove same canonical noncash carryover pair and exact
 * immutable parent source slice; incoming credit may be split across origins.
 * No retail claims or cross-branch cash settlement accepted in this increment. */
export async function proveCarryoverIncomingSource(tx:Transaction,s:EmployeeExpenseScope,input:{
 sourceSliceId:number;sourceLedgerId:number;parentLineId:number;creditMinor:number;sliceMinor:number;center:string;allowRetailDraft?:boolean;originId:unknown;originBranch:unknown;originMonth:unknown;reducedMinor:number;
}){
 const r=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,s.tenantId).input('branch',sql.Int,s.branchId).input('emp',sql.Int,s.employeeId)
   .input('month',sql.Char(7),s.payrollMonth).input('slice',sql.BigInt,input.sourceSliceId).input('parent',sql.BigInt,input.parentLineId).input('incoming',sql.Int,input.sourceLedgerId).query(`
   SELECT TOP(2) p.AmountMinor ParentMinor,o.CostCenter,o.OriginCreditEntryID,o.OriginBranchID,o.OriginPayrollMonth,
     incoming.AmountMinor CreditMinor,
     CASE WHEN EXISTS(SELECT 1 FROM dbo.EmployeeExpenseAllocationEvent x WITH(HOLDLOCK) WHERE x.OriginalEventID=outgoing.EventID AND x.Kind=N'transfer-out-reversal') THEN 1 ELSE 0 END AS OutReversed,
     CASE WHEN EXISTS(SELECT 1 FROM dbo.EmployeeExpenseAllocationEvent x WITH(HOLDLOCK) WHERE x.OriginalEventID=incoming.EventID AND x.Kind=N'transfer-in-reversal') THEN 1 ELSE 0 END AS InReversed,
     CASE WHEN EXISTS(SELECT 1 FROM dbo.EmployeeExpenseAllocationEvent ro JOIN dbo.EmployeeExpenseAllocationEvent ri ON ri.OriginalEventID=incoming.EventID AND ri.Kind=N'transfer-in-reversal'
       JOIN dbo.TblEmpLedgerEntry rc ON rc.ID=ro.LedgerEntryID AND rc.EmpID=outgoing.EmpID AND rc.BranchID=outgoing.BranchID AND rc.PayrollMonth=outgoing.PayrollMonth
       JOIN dbo.TblEmpLedgerEntry rd ON rd.ID=ri.LedgerEntryID AND rd.EmpID=incoming.EmpID AND rd.BranchID=incoming.BranchID AND rd.PayrollMonth=incoming.PayrollMonth
       WHERE ro.OriginalEventID=outgoing.EventID AND ro.Kind=N'transfer-out-reversal' AND rc.RefType=debit.RefType+N':reverse' AND rd.RefType=debit.RefType+N':reverse'
         AND rc.EntryReason=N'settlement' AND rd.EntryReason=N'settlement' AND rc.EntryDirection=N'credit' AND rd.EntryDirection=N'debit'
         AND rc.Amount*100=outgoing.AmountMinor AND rd.Amount*100=incoming.AmountMinor AND rc.IsVoided=0 AND rd.IsVoided=0
         AND rc.CashMoveID IS NULL AND rd.CashMoveID IS NULL AND rc.AttendanceID IS NULL AND rd.AttendanceID IS NULL
         AND rc.EntryDate=debit.EntryDate AND rd.EntryDate=credit.EntryDate) THEN 1 ELSE 0 END AS ReversalProof
   FROM dbo.EmployeeExpenseAllocationLine p WITH(UPDLOCK,HOLDLOCK)
   JOIN dbo.EmployeeExpenseAllocationSource o WITH(UPDLOCK,HOLDLOCK) ON o.SourceSliceID=p.SourceSliceID
      AND o.TenantID=p.TenantID AND o.BranchID=p.BranchID AND o.EmpID=p.EmpID AND o.PayrollMonth=p.PayrollMonth
   JOIN dbo.EmployeeExpenseAllocationEvent outgoing WITH(UPDLOCK,HOLDLOCK) ON outgoing.EventID=p.EventID AND outgoing.Kind=N'transfer-out'
   JOIN dbo.EmployeeExpenseAllocationEvent incoming WITH(UPDLOCK,HOLDLOCK) ON incoming.TenantID=outgoing.TenantID AND incoming.TransferGroupID=outgoing.TransferGroupID
      AND incoming.EmpID=outgoing.EmpID AND incoming.Kind=N'transfer-in' AND incoming.LedgerEntryID=@incoming
   JOIN dbo.EmployeeExpenseAllocationLine introduced WITH(UPDLOCK,HOLDLOCK) ON introduced.EventID=incoming.EventID AND introduced.SourceSliceID=@slice AND introduced.LineKind=N'introduce' AND introduced.AmountMinor=p.AmountMinor
   JOIN dbo.TblEmpLedgerEntry debit WITH(UPDLOCK,HOLDLOCK) ON debit.ID=outgoing.LedgerEntryID AND debit.EmpID=outgoing.EmpID AND debit.BranchID=outgoing.BranchID
   JOIN dbo.TblEmpLedgerEntry credit WITH(UPDLOCK,HOLDLOCK) ON credit.ID=incoming.LedgerEntryID AND credit.EmpID=incoming.EmpID AND credit.BranchID=incoming.BranchID
   WHERE p.AllocationLineID=@parent AND p.LineKind=N'consume' AND p.TenantID=@tenant AND p.EmpID=@emp
      AND outgoing.BranchID=@branch AND incoming.BranchID=@branch AND incoming.PayrollMonth=@month AND outgoing.PayrollMonth<incoming.PayrollMonth
      AND debit.EntryReason=N'settlement' AND debit.EntryDirection=N'debit' AND credit.EntryReason=N'settlement' AND credit.EntryDirection=N'credit'
      AND debit.IsVoided=0 AND credit.IsVoided=0 AND debit.CashMoveID IS NULL AND credit.CashMoveID IS NULL
      AND debit.AttendanceID IS NULL AND credit.AttendanceID IS NULL AND debit.Amount*100=outgoing.AmountMinor AND credit.Amount*100=incoming.AmountMinor
      AND debit.PayrollMonth=outgoing.PayrollMonth AND credit.PayrollMonth=incoming.PayrollMonth AND outgoing.AmountMinor=incoming.AmountMinor
      AND debit.RefType=N'MonthCarryover:'+LOWER(CONVERT(nvarchar(36),outgoing.TransferGroupID)) AND credit.RefType=debit.RefType
      AND (SELECT COUNT_BIG(*) FROM dbo.TblEmpLedgerEntry z WITH(HOLDLOCK) WHERE z.RefType=debit.RefType AND z.EmpID=debit.EmpID AND z.BranchID=debit.BranchID)=2
      AND debit.EntryDate=EOMONTH(CONVERT(date,outgoing.PayrollMonth+N'-01')) AND credit.EntryDate=CONVERT(date,incoming.PayrollMonth+N'-01');`);
 const p=r.recordset[0];
 if(r.recordset.length!==1||Number(p.ParentMinor)!==input.sliceMinor||Number(p.CreditMinor)!==input.creditMinor||p.CostCenter!==input.center||(input.center==='retail-product'&&!input.allowRetailDraft)
    ||!same(p.OriginCreditEntryID,input.originId)||!same(p.OriginBranchID,input.originBranch)||!same(p.OriginPayrollMonth,input.originMonth)
    ||p.OutReversed!==p.InReversed||(p.OutReversed&&(input.reducedMinor!==input.sliceMinor||p.ReversalProof!==1)))
  return fail('Incoming carryover origin or paired reversal proof unavailable');
}
