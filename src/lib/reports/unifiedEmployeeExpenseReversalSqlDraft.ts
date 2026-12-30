import 'server-only';
import {createHash} from 'node:crypto';
import type { Transaction } from 'mssql';
import {sql} from '@/lib/db';
import {lockUnifiedExpenseCreditScope} from './unifiedEmployeeExpenseCreditDraft';
import {readUnifiedEmployeeExpenseDraftBalance,readUnifiedEmployeeExpenseDraftSources} from './unifiedEmployeeExpenseSqlDraft';
import {proveUnifiedProductExpenseReplay} from './unifiedEmployeeProductBridgeDraft';
import {reverseProductTargetPayoutAllocation} from '@/lib/services/productTargetPayoutAllocationService';
import type {EmployeeExpenseScope} from './unifiedEmployeeExpenseAllocation';
const fail=(m:string):never=>{throw new Error(m);};
const uuid=(s:string)=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
function exact(v:unknown,signed=false){const n=Number(v);if(v===null||v===undefined||!Number.isSafeInteger(n)||(!signed&&n<0))return fail('Invalid expense reversal amount/identity');return n;}
function id(v:unknown){const n=exact(v);if(!n)return fail('Missing expense reversal identity');return n;}
const bind=(tx:Transaction,s:EmployeeExpenseScope)=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,s.tenantId).input('branch',sql.Int,s.branchId).input('emp',sql.Int,s.employeeId).input('month',sql.Char(7),s.payrollMonth);
const hash=(s:string)=>createHash('sha256').update(s,'utf8').digest();
function allocationReverseKey(request:string,allocationId:number){const h=hash('unified-expense-product-reverse:'+request.toLowerCase()+':'+allocationId).toString('hex');return `${h.slice(0,8)}-${h.slice(8,12)}-5${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`;}
type Input={scope:EmployeeExpenseScope;actorUserId:number;originalCashMoveId:number;requestId:string;reason:string;
 authorize:()=>Promise<void>;verifyOperationalContext:(tx:Transaction)=>Promise<void>;
 postCanonicalReverse:(tx:Transaction)=>Promise<{reversalCashMoveId:number;ledgerVoidedCount:number}>};
