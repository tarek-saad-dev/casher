import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {createHash} from 'node:crypto';
import {readProductPostingById,type ProductTargetScope,type ProductPosting} from '@/lib/services/productTargetLedgerService';
import {lockUnifiedExpenseCreditScope} from './unifiedEmployeeExpenseCreditDraft';
import {readUnifiedEmployeeExpenseDraftBalance} from './unifiedEmployeeExpenseSqlDraft';
import {readProductClaimBalances} from '@/lib/services/productTargetClaimRolloverService';
const fail=(m:string):never=>{throw new Error(m);};
const exact=(x:unknown)=>{const n=Number(x);if(!Number.isSafeInteger(n)||n<0||x===null)return fail('Invalid exact product reversal amount');return n;};
const scopeFor=(s:ProductTargetScope,p:ProductPosting)=>({tenantId:s.tenantId,branchId:s.branchId,employeeId:p.SellerEmpID,payrollMonth:p.PayrollMonth});
const hash=(p:ProductPosting)=>createHash('sha256').update('unified-product-credit-reversal:v1:'+p.TenantID.toLowerCase()+':'+p.BranchID+':'+p.PostingID+':'+p.LedgerEntryID+':'+p.OriginalPostingID+':'+p.OperationRequestID).digest();
type Plan={sliceId:number;balanceBeforeMinor:number;originalMinor:number;deficitMinor:number};
/** Product reversal needs an exact current source and no active transfer.
 * The original product debit writer remains the sole real ledger effect. */
