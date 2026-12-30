import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {isEmployeeFundingLikeCategoryName} from '@/lib/services/employeeLedgerFundingSyncService';
import {lockUnifiedExpenseCreditScope,captureNewCashCreditSource} from './unifiedEmployeeExpenseCreditDraft';
import type {EmployeeExpenseScope} from './unifiedEmployeeExpenseAllocation';
const fail=(m:string):never=>{throw new Error(m);};
type Prepared={scope:EmployeeExpenseScope;categoryId:number;businessDate:string};
type Completed={ledgerDualWrite:boolean;outcome:string};

/** Product/employee source lock ordering begins before category/payment rows. */
export async function lockMappedIncomeBranchDraft(tx:Transaction,tenantId:string,branchId:number){
 await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('branch',sql.Int,branchId).query(`
 IF @@TRANCOUNT=0 OR XACT_STATE()<>1 THROW 51690,'Mapped income requires caller transaction',1;
 DECLARE @lock int,@resource nvarchar(255);
 SET @resource=N'ProductTargetLedger:'+LOWER(CONVERT(nvarchar(36),@tenant))+N':'+CONVERT(nvarchar(20),@branch);
 EXEC @lock=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
 IF @lock<0 THROW 51691,'Mapped income branch lock unavailable',1;
 IF (SELECT COUNT_BIG(*) FROM dbo.Location WITH(HOLDLOCK) WHERE LegacyBranchId=@branch)<>1
 OR NOT EXISTS(SELECT 1 FROM dbo.Location WITH(HOLDLOCK) WHERE LegacyBranchId=@branch AND TenantId=@tenant)
 THROW 51692,'Mapped income branch outside signed tenant',1;`);
}

/** Preflight must run before the canonical treasury write. The selected active
 * stable ID mapping is locked; name inference is never financial provenance. */
export async function prepareMappedEmployeeIncomeDraft(tx:Transaction,input:{
 tenantId:string;branchId:number;categoryId:number;businessDate:string;
}):Promise<Prepared|null>{
 await lockMappedIncomeBranchDraft(tx,input.tenantId,input.branchId);
 const q=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,input.tenantId).input('category',sql.Int,input.categoryId).query(`
 SELECT TOP(2)c.ExpINID,c.CatName,m.EmpID MapEmpID,e.EmpID EmployeeID
 FROM dbo.TblExpINCat c WITH(UPDLOCK,HOLDLOCK)
 LEFT JOIN dbo.TblExpCatEmpMap m WITH(UPDLOCK,HOLDLOCK) ON m.ExpINID=c.ExpINID AND m.TxnKind=N'revenue' AND m.IsActive=1
 LEFT JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=m.EmpID AND e.TenantId=@tenant AND e.isActive=1
 WHERE c.ExpINID=@category AND c.TenantId=@tenant AND c.ExpINType=N'ايرادات';`);
 if(q.recordset.length!==1)return fail('Mapped employee income category missing or ambiguous');
 const row=q.recordset[0];
 if(row.MapEmpID==null){
   if(isEmployeeFundingLikeCategoryName(String(row.CatName??''))||row.CatName==='تمويل من موظف')
      return fail('Employee income requires exact stable category mapping; not a name hint');
   return null;
 }
 if(row.EmployeeID==null||Number(row.MapEmpID)!==Number(row.EmployeeID))return fail('Mapped employee income crosses tenant or inactive scope');
 const scope={tenantId:input.tenantId,branchId:input.branchId,employeeId:Number(row.EmployeeID),payrollMonth:input.businessDate.slice(0,7)};
 await lockUnifiedExpenseCreditScope(tx,scope);
 return {scope,categoryId:input.categoryId,businessDate:input.businessDate};
}
/** New cash already persisted in the SAME caller transaction. No ledger
 * writes here. Replays only prove existing capture; no resync or backfill. */