const fingerprint=(p:Input)=>JSON.stringify(['unified-employee-expense-reverse-v1',p.scope.tenantId.toLowerCase(),p.scope.branchId,p.scope.employeeId,p.scope.payrollMonth,p.originalCashMoveId,p.requestId.toLowerCase(),p.actorUserId,p.reason.trim()]);
async function proveCashAndLedger(tx:Transaction,p:Input,ledger:number,amount:number,reversal:number|null){
 const q=await bind(tx,p.scope).input('cash',sql.Int,p.originalCashMoveId).input('ledger',sql.Int,ledger).input('amount',sql.BigInt,amount).input('reverse',sql.Int,reversal).query(`
  SELECT TOP(2) l.ID,cm.ID CashID FROM dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK)
  JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=l.EmpID AND e.TenantId=@tenant
  JOIN dbo.TblCashMove cm WITH(UPDLOCK,HOLDLOCK) ON cm.ID=l.CashMoveID AND cm.BranchID=l.BranchID
  JOIN dbo.TblExpINCat cat WITH(HOLDLOCK) ON cat.ExpINID=cm.ExpINID AND cat.TenantId=@tenant AND cat.ExpINType=N'مصروفات'
  JOIN dbo.TblPaymentMethods pm WITH(HOLDLOCK) ON pm.PaymentID=cm.PaymentMethodID AND pm.TenantId=@tenant
  WHERE l.ID=@ledger AND l.BranchID=@branch AND l.EmpID=@emp AND l.PayrollMonth=@month AND l.EntryDirection=N'debit' AND l.EntryReason=N'advance'
    AND l.RefType=N'TblCashMove' AND l.RefID=cm.ID AND cm.ID=@cash AND l.Amount*100=@amount AND cm.GrandTolal*100=@amount
    AND cm.invType=N'مصروفات' AND cm.inOut=N'out' AND cm.ReversalOfCashMoveId IS NULL AND l.EntryDate=CONVERT(date,cm.invDate)
    AND ((@reverse IS NULL AND l.IsVoided=0 AND ISNULL(cm.IsReversed,0)=0 AND 1=(SELECT COUNT_BIG(*) FROM dbo.TblEmpLedgerEntry k WITH(HOLDLOCK) WHERE k.CashMoveID=cm.ID AND k.IsVoided=0) AND NOT EXISTS(SELECT 1 FROM dbo.TblCashMove z WITH(HOLDLOCK) WHERE z.ReversalOfCashMoveId=cm.ID))
      OR(@reverse IS NOT NULL AND l.IsVoided=1 AND cm.IsReversed=1
       AND 1=(SELECT COUNT_BIG(*) FROM dbo.TblCashMove z WITH(UPDLOCK,HOLDLOCK) WHERE z.ReversalOfCashMoveId=cm.ID)
       AND EXISTS(SELECT 1 FROM dbo.TblCashMove z WITH(UPDLOCK,HOLDLOCK) WHERE z.ID=@reverse AND z.ReversalOfCashMoveId=cm.ID AND z.BranchID=cm.BranchID
        AND z.ExpINID=cm.ExpINID AND z.PaymentMethodID=cm.PaymentMethodID AND z.BusinessDayID=cm.BusinessDayID AND z.ShiftMoveID=cm.ShiftMoveID
        AND z.invType=cm.invType AND z.inOut=cm.inOut AND CONVERT(date,z.invDate)=CONVERT(date,cm.invDate) AND z.GrandTolal*100=-@amount AND ISNULL(z.IsReversed,0)=0)
       AND NOT EXISTS(SELECT 1 FROM dbo.TblEmpLedgerEntry z WITH(HOLDLOCK) WHERE z.CashMoveID IN(@reverse,cm.ID) AND z.IsVoided=0)));
  `);
 if(q.recordset.length!==1)return fail('Exact linked cash reversal/voided ledger proof unavailable');
}
async function originalLines(tx:Transaction,s:EmployeeExpenseScope,event:number,amount:number){
 const r=await bind(tx,s).input('event',sql.BigInt,event).query(`
  SELECT l.AllocationLineID,l.SourceSliceID,l.AmountMinor,l.LineKind,s.CostCenter,s.OriginCreditEntryID
  FROM dbo.EmployeeExpenseAllocationLine l WITH(UPDLOCK,HOLDLOCK)
  LEFT JOIN dbo.EmployeeExpenseAllocationSource s WITH(UPDLOCK,HOLDLOCK) ON s.SourceSliceID=l.SourceSliceID AND s.TenantID=l.TenantID AND s.BranchID=l.BranchID AND s.EmpID=l.EmpID AND s.PayrollMonth=l.PayrollMonth
  WHERE l.EventID=@event AND l.TenantID=@tenant AND l.BranchID=@branch AND l.EmpID=@emp AND l.PayrollMonth=@month ORDER BY l.Ordinal;`);
 let total=0;
 for(const x of r.recordset){
  const n=id(x.AmountMinor);total+=n;
  if(!Number.isSafeInteger(total)||!['consume','unverified-balance','uncovered-debt'].includes(x.LineKind)||
   (x.LineKind==='consume'?x.SourceSliceID===null||!x.CostCenter:x.SourceSliceID!==null))return fail('Original expense has invalid immutable source lines');
 }
 if(total!==amount)return fail('Original expense source lines do not conserve actual debit');
 return r.recordset;
}
async function productRows(tx:Transaction,p:Input,ledger:number){
 const r=await bind(tx,p.scope).input('ledger',sql.Int,ledger).query(`
  SELECT a.AllocationID,a.AmountMinor,a.CreditPostingID,a.OperationRequestID FROM dbo.ProductTargetPayoutAllocation a WITH(UPDLOCK,HOLDLOCK)
  WHERE a.TenantID=@tenant AND a.BranchID=@branch AND a.SellerEmpID=@emp AND a.PayrollMonth=@month AND a.PayoutLedgerEntryID=@ledger AND a.Kind=N'allocate'
    AND NOT EXISTS(SELECT 1 FROM dbo.ProductTargetPayoutAllocation v WITH(HOLDLOCK) WHERE v.OriginalAllocationID=a.AllocationID AND v.Kind=N'reverse');`);
 return r.recordset;
}

/** Existing treasury reversal creates ONE negative cash row and voids SAME
 * ledger ID; this coordinator attaches verifiable restores, not another
 * cash payment/credit. Caller owns transaction and signed day/shift auth.
 * No runtime caller until every reversal/edit/hard-delete port is aligned. */
