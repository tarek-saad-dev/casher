import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import type {EmployeeExpenseScope} from './unifiedEmployeeExpenseAllocation';
const fail=(m:string):never=>{throw new Error(m);};
const id=(v:unknown)=>{const n=Number(v);if(!Number.isSafeInteger(n)||n<=0)return fail('Missing cash settlement identity');return n;};
const same=(a:unknown,b:unknown)=>a===null&&b===null||a!==null&&b!==null&&String(a).toLowerCase()===String(b).toLowerCase();
export type CashSettlementEvidence={tenantId:string;employeeId:number;sourceBranchId:number;destBranchId:number;payrollMonth:string;amountMinor:number;settlementId?:number;requestKey?:string;};
export async function proveCrossBranchFourLegs(tx:Transaction,p:CashSettlementEvidence){
 const r=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,p.tenantId).input('emp',sql.Int,p.employeeId).input('from',sql.Int,p.sourceBranchId)
  .input('to',sql.Int,p.destBranchId).input('month',sql.Char(7),p.payrollMonth).input('amount',sql.BigInt,p.amountMinor).input('id',sql.BigInt,p.settlementId??null)
  .input('key',sql.NVarChar(80),p.requestKey??null).query(`
  SELECT TOP(2) h.SettlementID,h.SourceCashMoveID,h.DestCashMoveID,h.SourceLedgerEntryID,h.DestLedgerEntryID,h.CreatedByUserID,h.IsVoided,h.ReversalOfSettlementID,
    h.IdempotencyKey,h.Notes,h.SourceBusinessDayID,h.DestBusinessDayID,CONVERT(nvarchar(10),h.SettlementDate,23) SettlementDate,a.PaymentMethodID
  FROM dbo.TblEmpBranchSettlement h WITH(UPDLOCK,HOLDLOCK) JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=h.EmpID AND e.TenantId=@tenant
  JOIN dbo.TblCashMove a WITH(UPDLOCK,HOLDLOCK) ON a.ID=h.SourceCashMoveID AND a.EmpID=h.EmpID AND a.BranchID=h.SourceBranchID
  JOIN dbo.TblCashMove b WITH(UPDLOCK,HOLDLOCK) ON b.ID=h.DestCashMoveID AND b.EmpID=h.EmpID AND b.BranchID=h.DestBranchID
  JOIN dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK) ON l.ID=h.SourceLedgerEntryID AND l.CashMoveID=a.ID AND l.BranchID=a.BranchID AND l.EmpID=h.EmpID
  JOIN dbo.TblEmpLedgerEntry c WITH(UPDLOCK,HOLDLOCK) ON c.ID=h.DestLedgerEntryID AND c.CashMoveID=b.ID AND c.BranchID=b.BranchID AND c.EmpID=h.EmpID
  JOIN dbo.TblExpINCat ec WITH(HOLDLOCK) ON ec.ExpINID=a.ExpINID AND ec.TenantId=@tenant AND ec.CatName=N'تحويل تسوية مستحقات موظف' AND ec.ExpINType=N'مصروفات'
  JOIN dbo.TblExpINCat ic WITH(HOLDLOCK) ON ic.ExpINID=b.ExpINID AND ic.TenantId=@tenant AND ic.CatName=N'تحويل تسوية مستحقات موظف' AND ic.ExpINType=N'ايرادات'
  JOIN dbo.TblPaymentMethods pm WITH(HOLDLOCK) ON pm.PaymentID=a.PaymentMethodID AND pm.TenantId=@tenant
  WHERE h.EmpID=@emp AND h.SourceBranchID=@from AND h.DestBranchID=@to AND h.SettlementType=N'cash_transfer' AND h.Amount*100=@amount
    AND ((@id IS NOT NULL AND h.SettlementID=@id) OR(@id IS NULL AND @key IS NOT NULL AND h.IdempotencyKey=@key))
    AND a.invType=N'مصروفات' AND b.invType=N'ايرادات' AND a.inOut=N'out' AND b.inOut=N'in' AND a.GrandTolal*100=@amount AND b.GrandTolal*100=@amount
    AND a.PaymentMethodID=b.PaymentMethodID AND a.BusinessDayID=h.SourceBusinessDayID AND b.BusinessDayID=h.DestBusinessDayID
    AND CONVERT(date,a.invDate)=h.SettlementDate AND CONVERT(date,b.invDate)=h.SettlementDate
    AND ISNULL(a.IsReversed,0)=0 AND ISNULL(b.IsReversed,0)=0 AND a.ReversalOfCashMoveId IS NULL AND b.ReversalOfCashMoveId IS NULL
    AND l.EntryDirection=N'debit' AND c.EntryDirection=N'credit' AND l.EntryReason=N'settlement' AND c.EntryReason=N'settlement'
    AND ((l.RefType=N'EmpBranchSettlement:source' AND c.RefType=N'EmpBranchSettlement:dest') OR(l.RefType=N'EmpBranchSettlement' AND c.RefType=N'EmpBranchSettlement')) AND l.RefID=h.SettlementID AND c.RefID=h.SettlementID
    AND l.Amount*100=@amount AND c.Amount*100=@amount AND l.IsVoided=0 AND c.IsVoided=0 AND l.PayrollMonth=@month AND c.PayrollMonth=@month
    AND l.EntryDate=h.SettlementDate AND c.EntryDate=h.SettlementDate
    AND 1=(SELECT COUNT_BIG(*) FROM dbo.Location WHERE LegacyBranchId=@from)
    AND 1=(SELECT COUNT_BIG(*) FROM dbo.Location WHERE LegacyBranchId=@to)
    AND EXISTS(SELECT 1 FROM dbo.Location WHERE LegacyBranchId=@from AND TenantId=@tenant)
    AND EXISTS(SELECT 1 FROM dbo.Location WHERE LegacyBranchId=@to AND TenantId=@tenant);`);
 if(r.recordset.length!==1)return fail('Exact four cash settlement legs unavailable');
 return r.recordset[0];
}