export async function completeMappedEmployeeIncomeDraft(tx:Transaction,p:Prepared|null,input:{
 cashMoveId:number;amount:number;actorUserId:number;replay:boolean;outcome?:string;
}):Promise<Completed>{
 const minor=Math.round(input.amount*100);
 if(!Number.isSafeInteger(minor)||minor<=0||Math.abs(input.amount*100-minor)>1e-6)return fail('Invalid exact mapped income');
 const q=await new sql.Request(tx).input('cash',sql.Int,input.cashMoveId).query(`
 SELECT TOP(2) ID,BranchID,EmpID,PayrollMonth,EntryDirection,EntryReason,RefType,RefID,Amount,CreatedByUserID,IsVoided
 FROM dbo.TblEmpLedgerEntry WITH(UPDLOCK,HOLDLOCK) WHERE CashMoveID=@cash;`);
 if(!p){
   if(q.recordset.length||(!input.replay&&input.outcome&&!input.outcome.startsWith('skipped_')))return fail('Unproved employee income cannot be posted');
   return{ledgerDualWrite:false,outcome:'skipped_not_mapped'};
 }
 if(q.recordset.length!==1)return fail('Mapped employee income must have one canonical credit');
 const l=q.recordset[0];
 if(l.IsVoided||l.EntryDirection!=='credit'||l.RefType!=='TblCashMove'||Number(l.RefID)!==input.cashMoveId||l.EntryReason!=='employee_funding'||Number(l.BranchID)!==p.scope.branchId||
    Number(l.EmpID)!==p.scope.employeeId||String(l.PayrollMonth)!==p.scope.payrollMonth||Math.round(Number(l.Amount)*100)!==minor||Math.abs(Number(l.Amount)*100-minor)>1e-6)
   return fail('Mapped employee funding ledger identity mismatch');
 const row=await new sql.Request(tx).input('cash',sql.Int,input.cashMoveId).input('category',sql.Int,p.categoryId)
   .input('branch',sql.Int,p.scope.branchId).input('emp',sql.Int,p.scope.employeeId).input('date',sql.Date,p.businessDate).input('amount',sql.BigInt,minor).input('tenant',sql.UniqueIdentifier,p.scope.tenantId).query(`
   SELECT c.ID FROM dbo.TblCashMove c WITH(UPDLOCK,HOLDLOCK)
   JOIN dbo.TblPaymentMethods pm WITH(HOLDLOCK) ON pm.PaymentID=c.PaymentMethodID AND pm.TenantId=@tenant
   WHERE c.ID=@cash AND c.ExpINID=@category AND c.BranchID=@branch AND c.EmpID=@emp AND c.GrandTolal*100=@amount
    AND CONVERT(date,c.invDate)=@date AND c.inOut=N'in' AND c.invType=N'ايرادات' AND ISNULL(c.IsReversed,0)=0 AND c.ReversalOfCashMoveId IS NULL
    AND NOT EXISTS(SELECT 1 FROM dbo.TblCashMove z WITH(HOLDLOCK) WHERE z.ReversalOfCashMoveId=c.ID);`);
 if(row.recordset.length!==1)return fail('Mapped employee funding cash identity mismatch');
 if(input.replay){
   const receipt=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,p.scope.tenantId).input('branch',sql.Int,p.scope.branchId)
    .input('emp',sql.Int,p.scope.employeeId).input('month',sql.Char(7),p.scope.payrollMonth).input('ledger',sql.Int,l.ID).input('amount',sql.BigInt,minor).query(`
    SELECT SourceSliceID FROM dbo.EmployeeExpenseAllocationSource WITH(UPDLOCK,HOLDLOCK)
    WHERE TenantID=@tenant AND BranchID=@branch AND EmpID=@emp AND PayrollMonth=@month AND CreditLedgerEntryID=@ledger
     AND SourceKind=N'employee_funding' AND Ordinal=1 AND CreditMinor=@amount AND OriginalSliceMinor=@amount;`);
   if(receipt.recordset.length!==1)return fail('Mapped income replay has no immutable source; no backfill');
   return{ledgerDualWrite:true,outcome:'unchanged_replay'};
 }
 if(input.outcome!=='inserted'||Number(l.CreatedByUserID)!==input.actorUserId)return fail('Mapped income updates require immutable revision; refusing change');
 await captureNewCashCreditSource(tx,p.scope,{ledgerEntryId:Number(l.ID),cashMoveId:input.cashMoveId,kind:'employee_funding',amount:input.amount,actorUserId:input.actorUserId});
 return{ledgerDualWrite:true,outcome:'inserted'};
}
