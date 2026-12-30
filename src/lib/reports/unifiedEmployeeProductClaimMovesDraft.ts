import 'server-only';
import type { Transaction } from 'mssql';
import {sql} from '@/lib/db';
import type {ProductTargetScope,ProductPosting} from '@/lib/services/productTargetLedgerService';
import {proveCrossBranchSettlementIncomingSource} from './unifiedEmployeeCrossBranchSettlementEvidenceDraft';
import {proveCarryoverIncomingSource} from './unifiedEmployeeCarryoverEvidenceDraft';
const fail=(m:string):never=>{throw new Error(m);};
const int=(v:unknown)=>{const n=Number(v);if(v===null||v===undefined||!Number.isSafeInteger(n)||n<0)return fail('Invalid unified claim movement');return n;};
const id=(v:unknown)=>{const n=int(v);if(!n)return fail('Missing unified claim movement identity');return n;};
const month=(s:unknown):s is string=>typeof s==='string'&&/^\d{4}-(0[1-9]|1[0-2])$/.test(s);
export type UnifiedProductClaimMove={kind:'carryover'|'cross-branch-debt';sourceBranchId:number;destinationBranchId:number;sourceMonth:string;destinationMonth:string;amountMinor:number;debtAbsorbedMinor:number;parentSourceId:number;destinationSourceId:number;reversed:boolean};
/** All moves are sub-slices of the ONE canonical generic carryover pair.
 * This does not create a product ledger pair, change a claim, or treat debt
 * absorption as cash paid. Verify exact root and all ancestry before use. */