export async function executeUnifiedExpenseReversalDraft(tx:Transaction,p:Input){
 if(!uuid(p.requestId)||!Number.isSafeInteger(p.actorUserId)||p.actorUserId<=0||!Number.isSafeInteger(p.originalCashMoveId)||p.originalCashMoveId<=0||
    typeof p.reason!=='string'||p.reason.trim().length<3||p.reason.trim().length>200||p.scope.payrollMonth<'2026-12')return fail('Invalid expense reversal command');
 await p.authorize();
 await bind(tx,p.scope).input('request',sql.UniqueIdentifier,p.requestId).query(`
  IF @@TRANCOUNT=0 OR XACT_STATE()<>1 THROW 51530,'Expense reversal requires existing transaction',1;
  DECLARE @result int,@resource nvarchar(255)=N'EmployeeExpenseRequest:'+LOWER(CONVERT(nvarchar(36),@tenant))+N':'+LOWER(CONVERT(nvarchar(36),@request));
  EXEC @result=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
  IF @result<0 THROW 51531,'Expense reversal request lock unavailable',1;`);
 await lockUnifiedExpenseCreditScope(tx,p.scope);
 const orig=await bind(tx,p.scope).input('cash',sql.Int,p.originalCashMoveId).query(`
  SELECT TOP(2) EventID,LedgerEntryID,AmountMinor,RequestID,SourceStatus FROM dbo.EmployeeExpenseAllocationEvent WITH(UPDLOCK,HOLDLOCK)
  WHERE TenantID=@tenant AND BranchID=@branch AND EmpID=@emp AND PayrollMonth=@month AND CashMoveID=@cash AND Kind=N'expense';`);
 if(orig.recordset.length!==1)return fail('Original expense lacks immutable allocation receipt; no historical attribution');
 const e=orig.recordset[0],event=id(e.EventID),ledger=id(e.LedgerEntryID),amount=id(e.AmountMinor);
 const lines=await originalLines(tx,p.scope,event,amount),retailMinor=lines.filter(x=>x.CostCenter==='retail-product').reduce((n,x)=>n+id(x.AmountMinor),0);
 const cap=await new sql.Request(tx).query("SELECT CASE WHEN OBJECT_ID(N'dbo.ProductTargetPayoutAllocation',N'U') IS NOT NULL THEN 1 ELSE 0 END present;");
 const productAvailable=Number(cap.recordset[0]?.present)===1;
 if(retailMinor>0&&!productAvailable)return fail('Product reversal proof schema unavailable');
 const prior=await bind(tx,p.scope).input('event',sql.BigInt,event).input('request',sql.UniqueIdentifier,p.requestId).query(`
  SELECT TOP(2) EventID,OriginalEventID,Kind,ActorUserID,IntentHash,CashMoveID,LedgerEntryID,AmountMinor
  FROM dbo.EmployeeExpenseAllocationEvent WITH(UPDLOCK,HOLDLOCK) WHERE TenantID=@tenant AND (OriginalEventID=@event OR RequestID=@request);`);
 if(prior.recordset.length){
   const z=prior.recordset[0];
   if(prior.recordset.length!==1||z.Kind!=='expense-reversal'||id(z.OriginalEventID)!==event||id(z.ActorUserID)!==p.actorUserId||
      id(z.LedgerEntryID)!==ledger||id(z.AmountMinor)!==amount||!Buffer.isBuffer(z.IntentHash)||!z.IntentHash.equals(hash(fingerprint(p))))return fail('Conflicting expense reversal replay');
   const reverse=id(z.CashMoveID);await proveCashAndLedger(tx,p,ledger,amount,reverse);
   const restored=await bind(tx,p.scope).input('event',sql.BigInt,id(z.EventID)).query(`
     SELECT l.OriginalLineID,l.AmountMinor,l.LineKind,l.SourceSliceID FROM dbo.EmployeeExpenseAllocationLine l WITH(UPDLOCK,HOLDLOCK) WHERE l.EventID=@event ORDER BY l.Ordinal;`);
   if(restored.recordset.length!==lines.length||restored.recordset.some((x,i)=>id(x.OriginalLineID)!==id(lines[i].AllocationLineID)||id(x.AmountMinor)!==id(lines[i].AmountMinor)
     ||x.LineKind!==(lines[i].LineKind==='consume'?'restore':lines[i].LineKind)||Number(x.SourceSliceID??0)!==Number(lines[i].SourceSliceID??0)))
     return fail('Expense reversal source proof changed');
   if(productAvailable&&(await productRows(tx,p,ledger)).length)return fail('Active product allocation remains on reversed expense');
   if(retailMinor>0){
    const rev=await bind(tx,p.scope).input('ledger',sql.Int,ledger).query(`
      SELECT a.AllocationID,z.AmountMinor,z.OperationRequestID FROM dbo.ProductTargetPayoutAllocation a WITH(HOLDLOCK)
      JOIN dbo.ProductTargetPayoutAllocation z WITH(HOLDLOCK) ON z.OriginalAllocationID=a.AllocationID AND z.Kind=N'reverse' AND z.PayoutLedgerEntryID=a.PayoutLedgerEntryID AND z.AmountMinor=a.AmountMinor
      WHERE a.TenantID=@tenant AND a.BranchID=@branch AND a.SellerEmpID=@emp AND a.PayrollMonth=@month AND a.Kind=N'allocate' AND a.PayoutLedgerEntryID=@ledger;`);
    if(rev.recordset.reduce((n,x)=>n+id(x.AmountMinor),0)!==retailMinor||rev.recordset.some(x=>String(x.OperationRequestID).toLowerCase()!==allocationReverseKey(p.requestId,id(x.AllocationID))))return fail('Product reversal evidence changed');
   }
   return{reversalCashMoveId:reverse,ledgerVoidedCount:1,replayed:true};
 }
 await p.verifyOperationalContext(tx);
 await proveCashAndLedger(tx,p,ledger,amount,null);
 const before=await readUnifiedEmployeeExpenseDraftBalance(tx,p.scope);
 const activeProduct=productAvailable?await productRows(tx,p,ledger):[];
 if(activeProduct.reduce((n,x)=>n+id(x.AmountMinor),0)!==retailMinor)return fail('Existing product payout allocation does not conserve original retail source amount');
 if(retailMinor>0){
   await proveUnifiedProductExpenseReplay(tx,p.scope,{expenseRequestId:String(e.RequestID),ledgerDebitId:ledger,eventId:event});
   for(const row of activeProduct){
     const undo=await reverseProductTargetPayoutAllocation(tx,{tenantId:p.scope.tenantId,branchId:p.scope.branchId,actorUserId:p.actorUserId},
       {allocationId:id(row.AllocationID),requestId:allocationReverseKey(p.requestId,id(row.AllocationID)),reason:p.reason.trim()},true);
     if(undo.replayed||undo.allocation.AmountMinor!==id(row.AmountMinor))return fail('Expected new product allocation reversal');
   }
 }
 const posted=await p.postCanonicalReverse(tx),reverse=id(posted.reversalCashMoveId);
 if(posted.ledgerVoidedCount!==1)return fail('Canonical reversal did not void exactly one employee debit');
 await proveCashAndLedger(tx,p,ledger,amount,reverse);
 const after=await readUnifiedEmployeeExpenseDraftBalance(tx,p.scope);
 if(!Number.isSafeInteger(before+amount)||after!==before+amount)return fail('Canonical expense reversal balance differs');
 const r=await bind(tx,p.scope).input('request',sql.UniqueIdentifier,p.requestId).input('hash',sql.VarBinary(32),hash(fingerprint(p))).input('ledger',sql.Int,ledger)
   .input('cash',sql.Int,reverse).input('amount',sql.BigInt,amount).input('before',sql.BigInt,before).input('after',sql.BigInt,after).input('actor',sql.Int,p.actorUserId).input('original',sql.BigInt,event).input('state',sql.NVarChar(40),e.SourceStatus).query(`
   INSERT dbo.EmployeeExpenseAllocationEvent(TenantID,BranchID,EmpID,PayrollMonth,RequestID,IntentHash,Kind,LedgerEntryID,CashMoveID,AmountMinor,BalanceBeforeMinor,BalanceAfterMinor,SourceStatus,ActorUserID,OriginalEventID)
   OUTPUT INSERTED.EventID VALUES(@tenant,@branch,@emp,@month,@request,@hash,N'expense-reversal',@ledger,@cash,@amount,@before,@after,@state,@actor,@original);`);
 const undo=id(r.recordset[0]?.EventID);
 for(const [i,x] of lines.entries())await bind(tx,p.scope).input('event',sql.BigInt,undo).input('source',sql.BigInt,x.SourceSliceID??null)
   .input('ordinal',sql.Int,i+1).input('amount',sql.BigInt,id(x.AmountMinor)).input('kind',sql.NVarChar(32),x.LineKind==='consume'?'restore':x.LineKind)
   .input('original',sql.BigInt,id(x.AllocationLineID)).query(`
     INSERT dbo.EmployeeExpenseAllocationLine(EventID,TenantID,BranchID,EmpID,PayrollMonth,SourceSliceID,Ordinal,AmountMinor,LineKind,OriginalLineID)
      VALUES(@event,@tenant,@branch,@emp,@month,@source,@ordinal,@amount,@kind,@original);`);
 // Check current retail claim capacity after its prior proof was reversed and
 // original source amounts restored. Any mismatch rolls back actual reverse.
 if(retailMinor>0)await readUnifiedEmployeeExpenseDraftSources(tx,p.scope,p.actorUserId,new Map());
 return{...posted,replayed:false};
}
