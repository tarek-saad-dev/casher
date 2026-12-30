import 'server-only';
import { createHash } from 'node:crypto';
import type { Transaction } from 'mssql';
import { sql } from '@/lib/db';
import { readProductPostingById, type ProductTargetScope, type ProductPosting } from '@/lib/services/productTargetLedgerService';
import {readFreshCreditInitialDebt} from './unifiedEmployeeInitialCreditDebtDraft';
import { lockUnifiedExpenseCreditScope } from './unifiedEmployeeExpenseCreditDraft';
import { readProductClaimBalances, productClaimSchemaAvailable } from '@/lib/services/productTargetClaimRolloverService';
import { allocateProductTargetPayout } from '@/lib/services/productTargetPayoutAllocationService';
import type { EmployeeExpenseScope, ExpenseSourceSlice } from './unifiedEmployeeExpenseAllocation';

const fail=(message:string):never=>{throw new Error(message);};
const pos=(n:number)=>Number.isSafeInteger(n)&&n>0;
const uuid=(s:string)=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
const eq=(a:string,b:string)=>a.toLowerCase()===b.toLowerCase();

/** Stable distinct replay key for existing product-allocation ledger, not an
 * independently generated request or an additional cash movement. */
export function unifiedProductAllocationRequestId(expenseRequestId:string,postingId:number):string{
 if(!uuid(expenseRequestId)||!pos(postingId))return fail('Invalid unified product allocation identity');
 const hex=createHash('sha256').update('casher:unified-product-target:v1:'+expenseRequestId.toLowerCase()+':'+postingId).digest('hex');
 return `${hex.slice(0,8)}-${hex.slice(8,12)}-5${hex.slice(13,16)}-a${hex.slice(17,20)}-${hex.slice(20,32)}`;
}

export function assertDirectProductClaimAgreement(input:{scope:EmployeeExpenseScope;posting:ProductPosting;originalMinor:number;reducedMinor:number;consumedMinor:number;activeMoves:number;remainingMinor:number}){
 const {scope,posting,originalMinor,reducedMinor,consumedMinor,activeMoves,remainingMinor}=input;
 if(!eq(posting.TenantID,scope.tenantId)||posting.BranchID!==scope.branchId||posting.SellerEmpID!==scope.employeeId||posting.PayrollMonth!==scope.payrollMonth
   ||posting.Kind!=='credit'||posting.LedgerMatches!==1||posting.SourceVersion!==1||!pos(posting.PostingID)||!pos(posting.LedgerEntryID)
   ||!pos(originalMinor)||posting.EarnedMinor!==originalMinor||reducedMinor!==0||activeMoves!==0||
   !Number.isSafeInteger(consumedMinor)||consumedMinor<0||consumedMinor>originalMinor||remainingMinor!==originalMinor-consumedMinor)
   return fail('Product source, claim and immutable allocation evidence disagree');
}

/** Called only for a newly committed-to-caller (not replayed) product posting.
 * No historical scan or backfill. Must share posting transaction and lock. */
export async function captureNewProductExpenseSource(tx:Transaction,scope:ProductTargetScope,created:ProductPosting){
 const employeeScope={tenantId:scope.tenantId,branchId:scope.branchId,employeeId:created.SellerEmpID,payrollMonth:created.PayrollMonth};
 await lockUnifiedExpenseCreditScope(tx,employeeScope);
 const p=await readProductPostingById(tx,scope,created.PostingID);
 assertDirectProductClaimAgreement({scope:employeeScope,posting:p,originalMinor:created.EarnedMinor,reducedMinor:0,consumedMinor:0,activeMoves:0,remainingMinor:created.EarnedMinor});
 if(p.LedgerEntryID!==created.LedgerEntryID||p.PayrollMonth<'2026-12'||p.ActorUserID!==scope.actorUserId)return fail('New product credit identity changed');
 const initial=await readFreshCreditInitialDebt(tx,employeeScope,p.EarnedMinor);
 const r=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,scope.tenantId).input('branch',sql.Int,scope.branchId)
  .input('emp',sql.Int,p.SellerEmpID).input('month',sql.Char(7),p.PayrollMonth).input('ledger',sql.Int,p.LedgerEntryID)
  .input('amount',sql.BigInt,p.EarnedMinor).input('actor',sql.Int,scope.actorUserId)
  .input('before',sql.BigInt,initial.beforeMinor).input('after',sql.BigInt,initial.afterMinor).input('debt',sql.BigInt,initial.debtAbsorbedMinor).query(`
  IF @@TRANCOUNT=0 OR XACT_STATE()<>1 THROW 51486,'Product expense source requires existing transaction',1;
  INSERT dbo.EmployeeExpenseAllocationSource(TenantID,BranchID,EmpID,PayrollMonth,CreditLedgerEntryID,CreditMinor,Ordinal,OriginalSliceMinor,SourceKind,CostCenter,
    OriginCreditEntryID,OriginBranchID,OriginPayrollMonth,ActorUserID,InitialBalanceBeforeMinor,InitialBalanceAfterMinor,InitialDebtAbsorbedMinor)
  OUTPUT INSERTED.SourceSliceID
  VALUES(@tenant,@branch,@emp,@month,@ledger,@amount,1,@amount,N'product_target',N'retail-product',@ledger,@branch,@month,@actor,@before,@after,@debt);
  `);
 if(r.recordset.length!==1||!pos(Number(r.recordset[0].SourceSliceID)))return fail('Missing immutable product source receipt');
}

