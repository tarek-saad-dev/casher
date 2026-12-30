import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {createHash} from 'node:crypto';
import {lockUnifiedExpenseCreditScope} from './unifiedEmployeeExpenseCreditDraft';
import {readUnifiedEmployeeExpenseDraftBalance} from './unifiedEmployeeExpenseSqlDraft';
import type {EmployeeExpenseScope} from './unifiedEmployeeExpenseAllocation';
const fail=(m:string):never=>{throw Object.assign(new Error(m),{statusCode:409});};
const exact=(v:unknown,signed=false)=>{const n=Number(v);if(v==null||!Number.isSafeInteger(n)||(!signed&&n<0))return fail('Invalid cash credit reversal proof');return n;};
const pos=(v:unknown)=>{const n=exact(v);if(n<=0)return fail('Invalid cash credit reversal identity');return n;};
const keyOf=(tenant:string,cash:number,key:string)=>{const h=createHash('sha256').update('unified-cash-credit-reversal:v1:'+tenant.toLowerCase()+':'+cash+':'+key).digest('hex');return [h.slice(0,8),h.slice(8,12),'5'+h.slice(13,16),'a'+h.slice(17,20),h.slice(20,32)].join('-');};
type Identity={tenantId:string;branchId:number;cashMoveId:number;actorUserId:number;idempotencyKey:string;reason:string};
const fingerprint=(i:Identity)=>createHash('sha256').update(JSON.stringify([i.tenantId.toLowerCase(),i.branchId,i.cashMoveId,i.actorUserId,i.idempotencyKey,i.reason])).digest();
type Source={scope:EmployeeExpenseScope;slice:number;ledger:number;amount:number;cash:number;voided:boolean;initialDebt:number;consumed:number};
const bind=(t:Transaction,s:EmployeeExpenseScope)=>new sql.Request(t).input('tenant',sql.UniqueIdentifier,s.tenantId).input('branch',sql.Int,s.branchId).input('emp',sql.Int,s.employeeId).input('month',sql.Char(7),s.payrollMonth);
async function findSource(t:Transaction,i:{tenantId:string;branchId:number;cashMoveId:number}):Promise<Source|null>{
 const r=await new sql.Request(t).input('tenant',sql.UniqueIdentifier,i.tenantId).input('branch',sql.Int,i.branchId).input('cash',sql.Int,i.cashMoveId).query(`
 SELECT TOP(2)s.SourceSliceID,s.CreditLedgerEntryID,s.EmpID,s.PayrollMonth,s.OriginalSliceMinor,s.InitialDebtAbsorbedMinor,l.IsVoided,
 COALESCE(a.Consumed,0) Consumed
 FROM dbo.EmployeeExpenseAllocationSource s WITH(UPDLOCK,HOLDLOCK)
 JOIN dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK) ON l.ID=s.CreditLedgerEntryID AND l.BranchID=s.BranchID AND l.EmpID=s.EmpID AND l.PayrollMonth=s.PayrollMonth
 JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=l.EmpID AND e.TenantId=@tenant
 JOIN dbo.TblCashMove c WITH(UPDLOCK,HOLDLOCK) ON c.ID=l.CashMoveID AND c.BranchID=s.BranchID AND c.EmpID=s.EmpID
 JOIN dbo.TblExpINCat cat WITH(HOLDLOCK) ON cat.ExpINID=c.ExpINID AND cat.TenantId=@tenant AND cat.ExpINType=N'ايرادات'
 JOIN dbo.TblPaymentMethods pm WITH(HOLDLOCK) ON pm.PaymentID=c.PaymentMethodID AND pm.TenantId=@tenant
 OUTER APPLY(SELECT SUM(CASE WHEN x.LineKind=N'consume' THEN CONVERT(decimal(38,0),x.AmountMinor) WHEN x.LineKind=N'restore' THEN -CONVERT(decimal(38,0),x.AmountMinor) ELSE 0 END) Consumed
  FROM dbo.EmployeeExpenseAllocationLine x WITH(HOLDLOCK) WHERE x.SourceSliceID=s.SourceSliceID) a
 WHERE s.TenantID=@tenant AND s.BranchID=@branch AND c.ID=@cash AND s.SourceKind IN(N'employee_funding',N'tip')
  AND s.ParentTransferLineID IS NULL AND s.OriginCreditEntryID=s.CreditLedgerEntryID AND s.OriginBranchID=s.BranchID AND s.OriginPayrollMonth=s.PayrollMonth
  AND s.CreditMinor=s.OriginalSliceMinor AND s.Ordinal=1 AND l.EntryDirection=N'credit' AND l.EntryReason=s.SourceKind AND l.Amount*100=s.OriginalSliceMinor
  AND l.RefType=N'TblCashMove' AND l.RefID=c.ID AND c.GrandTolal*100=s.OriginalSliceMinor AND c.inOut=N'in' AND c.invType=N'ايرادات'
  AND CONVERT(date,c.invDate)=l.EntryDate AND c.ReversalOfCashMoveId IS NULL;`);
 if(!r.recordset.length)return null;if(r.recordset.length!==1)return fail('Ambiguous cash credit source');
 const a=r.recordset[0],amount=pos(a.OriginalSliceMinor),initialDebt=exact(a.InitialDebtAbsorbedMinor),consumed=exact(a.Consumed);
 if(initialDebt+consumed>amount)return fail('Cash source consumption exceeds original');
 return{scope:{tenantId:i.tenantId,branchId:i.branchId,employeeId:pos(a.EmpID),payrollMonth:String(a.PayrollMonth)},slice:pos(a.SourceSliceID),ledger:pos(a.CreditLedgerEntryID),cash:i.cashMoveId,amount,voided:Boolean(a.IsVoided),initialDebt,consumed};
}
async function proveReturn(t:Transaction,s:Source,reverse:number){
 const r=await bind(t,s.scope).input('original',sql.Int,s.cash).input('undo',sql.Int,reverse).input('ledger',sql.Int,s.ledger).input('amount',sql.BigInt,s.amount).query(`
 SELECT c.ID FROM dbo.TblCashMove c WITH(UPDLOCK,HOLDLOCK)
 JOIN dbo.TblCashMove u WITH(UPDLOCK,HOLDLOCK) ON u.ReversalOfCashMoveId=c.ID
 JOIN dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK) ON l.ID=@ledger AND l.CashMoveID=c.ID
 WHERE c.ID=@original AND u.ID=@undo AND c.BranchID=@branch AND u.BranchID=@branch AND c.EmpID=@emp
  AND c.inOut=N'in' AND u.inOut=N'in' AND c.invType=N'ايرادات' AND u.invType=N'ايرادات'
  AND c.PaymentMethodID=u.PaymentMethodID AND c.ExpINID=u.ExpINID
  AND CONVERT(date,c.invDate)=CONVERT(date,u.invDate)
  AND(c.BusinessDayID=u.BusinessDayID OR(c.BusinessDayID IS NULL AND u.BusinessDayID IS NULL))
  AND(c.ShiftMoveID=u.ShiftMoveID OR(c.ShiftMoveID IS NULL AND u.ShiftMoveID IS NULL))
  AND c.GrandTolal*100=@amount AND u.GrandTolal*100=-@amount
  AND ISNULL(c.IsReversed,0)=1 AND ISNULL(u.IsReversed,0)=0 AND l.IsVoided=1 AND l.EntryDirection=N'credit' AND l.Amount*100=@amount
  AND NOT EXISTS(SELECT 1 FROM dbo.TblCashMove z WITH(HOLDLOCK) WHERE z.ReversalOfCashMoveId=u.ID)
  AND 1=(SELECT COUNT_BIG(*) FROM dbo.TblCashMove z WITH(HOLDLOCK) WHERE z.ReversalOfCashMoveId=c.ID)
  AND 1=(SELECT COUNT_BIG(*) FROM dbo.TblEmpLedgerEntry z WITH(HOLDLOCK) WHERE z.CashMoveID=c.ID)
  AND NOT EXISTS(SELECT 1 FROM dbo.TblEmpLedgerEntry z WITH(HOLDLOCK) WHERE z.CashMoveID=u.ID);`);
 if(r.recordset.length!==1)return fail('Linked income cash return proof incomplete');
}
/** Existing canonical reversal callback alone changes physical cash and the
 * original linked credit. Evidence retires its availability, never another credit/debit. */