export async function readUnifiedProductClaimMovementEvidence(tx:Transaction,scope:ProductTargetScope,credit:ProductPosting):Promise<UnifiedProductClaimMove[]>{
 if(credit.Kind!=='credit'||String(credit.TenantID).toLowerCase()!==scope.tenantId.toLowerCase()||credit.BranchID!==scope.branchId)return fail('Invalid unified root claim');
 const r=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,scope.tenantId).input('branch',sql.Int,scope.branchId)
  .input('emp',sql.Int,credit.SellerEmpID).input('root',sql.Int,credit.LedgerEntryID).query(`
   SELECT TOP(1001) s.SourceSliceID,s.CreditLedgerEntryID,s.CreditMinor,s.OriginalSliceMinor,s.PayrollMonth,s.OriginBranchID,s.OriginPayrollMonth,
     s.SourceKind DestinationKind,s.BranchID DestinationBranch,s.ParentTransferLineID,p.SourceSliceID ParentSourceID,o.SourceKind ParentKind,o.CreditLedgerEntryID ParentLedgerID,o.OriginalSliceMinor ParentOriginalMinor,o.InitialDebtAbsorbedMinor ParentInitialDebt,
     o.PayrollMonth SourceMonth,o.BranchID SourceBranch,o.CostCenter ParentCenter,o.OriginCreditEntryID ParentOriginID,o.OriginBranchID ParentOriginBranch,o.OriginPayrollMonth ParentOriginMonth,
     CASE WHEN EXISTS(SELECT 1 FROM dbo.EmployeeExpenseAllocationEvent x WITH(HOLDLOCK) WHERE x.OriginalEventID=i.EventID AND x.Kind=N'transfer-in-reversal') THEN 1 ELSE 0 END Reversed,
     COALESCE(debt.AmountMinor,0) DebtAbsorbed,COALESCE(red.AmountMinor,0) Reduced
   FROM dbo.EmployeeExpenseAllocationSource s WITH(UPDLOCK,HOLDLOCK)
   LEFT JOIN dbo.EmployeeExpenseAllocationLine p WITH(UPDLOCK,HOLDLOCK) ON p.AllocationLineID=s.ParentTransferLineID
   LEFT JOIN dbo.EmployeeExpenseAllocationSource o WITH(UPDLOCK,HOLDLOCK) ON o.SourceSliceID=p.SourceSliceID
   LEFT JOIN dbo.EmployeeExpenseAllocationEvent i WITH(UPDLOCK,HOLDLOCK) ON i.LedgerEntryID=s.CreditLedgerEntryID AND i.TenantID=s.TenantID AND i.EmpID=s.EmpID AND i.BranchID=s.BranchID AND i.PayrollMonth=s.PayrollMonth AND i.Kind=N'transfer-in'
   OUTER APPLY(SELECT SUM(CONVERT(decimal(38,0),x.AmountMinor)) AmountMinor FROM dbo.EmployeeExpenseAllocationLine x WITH(UPDLOCK,HOLDLOCK)
     WHERE x.SourceSliceID=s.SourceSliceID AND x.EventID=i.EventID AND x.LineKind=N'reduce') debt
   OUTER APPLY(SELECT SUM(CONVERT(decimal(38,0),x.AmountMinor)) AmountMinor FROM dbo.EmployeeExpenseAllocationLine x WITH(UPDLOCK,HOLDLOCK)
     WHERE x.SourceSliceID=s.SourceSliceID AND x.LineKind=N'reduce') red
   WHERE s.TenantID=@tenant AND s.OriginBranchID=@branch AND s.EmpID=@emp AND s.SourceKind IN(N'carryover',N'settlement') AND s.CostCenter=N'retail-product' AND s.OriginCreditEntryID=@root
   ORDER BY s.PayrollMonth,s.SourceSliceID;`);
 if(r.recordset.length>1000)return fail('Unified product claim proof exceeds bound');
 const known=new Map<number,{branch:number;month:string;amount:number;debt:number;reversed:boolean}>(),out=new Map<number,number>();
 const moves:UnifiedProductClaimMove[]=[];let rootSourceId:number|undefined;
 for(const row of r.recordset){
   const sourceId=id(row.ParentSourceID),destinationId=id(row.SourceSliceID),amount=id(row.OriginalSliceMinor),debt=int(row.DebtAbsorbed),reversed=Boolean(row.Reversed);
   const cross=row.DestinationKind==='settlement',sourceBranch=id(row.SourceBranch),destinationBranch=id(row.DestinationBranch);
   if(!month(row.SourceMonth)||!month(row.PayrollMonth)||(cross?row.SourceMonth!==row.PayrollMonth||sourceBranch===destinationBranch||sourceBranch!==scope.branchId||debt!==amount:row.SourceMonth>=row.PayrollMonth||sourceBranch!==destinationBranch||sourceBranch!==scope.branchId)||row.SourceMonth<credit.PayrollMonth||row.OriginPayrollMonth!==credit.PayrollMonth||
      id(row.OriginBranchID)!==scope.branchId||row.ParentCenter!=='retail-product'||id(row.ParentOriginID)!==credit.LedgerEntryID||id(row.ParentOriginBranch)!==scope.branchId||row.ParentOriginMonth!==credit.PayrollMonth||debt>amount)
     return fail('Invalid unified product movement lineage');
   let parent=known.get(sourceId);
   if(!parent){
     if(row.ParentKind!=='product_target'||id(row.ParentLedgerID)!==credit.LedgerEntryID||row.SourceMonth!==credit.PayrollMonth||id(row.ParentOriginalMinor)!==credit.EarnedMinor)
       return fail('Parent retail source has no exact original posting or previous movement');
     if(rootSourceId!==undefined&&rootSourceId!==sourceId)return fail('Duplicate direct product root source');rootSourceId=sourceId;
     const initial=int(row.ParentInitialDebt);if(initial>credit.EarnedMinor)return fail('Invalid root initial debt offset');
     parent={branch:scope.branchId,month:credit.PayrollMonth,amount:credit.EarnedMinor,debt:initial,reversed:false};known.set(sourceId,parent);
   }
   if(parent.branch!==sourceBranch||parent.month!==row.SourceMonth||(parent.reversed&&!reversed)||known.has(destinationId)||(reversed&&!cross&&debt!==0))return fail('Product movement ancestry invalid');
   if(!reversed){
     const spent=(out.get(sourceId)??0)+amount;
     if(!Number.isSafeInteger(spent)||spent>parent.amount-parent.debt)return fail('Product claim moved more than its source capacity');
     out.set(sourceId,spent);
   }
   const destinationScope={tenantId:scope.tenantId,branchId:destinationBranch,employeeId:credit.SellerEmpID,payrollMonth:row.PayrollMonth};
   const incoming={sourceSliceId:destinationId,sourceLedgerId:id(row.CreditLedgerEntryID),parentLineId:id(row.ParentTransferLineID),creditMinor:id(row.CreditMinor),sliceMinor:amount,center:'retail-product',
      originId:credit.LedgerEntryID,originBranch:scope.branchId,originMonth:credit.PayrollMonth,reducedMinor:int(row.Reduced),allowRetailDraft:true};
   if(cross)await proveCrossBranchSettlementIncomingSource(tx,destinationScope,incoming);else await proveCarryoverIncomingSource(tx,destinationScope,incoming);
   known.set(destinationId,{branch:destinationBranch,month:row.PayrollMonth,amount,debt,reversed});
   moves.push({kind:cross?'cross-branch-debt':'carryover',sourceBranchId:sourceBranch,destinationBranchId:destinationBranch,sourceMonth:row.SourceMonth,destinationMonth:row.PayrollMonth,amountMinor:amount,debtAbsorbedMinor:debt,parentSourceId:sourceId,destinationSourceId:destinationId,reversed});
 }
 return moves;
}