/** Initial bridge for direct current-month claim only: old explicit payout
 * allocations, carryovers, reversal or ambiguity block rather than guessed.
 * Product claim and source capacities must independently agree. */
export async function proveDirectProductExpenseSource(tx:Transaction,scope:EmployeeExpenseScope,actorUserId:number,ledgerId:number,originalMinor:number,reducedMinor:number,consumedMinor:number){
 const r=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,scope.tenantId).input('branch',sql.Int,scope.branchId)
  .input('ledger',sql.Int,ledgerId).query(`
  SELECT TOP(2) p.PostingID FROM dbo.ProductTargetLedgerPosting p WITH(UPDLOCK,HOLDLOCK)
  WHERE p.TenantID=@tenant AND p.BranchID=@branch AND p.LedgerEntryID=@ledger AND p.Kind=N'credit'
    AND NOT EXISTS(SELECT 1 FROM dbo.ProductTargetLedgerPosting z WITH(UPDLOCK,HOLDLOCK) WHERE z.OriginalPostingID=p.PostingID AND z.Kind=N'reversal');
  `);
 if(r.recordset.length!==1)return fail('Product source does not prove exact unreversed posting');
 const productScope={tenantId:scope.tenantId,branchId:scope.branchId,actorUserId};
 const posting=await readProductPostingById(tx,productScope,Number(r.recordset[0].PostingID));
 if(posting.LedgerEntryID!==ledgerId)return fail('Product source ledger identity changed');
 if(!await productClaimSchemaAvailable(tx,productScope))return fail('Product claim schema unavailable');
 const claim=await readProductClaimBalances(tx,productScope,posting);
 assertDirectProductClaimAgreement({scope,posting,originalMinor,reducedMinor,consumedMinor,activeMoves:claim.moves.length,remainingMinor:claim.remaining.get(scope.payrollMonth)??-1});
 return posting;
}

export async function appendUnifiedProductAllocation(tx:Transaction,scope:EmployeeExpenseScope,actorUserId:number,input:{expenseRequestId:string;postingId:number;ledgerDebitId:number;amountMinor:number}){
 if(!pos(input.amountMinor)||!pos(input.ledgerDebitId))return fail('Invalid product expense allocation');
 const r=await allocateProductTargetPayout(tx,{tenantId:scope.tenantId,branchId:scope.branchId,actorUserId},{
   creditPostingId:input.postingId,payoutLedgerEntryId:input.ledgerDebitId,amountMinor:input.amountMinor,
   requestId:unifiedProductAllocationRequestId(input.expenseRequestId,input.postingId),reason:'Unified employee expense exact waterfall allocation'},true);
 if(r.replayed||r.allocation.AmountMinor!==input.amountMinor||r.allocation.PayoutLedgerEntryID!==input.ledgerDebitId)
   return fail('Product allocation must match newly posted expense');
 return r.allocation.AllocationID;
}

/** Replay must prove that the matching existing product allocation is still
 * active. Legacy payout edits/reversals never silently heal the new receipt. */
export async function proveUnifiedProductExpenseReplay(tx:Transaction,scope:EmployeeExpenseScope,input:{expenseRequestId:string;ledgerDebitId:number;eventId:number}){
 const r=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,scope.tenantId).input('branch',sql.Int,scope.branchId)
   .input('emp',sql.Int,scope.employeeId).input('month',sql.Char(7),scope.payrollMonth).input('event',sql.BigInt,input.eventId).query(`
   SELECT SUM(CONVERT(decimal(38,0),l.AmountMinor)) AmountMinor,s.OriginCreditEntryID CreditLedgerEntryID FROM dbo.EmployeeExpenseAllocationLine l WITH(UPDLOCK,HOLDLOCK)
   JOIN dbo.EmployeeExpenseAllocationSource s WITH(UPDLOCK,HOLDLOCK) ON s.SourceSliceID=l.SourceSliceID
   WHERE l.EventID=@event AND l.TenantID=@tenant AND l.BranchID=@branch AND l.EmpID=@emp AND l.PayrollMonth=@month
     AND l.LineKind=N'consume' AND s.CostCenter=N'retail-product' GROUP BY s.OriginCreditEntryID;
   `);
 for(const row of r.recordset){
   const a=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,scope.tenantId).input('branch',sql.Int,scope.branchId)
     .input('emp',sql.Int,scope.employeeId).input('month',sql.Char(7),scope.payrollMonth).input('debit',sql.Int,input.ledgerDebitId)
     .input('ledger',sql.Int,Number(row.CreditLedgerEntryID)).input('amount',sql.BigInt,Number(row.AmountMinor)).query(`
     SELECT TOP(2) p.PostingID,a.OperationRequestID FROM dbo.ProductTargetLedgerPosting p WITH(UPDLOCK,HOLDLOCK)
     JOIN dbo.ProductTargetPayoutAllocation a WITH(UPDLOCK,HOLDLOCK) ON a.CreditPostingID=p.PostingID
      AND a.TenantID=p.TenantID AND a.BranchID=p.BranchID AND a.SellerEmpID=p.SellerEmpID
     WHERE p.TenantID=@tenant AND p.BranchID=@branch AND p.SellerEmpID=@emp AND p.PayrollMonth<=@month AND p.LedgerEntryID=@ledger AND p.Kind=N'credit'
       AND a.PayrollMonth=@month AND a.PayoutLedgerEntryID=@debit AND a.Kind=N'allocate' AND a.AmountMinor=@amount
       AND NOT EXISTS(SELECT 1 FROM dbo.ProductTargetPayoutAllocation z WITH(UPDLOCK,HOLDLOCK) WHERE z.OriginalAllocationID=a.AllocationID AND z.Kind=N'reverse');
     `);
   if(a.recordset.length!==1||!eq(String(a.recordset[0].OperationRequestID),unifiedProductAllocationRequestId(input.expenseRequestId,Number(a.recordset[0].PostingID))))
      return fail('Product expense replay lacks active exact product allocation');
 }
}