/** Incoming cross-branch settlement source is lineage, not an additional
 * employee income. For original dest debt, whole credit is reduced against
 * existing debt. Verify paired cash/employee legs and exact compensating
 * header if later reversed. Retail cross-branch claim path gated. */
export async function proveCrossBranchSettlementIncomingSource(tx:Transaction,s:EmployeeExpenseScope,input:{sourceSliceId:number;sourceLedgerId:number;parentLineId:number;creditMinor:number;sliceMinor:number;center:string;allowRetailDraft?:boolean;originId:unknown;originBranch:unknown;originMonth:unknown;reducedMinor:number}){
 if(input.center==='retail-product'&&!input.allowRetailDraft)return fail('Cross-branch retail claim lineage is not ready');
 const r=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,s.tenantId).input('branch',sql.Int,s.branchId).input('emp',sql.Int,s.employeeId)
  .input('month',sql.Char(7),s.payrollMonth).input('parent',sql.BigInt,input.parentLineId).input('slice',sql.BigInt,input.sourceSliceId).input('incoming',sql.Int,input.sourceLedgerId).query(`
  SELECT TOP(2) p.AmountMinor ParentMinor,o.CostCenter,o.OriginCreditEntryID,o.OriginBranchID,o.OriginPayrollMonth,
    incoming.AmountMinor CreditMinor,outgoing.BranchID ParentBranch,outgoing.CashMoveID SourceCash,incoming.CashMoveID DestCash,outgoing.LedgerEntryID SourceLedger,
    h.SettlementID,h.IsVoided,h.ReversalOfSettlementID,h.IdempotencyKey,incoming.TransferGroupID,ro.CashMoveID ReverseSourceCash,ri.CashMoveID ReverseDestCash,ro.LedgerEntryID ReverseSourceLedger,ri.LedgerEntryID ReverseDestLedger,
    ro.EventID OutReversal,ri.EventID InReversal
  FROM dbo.EmployeeExpenseAllocationLine p WITH(UPDLOCK,HOLDLOCK)
  JOIN dbo.EmployeeExpenseAllocationSource o WITH(UPDLOCK,HOLDLOCK) ON o.SourceSliceID=p.SourceSliceID AND o.TenantID=p.TenantID AND o.BranchID=p.BranchID AND o.EmpID=p.EmpID AND o.PayrollMonth=p.PayrollMonth
  JOIN dbo.EmployeeExpenseAllocationEvent outgoing WITH(UPDLOCK,HOLDLOCK) ON outgoing.EventID=p.EventID AND outgoing.Kind=N'transfer-out'
  JOIN dbo.EmployeeExpenseAllocationEvent incoming WITH(UPDLOCK,HOLDLOCK) ON incoming.TenantID=outgoing.TenantID AND incoming.TransferGroupID=outgoing.TransferGroupID
    AND incoming.EmpID=outgoing.EmpID AND incoming.Kind=N'transfer-in' AND incoming.LedgerEntryID=@incoming
  JOIN dbo.EmployeeExpenseAllocationLine i WITH(UPDLOCK,HOLDLOCK) ON i.EventID=incoming.EventID AND i.SourceSliceID=@slice AND i.LineKind=N'introduce' AND i.AmountMinor=p.AmountMinor
  JOIN dbo.TblEmpBranchSettlement h WITH(UPDLOCK,HOLDLOCK) ON h.DestLedgerEntryID=incoming.LedgerEntryID AND h.SourceLedgerEntryID=outgoing.LedgerEntryID
  LEFT JOIN dbo.EmployeeExpenseAllocationEvent ro WITH(HOLDLOCK) ON ro.OriginalEventID=outgoing.EventID AND ro.Kind=N'transfer-out-reversal'
  LEFT JOIN dbo.EmployeeExpenseAllocationEvent ri WITH(HOLDLOCK) ON ri.OriginalEventID=incoming.EventID AND ri.Kind=N'transfer-in-reversal'
  WHERE p.AllocationLineID=@parent AND p.LineKind=N'consume' AND p.TenantID=@tenant AND p.EmpID=@emp AND outgoing.BranchID<>@branch AND incoming.BranchID=@branch
   AND outgoing.PayrollMonth=@month AND incoming.PayrollMonth=@month AND outgoing.AmountMinor=incoming.AmountMinor;`);
 const q=r.recordset[0];
 if(r.recordset.length!==1||Number(q.ParentMinor)!==input.sliceMinor||Number(q.CreditMinor)!==input.creditMinor||q.CostCenter!==input.center||!same(q.IdempotencyKey,q.TransferGroupID)||
   !same(q.OriginCreditEntryID,input.originId)||!same(q.OriginBranchID,input.originBranch)||!same(q.OriginPayrollMonth,input.originMonth)||input.reducedMinor!==input.sliceMinor)
   return fail('Cross-branch original source lineage/debt absorption proof invalid');
 const original=await proveCrossBranchFourLegs(tx,{tenantId:s.tenantId,employeeId:s.employeeId,sourceBranchId:id(q.ParentBranch),destBranchId:s.branchId,payrollMonth:s.payrollMonth,amountMinor:input.creditMinor,settlementId:id(q.SettlementID)});
 if(id(original.SourceCashMoveID)!==id(q.SourceCash)||id(original.DestCashMoveID)!==id(q.DestCash)||id(original.SourceLedgerEntryID)!==id(q.SourceLedger)||id(original.DestLedgerEntryID)!==input.sourceLedgerId)
  return fail('Cross-branch original paired event identities changed');
 if(original.IsVoided){
  if(!q.OutReversal||!q.InReversal||!original.ReversalOfSettlementID)return fail('Cross-branch original reversed without equivalent evidence');
  const undo=await proveCrossBranchFourLegs(tx,{tenantId:s.tenantId,employeeId:s.employeeId,sourceBranchId:s.branchId,destBranchId:id(q.ParentBranch),payrollMonth:s.payrollMonth,amountMinor:input.creditMinor,settlementId:id(original.ReversalOfSettlementID)});
  if(undo.IsVoided||id(undo.ReversalOfSettlementID)!==id(original.SettlementID)||id(undo.SourceLedgerEntryID)!==id(q.ReverseDestLedger)||id(undo.DestLedgerEntryID)!==id(q.ReverseSourceLedger)||
     id(undo.SourceCashMoveID)!==id(q.ReverseDestCash)||id(undo.DestCashMoveID)!==id(q.ReverseSourceCash))return fail('Cross-branch compensating paired evidence changed');
 }else if(q.OutReversal||q.InReversal)return fail('Cross-branch reversal evidence disagrees with canonical header');
}
