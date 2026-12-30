import 'server-only';
import type {Transaction} from 'mssql';
import {getPool,sql} from '@/lib/db';
import {getSession} from '@/lib/session';
import {productTargetFeatureScope} from '@/lib/sales/productTargetReleasePolicy';
import {productTargetHistoryPresent} from '@/lib/sales/productTargetReleaseServer';
import {readVerifiedProductAllocatedWithdrawals,type VerifiedProductWithdrawalTotals} from './productTargetPayoutAllocationService';
import {readVerifiedProductClaimSettlementTotals} from './productTargetClaimRolloverService';
import {minorUnits,positiveId,uuid,type ProductTargetScope} from './productTargetLedgerService';

export type ProductCashSlice={cashMoveId:number;employeeId:number;categoryId:number;allocatedMinor:number;cashAmountMinor:number};
export type PartnerProductEvidence={employees:VerifiedProductWithdrawalTotals[];cashSlices:ProductCashSlice[];settlements?:{employeeId:number;productClaimSettlementCredits:number;productClaimSettlementDebits:number}[]};
const fail=(error:string):never=>{throw new Error(error);};

/** The reader's existing allocation proof and this exact per-cash grouping
 * run under the same transaction and shared branch product lock. Never infer
 * a product payment from the employee name, cash category or amount alone.
 */
export async function readPartnerProductAllocationEvidenceInTransaction(tx:Transaction,scope:ProductTargetScope,month:string,includeUnifiedDraft=false):Promise<PartnerProductEvidence>{
 const proof=await readVerifiedProductAllocatedWithdrawals(tx,scope,month,undefined,includeUnifiedDraft);
 if(!proof.available)return fail('تعذر إثبات تخصيصات تارجت المنتجات لتقرير الشركة');
 const grouped=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,scope.tenantId).input('branch',sql.Int,scope.branchId)
   .input('month',sql.NVarChar(7),month).query(`
     SELECT cm.ID AS cashMoveId,l.EmpID AS employeeId,cm.ExpINID AS categoryId,
       SUM(CAST(a.AmountMinor AS decimal(19,0))) AS allocatedMinor,CONVERT(bigint,cm.GrandTolal*100) AS cashAmountMinor,
       CONVERT(nvarchar(7),cm.invDate,126) AS cashMonth
     FROM dbo.ProductTargetPayoutAllocation a WITH(HOLDLOCK)
     JOIN dbo.TblEmpLedgerEntry l WITH(HOLDLOCK) ON l.ID=a.PayoutLedgerEntryID AND l.EmpID=a.SellerEmpID AND l.BranchID=a.BranchID
     JOIN dbo.TblCashMove cm WITH(HOLDLOCK) ON cm.ID=l.CashMoveID AND cm.BranchID=l.BranchID
     WHERE a.TenantID=@tenant AND a.BranchID=@branch AND a.PayrollMonth=@month AND a.Kind=N'allocate'
        AND NOT EXISTS(SELECT 1 FROM dbo.ProductTargetPayoutAllocation r WITH(HOLDLOCK) WHERE r.OriginalAllocationID=a.AllocationID AND r.Kind=N'reverse')
     GROUP BY cm.ID,l.EmpID,cm.ExpINID,cm.GrandTolal,CONVERT(nvarchar(7),cm.invDate,126);
   `);
 const seen=new Set<number>(),matched=new Map<number,number>(),cashSlices:ProductCashSlice[]=[];
 for(const row of grouped.recordset){
   const {cashMoveId,employeeId,categoryId}=row;
   const allocatedMinor=minorUnits(row.allocatedMinor),cashAmountMinor=minorUnits(row.cashAmountMinor);
   if(!positiveId(cashMoveId)||!positiveId(employeeId)||!positiveId(categoryId)||seen.has(cashMoveId)
      ||row.cashMonth!==month||allocatedMinor<=0||allocatedMinor>cashAmountMinor)return fail('تخصيص تارجت المنتجات غير مطابق لحركة الصرف الشهرية');
   seen.add(cashMoveId);matched.set(employeeId,minorUnits((matched.get(employeeId)??0)+allocatedMinor));
   cashSlices.push({cashMoveId,employeeId,categoryId,allocatedMinor,cashAmountMinor});
 }
 const expected=new Map(proof.rows.map(r=>[r.employeeId,minorUnits(r.allocatedAdvanceMinor+r.allocatedPayoutMinor)]));
 if(expected.size!==matched.size||[...expected].some(([id,v])=>matched.get(id)!==v))return fail('تجميع تخصيصات المنتجات لا يطابق دليل الدفتر');
 const settlements=await readVerifiedProductClaimSettlementTotals(tx,scope,month);
 return {employees:proof.rows,cashSlices,settlements};
}

/** Explicit report gate is kept ON if capture is paused after release so
 * already-proven product withdrawals never fall back into company costs. */
export async function getPartnerProductAllocationEvidence(tenantId:string,branchId:number,month:string):Promise<PartnerProductEvidence|undefined>{
 const configured=productTargetFeatureScope({tenantId,branchId});
 // A removed scope cannot hide existing typed history: the scope-local proof below remains mandatory.
 const session=await getSession();
 if(!session||!uuid(tenantId)||String(session.TenantId).toLowerCase()!==tenantId.toLowerCase()||!positiveId(session.UserID))
   return fail('جلسة تقرير الشركة غير مطابقة للمنشأة');
 const db=await getPool(),tx=new sql.Transaction(db);
 await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
 try{
   if(!configured&&!await productTargetHistoryPresent(new sql.Request(tx),{tenantId,branchId})){await tx.commit();return;}
   const result=await readPartnerProductAllocationEvidenceInTransaction(tx,{tenantId,branchId,actorUserId:session.UserID},month);
   await tx.commit();return result;
 }catch(error){try{await tx.rollback();}catch{/* already rolled back */}throw error;}
}