/** Verify all current direct/carried slices by original product posting. A
 * single generic destination ledger credit can contain several roots, and a
 * root can have several slices in one month. The independent claim remaining
 * must agree with the SUM of exactly proved available slices, not each slice.
 */
export async function proveUnifiedProductSourceGroups(tx:Transaction,scope:EmployeeExpenseScope,actorUserId:number,sources:ReadonlyArray<ExpenseSourceSlice>,postingBySourceSlice:Map<number,number>){
 const groups=new Map<number,ExpenseSourceSlice[]>();
 for(const s of sources){
   if(s.costCenter!=='retail-product')continue;
   if(s.kind==='settlement'&&s.originScope?.branchId!==scope.branchId){
     // Exact canonical cross-branch destination is negative and the entire
     // incoming product slice was proved as debt absorption; no destination
     // claim can ever be paid. Original branch claim reader proves the offset.
     if(!s.originCreditEntryId||!s.originScope||s.originScope.employeeId!==scope.employeeId||!eq(s.originScope.tenantId,scope.tenantId)||
        s.originScope.payrollMonth>scope.payrollMonth||s.netCapacityMinor!==0||s.consumedMinor!==0)return fail('Cross-branch product must be fully absorbed debt; positive destination claim unavailable');
     continue;
   }
   if(!s.originCreditEntryId||!s.originScope||s.originScope.branchId!==scope.branchId||s.originScope.employeeId!==scope.employeeId||
      !eq(s.originScope.tenantId,scope.tenantId)||s.originScope.payrollMonth>scope.payrollMonth||!['product_target','carryover'].includes(s.kind))
      return fail('Invalid unified product root scope');
   const g=groups.get(s.originCreditEntryId)??[];g.push(s);groups.set(s.originCreditEntryId,g);
 }
 const productScope={tenantId:scope.tenantId,branchId:scope.branchId,actorUserId};
 for(const [root,group] of groups){
   const r=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,scope.tenantId).input('branch',sql.Int,scope.branchId).input('ledger',sql.Int,root).query(`
     SELECT TOP(2) p.PostingID FROM dbo.ProductTargetLedgerPosting p WITH(UPDLOCK,HOLDLOCK)
     WHERE p.TenantID=@tenant AND p.BranchID=@branch AND p.LedgerEntryID=@ledger AND p.Kind=N'credit'
       AND NOT EXISTS(SELECT 1 FROM dbo.ProductTargetLedgerPosting z WITH(UPDLOCK,HOLDLOCK) WHERE z.OriginalPostingID=p.PostingID AND z.Kind=N'reversal');
   `);
   if(r.recordset.length!==1)return fail('Retail root posting not proved or reversed');
   const posting=await readProductPostingById(tx,productScope,Number(r.recordset[0].PostingID));
   if(posting.Kind!=='credit'||posting.LedgerEntryID!==root||posting.SellerEmpID!==scope.employeeId||group.some(s=>s.originScope?.payrollMonth!==posting.PayrollMonth))
     return fail('Unified root posting scope mismatch');
   if(!await productClaimSchemaAvailable(tx,productScope))return fail('Product claim schema unavailable');
   const claim=await readProductClaimBalances(tx,productScope,posting,true);
   if(claim.moves.length)return fail('Legacy product rollover requires review');
   const available=group.reduce((n,s)=>n+Math.max(0,s.netCapacityMinor-s.consumedMinor),0);
   if(!Number.isSafeInteger(available)||(!claim.funded.has(scope.payrollMonth)?available!==0||group.some(s=>s.kind!=='carryover'||s.netCapacityMinor!==0):available!==claim.remaining.get(scope.payrollMonth)))return fail('Product claim and unified source capacities do not reconcile');
   for(const s of group){
     if(postingBySourceSlice.has(s.sourceSliceId))return fail('Duplicate product source slice identity');
     postingBySourceSlice.set(s.sourceSliceId,posting.PostingID);
   }
 }
}