export async function executeUnifiedCashCreditReversalDraft(t:Transaction,i:Identity&{
 authorize:()=>Promise<void>;verifyOperationalContext:()=>Promise<void>;
 postCanonicalReverse:()=>Promise<{reversalCashMoveId:number;ledgerVoidedCount:number}>;
}){
 if(!i.idempotencyKey.trim()||i.idempotencyKey.length>160||!i.reason.trim())return fail('Invalid income correction identity');
 pos(i.actorUserId);await i.authorize();const request=keyOf(i.tenantId,i.cashMoveId,i.idempotencyKey);
 await new sql.Request(t).input('tenant',sql.UniqueIdentifier,i.tenantId).input('branch',sql.Int,i.branchId).input('request',sql.UniqueIdentifier,request).query(`
 IF @@TRANCOUNT=0 OR XACT_STATE()<>1 THROW 51661,'Income correction requires existing transaction',1;
 DECLARE @r int,@key nvarchar(255);
 SET @key=N'EmployeeExpenseRequest:'+LOWER(CONVERT(nvarchar(36),@tenant))+N':'+LOWER(CONVERT(nvarchar(36),@request));
 EXEC @r=sys.sp_getapplock @Resource=@key,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
 IF @r<0 THROW 51662,'Income reversal request lock unavailable',1;
 SET @key=N'ProductTargetLedger:'+LOWER(CONVERT(nvarchar(36),@tenant))+N':'+CONVERT(nvarchar(20),@branch);
 EXEC @r=sys.sp_getapplock @Resource=@key,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
 IF @r<0 THROW 51663,'Income reversal product lock unavailable',1;`);
 const s=await findSource(t,i);if(!s)return null;await lockUnifiedExpenseCreditScope(t,s.scope);
 const old=await bind(t,s.scope).input('request',sql.UniqueIdentifier,request).query(`
 SELECT TOP(2) Kind,IntentHash,LedgerEntryID,CashMoveID,AmountMinor,ActorUserID FROM dbo.EmployeeExpenseAllocationEvent WITH(UPDLOCK,HOLDLOCK)
 WHERE TenantID=@tenant AND RequestID=@request;`);
 if(old.recordset.length){
  const e=old.recordset[0];if(old.recordset.length!==1||e.Kind!=='source-reversal'||pos(e.LedgerEntryID)!==s.ledger||exact(e.AmountMinor)!==s.amount||pos(e.ActorUserID)!==i.actorUserId||!Buffer.from(e.IntentHash).equals(fingerprint(i)))return fail('Income correction replay conflict');
  await proveReturn(t,s,pos(e.CashMoveID));await proveUnifiedCashCreditReversalSourceDraft(t,s.scope,s.ledger);
  return{reversalCashMoveId:pos(e.CashMoveID),ledgerVoidedCount:1,idempotentReplay:true};
 }
 if(s.voided)return fail('Income source already voided without exact request');
 const child=await bind(t,s.scope).input('slice',sql.BigInt,s.slice).query(`
 SELECT TOP(1) l.AllocationLineID FROM dbo.EmployeeExpenseAllocationLine l WITH(HOLDLOCK)
 JOIN dbo.EmployeeExpenseAllocationEvent e WITH(HOLDLOCK) ON e.EventID=l.EventID
 WHERE l.SourceSliceID=@slice AND l.LineKind=N'consume' AND e.Kind=N'transfer-out'
 AND NOT EXISTS(SELECT 1 FROM dbo.EmployeeExpenseAllocationEvent z WITH(HOLDLOCK) WHERE z.OriginalEventID=e.EventID AND z.Kind=N'transfer-out-reversal');`);
 if(child.recordset.length)return fail('Reverse linked source transfer first');
 await i.verifyOperationalContext();const before=await readUnifiedEmployeeExpenseDraftBalance(t,s.scope),posted=await i.postCanonicalReverse();
 if(posted.ledgerVoidedCount!==1)return fail('Income reversal must void exactly one original linked credit');
 await proveReturn(t,s,posted.reversalCashMoveId);
 const after=await readUnifiedEmployeeExpenseDraftBalance(t,s.scope);if(after!==before-s.amount)return fail('Income correction balance mismatch');
 const deficit=s.initialDebt+s.consumed;
 await bind(t,s.scope).input('request',sql.UniqueIdentifier,request).input('hash',sql.VarBinary(32),fingerprint(i)).input('ledger',sql.Int,s.ledger)
 .input('cash',sql.Int,posted.reversalCashMoveId).input('actor',sql.Int,i.actorUserId).input('amount',sql.BigInt,s.amount)
 .input('before',sql.BigInt,before).input('after',sql.BigInt,after).input('deficit',sql.BigInt,deficit).input('slice',sql.BigInt,s.slice).query(`
 DECLARE @event bigint;
 INSERT dbo.EmployeeExpenseAllocationEvent(TenantID,BranchID,EmpID,PayrollMonth,RequestID,IntentHash,Kind,LedgerEntryID,CashMoveID,AmountMinor,BalanceBeforeMinor,BalanceAfterMinor,SourceStatus,UnreconciledCreditDebtMinor,ActorUserID)
 VALUES(@tenant,@branch,@emp,@month,@request,@hash,N'source-reversal',@ledger,@cash,@amount,@before,@after,CASE WHEN @deficit>0 THEN N'balance-reconciliation-required' ELSE N'allocated' END,@deficit,@actor);
 SET @event=CONVERT(bigint,SCOPE_IDENTITY());
 INSERT dbo.EmployeeExpenseAllocationLine(EventID,TenantID,BranchID,EmpID,PayrollMonth,SourceSliceID,Ordinal,AmountMinor,LineKind)
 VALUES(@event,@tenant,@branch,@emp,@month,@slice,1,@amount,N'reduce');`);
 return{...posted,idempotentReplay:false};
}
export async function proveUnifiedCashCreditReversalSourceDraft(t:Transaction,s:EmployeeExpenseScope,ledger:number){
 const r=await bind(t,s).input('ledger',sql.Int,ledger).query(`
 SELECT TOP(2)e.CashMoveID,e.AmountMinor,e.BalanceBeforeMinor,e.BalanceAfterMinor,l.AmountMinor LineMinor,src.SourceSliceID,credit.CashMoveID OriginalCashID
 FROM dbo.EmployeeExpenseAllocationEvent e WITH(UPDLOCK,HOLDLOCK)
 JOIN dbo.EmployeeExpenseAllocationLine l WITH(HOLDLOCK) ON l.EventID=e.EventID AND l.LineKind=N'reduce'
 JOIN dbo.EmployeeExpenseAllocationSource src WITH(HOLDLOCK) ON src.SourceSliceID=l.SourceSliceID AND src.CreditLedgerEntryID=e.LedgerEntryID AND src.SourceKind IN(N'employee_funding',N'tip')
 JOIN dbo.TblEmpLedgerEntry credit WITH(HOLDLOCK) ON credit.ID=e.LedgerEntryID
 WHERE e.TenantID=@tenant AND e.BranchID=@branch AND e.EmpID=@emp AND e.PayrollMonth=@month AND e.LedgerEntryID=@ledger AND e.Kind=N'source-reversal'
 AND 1=(SELECT COUNT_BIG(*) FROM dbo.EmployeeExpenseAllocationLine x WITH(HOLDLOCK) WHERE x.EventID=e.EventID);`);
 if(r.recordset.length!==1)return fail('Voided cash credit lacks exact reversal receipt');
 const e=r.recordset[0],amount=pos(e.AmountMinor);
 if(pos(e.LineMinor)!==amount||exact(e.BalanceBeforeMinor,true)-exact(e.BalanceAfterMinor,true)!==amount)return fail('Cash credit reversal receipt mismatch');
 const src=await findSource(t,{tenantId:s.tenantId,branchId:s.branchId,cashMoveId:pos(e.OriginalCashID)});
 if(!src||!src.voided||src.slice!==pos(e.SourceSliceID)||src.amount!==amount||src.ledger!==ledger||src.scope.employeeId!==s.employeeId||src.scope.payrollMonth!==s.payrollMonth)return fail('Original cash credit identity changed');
 await proveReturn(t,src,pos(e.CashMoveID));return amount;
}
