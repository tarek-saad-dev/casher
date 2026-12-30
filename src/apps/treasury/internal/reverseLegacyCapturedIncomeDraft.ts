import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {insertCashMoveRow} from './cashMoveInsert';
const fail=(m:string):never=>{throw Object.assign(new Error(m),{statusCode:409});};
/** Internal callback of the unified cash-credit source reversal only.
 * New immutable source + exact original cash/credit are mandatory.
 * The legacy original has no registry key; do not fabricate one. */
export async function postLegacyCapturedIncomeReturnDraft(tx:Transaction,i:{tenantId:string;branchId:number;cashMoveId:number;actorUserId:number;idempotencyKey:string;reason:string}){
 const q=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,i.tenantId).input('branch',sql.Int,i.branchId).input('cash',sql.Int,i.cashMoveId).query(`
 SELECT TOP(2) c.ID,c.BranchID,c.BusinessDayID,c.ShiftMoveID,c.ExpINID,c.GrandTolal,c.PaymentMethodID,c.Notes,CONVERT(char(10),c.invDate,23) Day,l.ID LedgerID
 FROM dbo.TblCashMove c WITH(UPDLOCK,HOLDLOCK)
 JOIN dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK) ON l.CashMoveID=c.ID AND l.BranchID=c.BranchID AND l.EmpID=c.EmpID
 JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=l.EmpID AND e.TenantId=@tenant
 JOIN dbo.EmployeeExpenseAllocationSource s WITH(UPDLOCK,HOLDLOCK) ON s.CreditLedgerEntryID=l.ID AND s.TenantID=@tenant AND s.BranchID=@branch AND s.EmpID=l.EmpID AND s.SourceKind=l.EntryReason AND s.OriginalSliceMinor=c.GrandTolal*100
 JOIN dbo.TblExpINCat cat WITH(HOLDLOCK) ON cat.ExpINID=c.ExpINID AND cat.TenantId=@tenant AND cat.ExpINType=N'ايرادات'
 JOIN dbo.TblPaymentMethods pm WITH(HOLDLOCK) ON pm.PaymentID=c.PaymentMethodID AND pm.TenantId=@tenant
 WHERE c.ID=@cash AND c.BranchID=@branch AND c.BusinessDayID IS NOT NULL AND c.GrandTolal>0 AND l.EntryDirection=N'credit' AND l.EntryReason IN(N'employee_funding',N'tip')
  AND c.invType=N'ايرادات' AND c.inOut=N'in' AND c.ReversalOfCashMoveId IS NULL AND ISNULL(c.IsReversed,0)=0 AND l.IsVoided=0
  AND l.RefType=N'TblCashMove' AND l.RefID=c.ID AND l.Amount=c.GrandTolal AND CONVERT(date,c.invDate)=l.EntryDate
  AND NOT EXISTS(SELECT 1 FROM dbo.TblCashMove z WITH(HOLDLOCK) WHERE z.ReversalOfCashMoveId=c.ID)
  AND 1=(SELECT COUNT_BIG(*) FROM dbo.TblEmpLedgerEntry z WITH(HOLDLOCK) WHERE z.CashMoveID=c.ID);`);
 if(q.recordset.length!==1)return fail('Legacy employee income has no exact fresh captured source');
 const c=q.recordset[0],amount=Number(c.GrandTolal);
 if(!Number.isSafeInteger(Math.round(amount*100))||amount<=0||Math.abs(amount*100-Math.round(amount*100))>1e-6)return fail('Invalid exact legacy income amount');
 const reverse=await insertCashMoveRow(tx,{tenantId:i.tenantId,locationId:i.branchId,businessDayId:Number(c.BusinessDayID),businessDate:String(c.Day),
   shiftInstanceId:c.ShiftMoveID==null?null:Number(c.ShiftMoveID),amount,direction:'in',reason:'employee-credit-reversal',invType:'income',
   sourceRef:`unified-legacy-credit:${i.cashMoveId}`,idempotencyKey:i.idempotencyKey,categoryId:Number(c.ExpINID),paymentMethodId:Number(c.PaymentMethodID),
   notes:`[reversal] ${String(c.Notes??'')}`,reversalOfCashMoveId:i.cashMoveId,negateAmount:true});
 const u=await new sql.Request(tx).input('cash',sql.Int,i.cashMoveId).input('ledger',sql.Int,c.LedgerID).query(`
 UPDATE dbo.TblCashMove SET IsReversed=1 WHERE ID=@cash AND ISNULL(IsReversed,0)=0;
 IF @@ROWCOUNT<>1 THROW 51677,'Original legacy income changed',1;
 UPDATE dbo.TblEmpLedgerEntry SET IsVoided=1,VoidReason=N'unified.employee.credit.reversed',UpdatedAt=SYSDATETIME() WHERE ID=@ledger AND CashMoveID=@cash AND IsVoided=0;
 SELECT @@ROWCOUNT Voids;`);
 if(Number(u.recordset[0]?.Voids)!==1)return fail('Legacy income correction must void exactly one credit');
 // Existing audited income action + immutable unified receipt are the legacy
 // correction contract. No fabricated Treasury registry key or duplicate outbox operation.
 return{reversalCashMoveId:reverse,ledgerVoidedCount:1};
}
