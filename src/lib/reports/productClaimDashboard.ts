import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {minorUnits,positiveId,readProductPostingById,type ProductTargetScope} from '@/lib/services/productTargetLedgerService';
import {readProductClaimBalances,productClaimSchemaAvailable} from '@/lib/services/productTargetClaimRolloverService';
import {readVerifiedProductAllocatedWithdrawals} from '@/lib/services/productTargetPayoutAllocationService';
import {productTargetDashboardReadSql} from './productTargetDashboardReadSql';
import {buildVerifiedProductTargets,type VerifiedProductTargets,type SellerRow} from './productDashboardAvailability';
const limit=500;
const checkedSum=(amounts:Iterable<number>)=>{
 let n=0;for(const amount of amounts)n=minorUnits(n+minorUnits(amount));return n;
};
const readRequest=(tx:Transaction,scope:ProductTargetScope)=>new sql.Request(tx).input('tenantId',sql.UniqueIdentifier,scope.tenantId).input('branchId',sql.Int,scope.branchId);

/** Separate original earning cohort from actual payout month and effective
 * claim availability. All reads share the same verified branch/product lock.
 * Never infer an allocation from a cash withdrawal or equal calendar month.
 */
export async function readProductClaimDashboard(tx:Transaction,scope:ProductTargetScope,startDate:string,endDate:string,summary:{invoiceCount:number;total:number}):Promise<VerifiedProductTargets|undefined>{
 if(!await productClaimSchemaAvailable(tx))throw Error('Product claim dashboard schema unavailable');
 const month=startDate.slice(0,7);
 if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||endDate.slice(0,7)!==month)throw Error('Product dashboard requires one earning month');
 const paidMonth=await readVerifiedProductAllocatedWithdrawals(tx,scope,month);
 if(!paidMonth.available)throw Error('Product payout proof unavailable');
 const r=await readRequest(tx,scope).input('startDate',sql.Date,startDate).input('endDate',sql.Date,endDate)
  .query(productTargetDashboardReadSql(false,true));
 const [cohort,sellers,postingIds]=r.recordsets as unknown as [
  {cohortCount:number;cohortNetMinor:unknown}[],SellerRow[],{PostingID:unknown;EarnedMinor:unknown}[],
 ];
 const base=buildVerifiedProductTargets(summary,cohort?.[0],sellers);
 if(!base)return;
 if(!postingIds||postingIds.length>limit||new Set(postingIds.map(p=>p.PostingID)).size!==postingIds.length)throw Error('Product earning cohort exceeds proof bound');
 let paidForEarnings=0,remainingForEarnings=0,earnedProof=0;
 const balances=new Map<number,Awaited<ReturnType<typeof readProductClaimBalances>>>();
 for(const item of postingIds){
  if(!positiveId(item.PostingID))throw Error('Invalid product posting identity');
  const credit=await readProductPostingById(tx,scope,item.PostingID);
  if(credit.Kind!=='credit'||credit.PayrollMonth!==month||minorUnits(item.EarnedMinor)!==credit.EarnedMinor)throw Error('Product cohort posting mismatch');
  const claims=await readProductClaimBalances(tx,scope,credit);
  balances.set(credit.PostingID,claims);
  earnedProof=checkedSum([earnedProof,credit.EarnedMinor]);
  paidForEarnings=checkedSum([paidForEarnings,...claims.paid.values()]);
  remainingForEarnings=checkedSum([remainingForEarnings,...claims.remaining.values()]);
 }
 if(earnedProof!==base.earnedMinor||paidForEarnings+remainingForEarnings!==earnedProof)throw Error('Product cohort claim total mismatch');
 const current=await readRequest(tx,scope).input('month',sql.NVarChar(7),month).query(`
  SELECT TOP(501) p.PostingID
  FROM dbo.ProductTargetLedgerPosting p WITH(HOLDLOCK)
  WHERE p.TenantID=@tenantId AND p.BranchID=@branchId AND p.Kind=N'credit'
   AND (p.PayrollMonth=@month OR EXISTS(SELECT 1 FROM dbo.ProductTargetClaimRollover m WITH(HOLDLOCK)
      WHERE m.CreditPostingID=p.PostingID AND m.TenantID=p.TenantID AND m.BranchID=p.BranchID AND m.Kind=N'move' AND m.DestinationMonth=@month))
  ORDER BY p.PostingID;
 `);
 if(current.recordset.length>limit||new Set(current.recordset.map(p=>p.PostingID)).size!==current.recordset.length)throw Error('Product effective month exceeds proof bound');
 let availableClaim=0;
 for(const row of current.recordset){
  if(!positiveId(row.PostingID))throw Error('Invalid product claim identity');
  const credit=await readProductPostingById(tx,scope,row.PostingID);
  if(credit.Kind!=='credit')throw Error('Product claim source is not a credit');
  const reverse=await readRequest(tx,scope).input('posting',sql.Int,credit.PostingID).query(`
    SELECT TOP(2) PostingID FROM dbo.ProductTargetLedgerPosting WITH(HOLDLOCK)
    WHERE OriginalPostingID=@posting AND Kind=N'reversal';
  `);
  if(reverse.recordset.length>1)throw Error('Ambiguous product reversal');
  if(reverse.recordset.length===1){
    const undo=await readProductPostingById(tx,scope,reverse.recordset[0].PostingID);
    if(undo.Kind!=='reversal'||undo.OriginalPostingID!==credit.PostingID||undo.EarnedMinor!==credit.EarnedMinor||undo.SellerEmpID!==credit.SellerEmpID||undo.SourceRequestID!==credit.SourceRequestID)throw Error('Unproved product reversal');
    continue;
  }
  const claims=balances.get(credit.PostingID)??await readProductClaimBalances(tx,scope,credit);
  availableClaim=checkedSum([availableClaim,claims.remaining.get(month)??0]);
 }
 const paidInMonthMinor=checkedSum(paidMonth.rows.flatMap(row=>[row.allocatedAdvanceMinor,row.allocatedPayoutMinor]));
 const reversedPaidInMonthMinor=checkedSum(paidMonth.rows.map(row=>row.reversedEarningAllocatedMinor));
 if(reversedPaidInMonthMinor>paidInMonthMinor)throw Error('Product payout reversal exceeds proved payout');
 return {...base,paid:{status:'verified',paidMinor:paidForEarnings},paidScope:'earning-cohort',
   ...(base.completeEarnedCoverage?{outstandingMinor:remainingForEarnings}:{}),
   paidInMonthMinor,reversedPaidInMonthMinor,availableClaimInMonthMinor:availableClaim};
}