export async function prepareUnifiedProductCreditReversalDraft(tx:Transaction,s:ProductTargetScope,p:ProductPosting):Promise<Plan>{
 const scope=scopeFor(s,p);await lockUnifiedExpenseCreditScope(tx,scope);
 const claim=await readProductClaimBalances(tx,s,p,true);
 if(claim.moves.length||claim.unifiedMoves.some(m=>!m.reversed))return fail('Reverse all linked retail transfer lineage before credit reversal');
 const q=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,s.tenantId).input('branch',sql.Int,s.branchId).input('emp',sql.Int,p.SellerEmpID)
  .input('month',sql.Char(7),p.PayrollMonth).input('ledger',sql.Int,p.LedgerEntryID).query(`
  SELECT TOP(2) SourceSliceID,OriginalSliceMinor FROM dbo.EmployeeExpenseAllocationSource WITH(UPDLOCK,HOLDLOCK)
  WHERE TenantID=@tenant AND BranchID=@branch AND EmpID=@emp AND PayrollMonth=@month AND CreditLedgerEntryID=@ledger
   AND SourceKind=N'product_target' AND CostCenter=N'retail-product' AND OriginCreditEntryID=@ledger AND OriginBranchID=@branch AND OriginPayrollMonth=@month;`);
 if(q.recordset.length!==1||exact(q.recordset[0].OriginalSliceMinor)!==p.EarnedMinor)return fail('Product reversal requires new exact source, no historical backfill');
 const remaining=claim.remaining.get(p.PayrollMonth);
 if(remaining===undefined||remaining<0||remaining>p.EarnedMinor)return fail('Product claim reversal residual invalid');
 return{sliceId:exact(q.recordset[0].SourceSliceID),balanceBeforeMinor:await readUnifiedEmployeeExpenseDraftBalance(tx,scope),originalMinor:p.EarnedMinor,deficitMinor:p.EarnedMinor-remaining};
}
export async function captureUnifiedProductCreditReversalDraft(tx:Transaction,s:ProductTargetScope,original:ProductPosting,reversal:ProductPosting,plan:Plan){
 const scope=scopeFor(s,original);
 const p=await readProductPostingById(tx,s,reversal.PostingID);
 if(p.Kind!=='reversal'||p.OriginalPostingID!==original.PostingID||p.SellerEmpID!==original.SellerEmpID||p.PayrollMonth!==original.PayrollMonth||
  p.EarnedMinor!==original.EarnedMinor||p.ActorUserID!==s.actorUserId||p.ReversalProofID===null||p.LedgerEntryID!==reversal.LedgerEntryID||plan.originalMinor!==p.EarnedMinor)return fail('Canonical product reversal identity changed');
 const after=await readUnifiedEmployeeExpenseDraftBalance(tx,scope);
 if(after!==plan.balanceBeforeMinor-plan.originalMinor)return fail('Real product reversal debit balance mismatch');
 const q=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,s.tenantId).input('branch',sql.Int,s.branchId).input('emp',sql.Int,p.SellerEmpID)
  .input('month',sql.Char(7),p.PayrollMonth).input('request',sql.UniqueIdentifier,p.OperationRequestID).input('hash',sql.VarBinary(32),hash(p))
  .input('ledger',sql.Int,p.LedgerEntryID).input('actor',sql.Int,s.actorUserId).input('amount',sql.BigInt,p.EarnedMinor)
  .input('before',sql.BigInt,plan.balanceBeforeMinor).input('after',sql.BigInt,after).input('deficit',sql.BigInt,plan.deficitMinor).input('slice',sql.BigInt,plan.sliceId).query(`
  IF @@TRANCOUNT=0 OR XACT_STATE()<>1 THROW 51660,'Product reversal requires existing transaction',1;
  DECLARE @event bigint;
  INSERT dbo.EmployeeExpenseAllocationEvent(TenantID,BranchID,EmpID,PayrollMonth,RequestID,IntentHash,Kind,LedgerEntryID,AmountMinor,BalanceBeforeMinor,BalanceAfterMinor,SourceStatus,UnreconciledCreditDebtMinor,ActorUserID)
  VALUES(@tenant,@branch,@emp,@month,@request,@hash,N'source-reversal',@ledger,@amount,@before,@after,CASE WHEN @deficit>0 THEN N'balance-reconciliation-required' ELSE N'allocated' END,@deficit,@actor);
  SET @event=CONVERT(bigint,SCOPE_IDENTITY());
  INSERT dbo.EmployeeExpenseAllocationLine(EventID,TenantID,BranchID,EmpID,PayrollMonth,SourceSliceID,Ordinal,AmountMinor,LineKind)
  VALUES(@event,@tenant,@branch,@emp,@month,@slice,1,@amount,N'reduce');
  SELECT @event EventID;`);
 if(q.recordset.length!==1)return fail('Product source reversal receipt absent');
}
/** Read-only, never infer a source reversal from a bare debit. */
export async function readUnifiedProductCreditReversalDraft(tx:Transaction,s:ProductTargetScope,original:ProductPosting){
 const q=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,s.tenantId).input('branch',sql.Int,s.branchId).input('root',sql.Int,original.PostingID).query(`
 SELECT TOP(2) PostingID FROM dbo.ProductTargetLedgerPosting WITH(UPDLOCK,HOLDLOCK)
 WHERE TenantID=@tenant AND BranchID=@branch AND Kind=N'reversal' AND OriginalPostingID=@root;`);
 if(!q.recordset.length)return null;
 if(q.recordset.length!==1)return fail('Multiple product credit reversals');
 const p=await readProductPostingById(tx,s,exact(q.recordset[0].PostingID));
 if(p.Kind!=='reversal'||p.OriginalPostingID!==original.PostingID||p.SellerEmpID!==original.SellerEmpID||p.PayrollMonth!==original.PayrollMonth||p.EarnedMinor!==original.EarnedMinor)return fail('Product reversal posting mismatch');
 const r=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,s.tenantId).input('branch',sql.Int,s.branchId).input('emp',sql.Int,p.SellerEmpID)
   .input('month',sql.Char(7),p.PayrollMonth).input('ledger',sql.Int,p.LedgerEntryID).input('request',sql.UniqueIdentifier,p.OperationRequestID).input('root',sql.Int,original.LedgerEntryID).query(`
   SELECT TOP(2) e.IntentHash,e.AmountMinor,e.BalanceBeforeMinor,e.BalanceAfterMinor,e.ActorUserID,e.UnreconciledCreditDebtMinor,l.AmountMinor LineMinor,s.SourceSliceID
   FROM dbo.EmployeeExpenseAllocationEvent e WITH(UPDLOCK,HOLDLOCK)
   JOIN dbo.EmployeeExpenseAllocationLine l WITH(HOLDLOCK) ON l.EventID=e.EventID AND l.LineKind=N'reduce'
   JOIN dbo.EmployeeExpenseAllocationSource s WITH(HOLDLOCK) ON s.SourceSliceID=l.SourceSliceID AND s.CreditLedgerEntryID=@root AND s.SourceKind=N'product_target'
   WHERE e.TenantID=@tenant AND e.BranchID=@branch AND e.EmpID=@emp AND e.PayrollMonth=@month AND e.Kind=N'source-reversal'
    AND e.LedgerEntryID=@ledger AND e.RequestID=@request AND e.CashMoveID IS NULL
    AND 1=(SELECT COUNT_BIG(*) FROM dbo.EmployeeExpenseAllocationLine x WITH(HOLDLOCK) WHERE x.EventID=e.EventID);
   `);
 const e=r.recordset[0];
 if(r.recordset.length!==1||!Buffer.from(e.IntentHash).equals(hash(p))||exact(e.AmountMinor)!==p.EarnedMinor||exact(e.LineMinor)!==p.EarnedMinor||
   Number(e.BalanceBeforeMinor)-Number(e.BalanceAfterMinor)!==p.EarnedMinor||exact(e.ActorUserID)!==p.ActorUserID||exact(e.UnreconciledCreditDebtMinor)>p.EarnedMinor)return fail('Retail reversal missing exact source compensation proof');
 return{ledgerEntryId:p.LedgerEntryID,sourceSliceId:exact(e.SourceSliceID),reversalPostingId:p.PostingID};
}
