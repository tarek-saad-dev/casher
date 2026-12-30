import 'server-only';
import type { Transaction } from 'mssql';
import { sql } from '@/lib/db';
import { readPartnerProductAllocationEvidenceInTransaction } from '@/lib/services/partnerProductAllocationEvidence';
import {readProductClaimBalances} from '@/lib/services/productTargetClaimRolloverService';
import {proveCrossBranchSettlementIncomingSource} from './unifiedEmployeeCrossBranchSettlementEvidenceDraft';
import { readProductPostingById, type ProductTargetScope } from '@/lib/services/productTargetLedgerService';
import { provePartnerAccrualOnce, provePartnerExpenseOnce, type PartnerExpenseCenter, type ProvenExpenseReceipt } from './unifiedEmployeePartnerCostCenterDraft';
const reject=(m:string):never=>{throw new Error(m);};
function minor(n:unknown):number{if(typeof n!=='number'&&typeof n!=='bigint'&&!(typeof n==='string'&&/^\d+$/.test(n)))return reject('Invalid exact report ledger amount');const v=Number(n);if(!Number.isSafeInteger(v)||v<0)return reject('Invalid exact report ledger amount');return v;}
function id(n:unknown):number{const v=minor(n);if(v===0)return reject('Invalid report identity');return v;}
function sum(a:number,b:number){const c=a+b;if(!Number.isSafeInteger(c))return reject('Report amount exceeds exact range');return c;}
const salary=new Set(['hourly_wage','monthly_salary']),target=new Set(['target','commission','bonus']);

/** Read-only draft. The caller is responsible for signed branch reporting
 * authorization and SERIALIZABLE transaction. No real balances, P&L, flags,
 * or partner overrides are mutated. Prior months are explicitly unchanged. */
export async function readUnifiedEmployeePartnerCostCenterDraft(tx:Transaction,scope:ProductTargetScope,month:string,employeeId:number){
 if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||!Number.isSafeInteger(employeeId)||employeeId<=0)return reject('Invalid report month/employee');
 if(month<'2026-12')return{state:'historical-preserved' as const};
 // Existing proof reader takes the shared branch product lock and enforces
 // exact posting, payout and claim scope. Count the same product allocation
 // only once, never add the unified receipt retail slice to that proved amount.
 const proof=await readPartnerProductAllocationEvidenceInTransaction(tx,scope,month,true);
 const knownProduct=new Map(proof.cashSlices.filter(r=>r.employeeId===employeeId).map(r=>[r.cashMoveId,r]));
 const req=()=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,scope.tenantId).input('branch',sql.Int,scope.branchId)
  .input('emp',sql.Int,employeeId).input('month',sql.Char(7),month);
 const r=await req().query(`
  IF NOT EXISTS(SELECT 1 FROM dbo.TblEmp WHERE EmpID=@emp AND TenantId=@tenant) THROW 51492,'Employee outside report scope',1;
  SELECT TOP(2001) l.ID,l.EntryDirection,l.EntryReason,l.Amount*100 AS Minor,l.CashMoveID,l.RefType,l.RefID,
    cm.GrandTolal*100 AS CashMinor,cm.BranchID AS CashBranchId,cm.invType AS CashType,cm.inOut AS CashDirection,
    ISNULL(cm.IsReversed,0) AS CashReversed,cm.ReversalOfCashMoveId,cat.ExpINID AS ValidCategory,pm.PaymentID AS ValidMethod,
    (SELECT COUNT_BIG(*) FROM dbo.TblCashMove z WITH(HOLDLOCK) WHERE z.ReversalOfCashMoveId=cm.ID) AS CashReturnCount,CONVERT(nvarchar(10),cm.invDate,23) AS CashDate,CONVERT(nvarchar(10),l.EntryDate,23) AS LedgerDate
  FROM dbo.TblEmpLedgerEntry l WITH(HOLDLOCK) JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=l.EmpID AND e.TenantId=@tenant
  LEFT JOIN dbo.TblCashMove cm WITH(HOLDLOCK) ON cm.ID=l.CashMoveID
  LEFT JOIN dbo.TblExpINCat cat WITH(HOLDLOCK) ON cat.ExpINID=cm.ExpINID AND cat.TenantId=@tenant AND cat.ExpINType=N'مصروفات'
  LEFT JOIN dbo.TblPaymentMethods pm WITH(HOLDLOCK) ON pm.PaymentID=cm.PaymentMethodID AND pm.TenantId=@tenant
  WHERE l.BranchID=@branch AND l.EmpID=@emp AND l.IsVoided=0 AND
    (l.PayrollMonth=@month OR(l.PayrollMonth IS NULL AND l.EntryDate>=CONVERT(date,@month+N'-01') AND l.EntryDate<DATEADD(month,1,CONVERT(date,@month+N'-01'))))
  ORDER BY l.ID;`);
 if(r.recordset.length>2000)return reject('Employee report exceeds bounded proof');
 let salaryMinor=0,ordinaryTargetMinor=0,productNet=0,combinedTarget=0,unprovedSettlementMinor=0;
 const expenses:ReturnType<typeof provePartnerExpenseOnce>[]=[];const seenCash=new Set<number>();
 for(const row of r.recordset){
  const amount=minor(row.Minor);
  if(row.EntryDirection==='credit'&&salary.has(row.EntryReason))salaryMinor=sum(salaryMinor,amount);
  if(row.EntryDirection==='credit'&&target.has(row.EntryReason)){ordinaryTargetMinor=sum(ordinaryTargetMinor,amount);combinedTarget=sum(combinedTarget,amount);}
  if(row.EntryReason==='product_target'||row.EntryReason==='product_target_reversal'){
   const kind=row.EntryReason==='product_target'?'credit':'reversal';
   if(row.EntryDirection!==(kind==='credit'?'credit':'debit')||row.RefType!=='ProductTargetLedgerPosting'||row.CashMoveID!==null)return reject('Retail accrual source identity invalid');
   const posting=await readProductPostingById(tx,scope,id(row.RefID));
   if(posting.Kind!==kind||posting.LedgerEntryID!==id(row.ID)||posting.SellerEmpID!==employeeId||posting.PayrollMonth!==month||posting.EarnedMinor!==amount)
    return reject('Retail accrual does not match existing product posting');
   productNet=sum(productNet,kind==='credit'?amount:-amount);combinedTarget=sum(combinedTarget,kind==='credit'?amount:-amount);
  }
  if(row.EntryReason==='settlement'&&!String(row.RefType??'').startsWith('ProductTargetClaimRollover:')){
   const evidence=await req().input('ledger',sql.Int,id(row.ID)).query(`
    SELECT TOP(2)e.EventID,e.AmountMinor,
     CASE WHEN EXISTS(SELECT 1 FROM dbo.EmployeeExpenseAllocationLine l WITH(HOLDLOCK)
       LEFT JOIN dbo.EmployeeExpenseAllocationSource s WITH(HOLDLOCK) ON s.SourceSliceID=l.SourceSliceID
       WHERE l.EventID=e.EventID AND(l.SourceSliceID IS NULL OR s.CostCenter IS NULL OR s.CostCenter=N'unknown')) THEN 1 ELSE 0 END Unproved
    FROM dbo.EmployeeExpenseAllocationEvent e WITH(HOLDLOCK)
    WHERE e.TenantID=@tenant AND e.BranchID=@branch AND e.EmpID=@emp AND e.PayrollMonth=@month AND e.LedgerEntryID=@ledger
     AND e.Kind IN(N'transfer-in',N'transfer-out',N'transfer-in-reversal',N'transfer-out-reversal');`);
   if(evidence.recordset.length!==1||minor(evidence.recordset[0].AmountMinor)!==amount||evidence.recordset[0].Unproved)unprovedSettlementMinor=sum(unprovedSettlementMinor,amount);
  }
  if(row.EntryDirection!=='debit'||!['advance','payout'].includes(row.EntryReason))continue;
  const cashId=id(row.CashMoveID),cashMinor=minor(row.CashMinor);
  if(seenCash.has(cashId)||cashMinor!==amount||row.RefType!=='TblCashMove'||id(row.RefID)!==cashId||row.CashBranchId!==scope.branchId||
     row.CashDirection!=='out'||row.CashType!=='مصروفات'||row.CashReversed||row.ReversalOfCashMoveId!==null||minor(row.CashReturnCount)!==0||!row.ValidCategory||!row.ValidMethod||row.CashDate!==row.LedgerDate)
    return reject('Canonical partner employee withdrawal proof invalid');
  seenCash.add(cashId);
  const old=knownProduct.get(cashId);
  if(old&&old.cashAmountMinor!==cashMinor)return reject('Retail proof cash amount disagrees');
  const result=await req().input('ledger',sql.Int,id(row.ID)).input('cashId',sql.Int,cashId).query(`
    SELECT TOP(2) ev.EventID,ev.AmountMinor,ev.RequestID,ev.Kind,ev.CashMoveID,ev.LedgerEntryID,
       CASE WHEN EXISTS(SELECT 1 FROM dbo.EmployeeExpenseAllocationEvent z WITH(HOLDLOCK) WHERE z.OriginalEventID=ev.EventID) THEN 1 ELSE 0 END AS Reversed
    FROM dbo.EmployeeExpenseAllocationEvent ev WITH(HOLDLOCK)
    WHERE ev.TenantID=@tenant AND ev.BranchID=@branch AND ev.EmpID=@emp AND ev.PayrollMonth=@month
      AND (ev.LedgerEntryID=@ledger OR ev.CashMoveID=@cashId) AND ev.Kind=N'expense';`);
  let receipt:ProvenExpenseReceipt|null=null;
  if(result.recordset.length){
    const ev=result.recordset[0];
    if(result.recordset.length!==1||id(ev.CashMoveID)!==cashId||id(ev.LedgerEntryID)!==id(row.ID)||minor(ev.AmountMinor)!==cashMinor||ev.Reversed)return reject('Immutable expense receipt changed');
    const lines=await req().input('event',sql.BigInt,id(ev.EventID)).query(`
      SELECT l.LineKind,l.AmountMinor,s.CostCenter FROM dbo.EmployeeExpenseAllocationLine l WITH(HOLDLOCK)
      LEFT JOIN dbo.EmployeeExpenseAllocationSource s WITH(HOLDLOCK) ON s.SourceSliceID=l.SourceSliceID AND s.TenantID=l.TenantID AND s.BranchID=l.BranchID AND s.EmpID=l.EmpID AND s.PayrollMonth=l.PayrollMonth
      WHERE l.EventID=@event AND l.TenantID=@tenant AND l.BranchID=@branch AND l.EmpID=@emp AND l.PayrollMonth=@month ORDER BY l.Ordinal;`);
    receipt={cashMoveId:cashId,amountMinor:cashMinor,lines:lines.recordset.map(l=>{
      const center=l.LineKind==='uncovered-debt'?'employee-debt':l.LineKind==='unverified-balance'?'unknown':l.LineKind==='consume'?l.CostCenter:null;
      if(!center)return reject('Unproved immutable expense report source');
      return{center:center as PartnerExpenseCenter,amountMinor:minor(l.AmountMinor)};
    })};
  }
  expenses.push(provePartnerExpenseOnce({cashMoveId:cashId,cashMinor,existingProductMinor:old?.allocatedMinor??0,receipt}));
 }
 if([...knownProduct.keys()].some(c=>!seenCash.has(c)))return reject('Retail withdrawal proof absent from actual employee ledger');
 const origins=await req().query(`
   SELECT DISTINCT TOP(1001) OriginCreditEntryID FROM dbo.EmployeeExpenseAllocationSource WITH(HOLDLOCK)
   WHERE TenantID=@tenant AND EmpID=@emp AND BranchID=@branch AND PayrollMonth=@month AND CostCenter=N'retail-product' AND OriginBranchID=@branch;`);
 if(origins.recordset.length>1000)return reject('Retail debt offset proof exceeds bound');
 let retailNoncashDebtOffsetMinor=0,retailReversalDeficitMinor=0,retailSettlementCreditsMinor=0,retailSettlementDebitsMinor=0;
 for(const root of origins.recordset){
   const ids=await req().input('root',sql.Int,id(root.OriginCreditEntryID)).query("SELECT TOP(2) PostingID FROM dbo.ProductTargetLedgerPosting WITH(HOLDLOCK) WHERE TenantID=@tenant AND BranchID=@branch AND SellerEmpID=@emp AND LedgerEntryID=@root AND Kind=N'credit';");
   if(ids.recordset.length!==1)return reject('Retail debt offset root is ambiguous');
   const posting=await readProductPostingById(tx,scope,id(ids.recordset[0].PostingID));
   const claim=await readProductClaimBalances(tx,scope,posting,true);
   retailNoncashDebtOffsetMinor=sum(retailNoncashDebtOffsetMinor,claim.noncashDebtOffsets.get(month)??0);if(posting.PayrollMonth===month)retailReversalDeficitMinor=sum(retailReversalDeficitMinor,claim.reversalDeficitMinor);
   for(const move of claim.unifiedMoves){
     if(move.reversed)continue;
     if(move.sourceBranchId===scope.branchId&&move.sourceMonth===month)retailSettlementDebitsMinor=sum(retailSettlementDebitsMinor,move.amountMinor);
     if(move.destinationBranchId===scope.branchId&&move.destinationMonth===month)retailSettlementCreditsMinor=sum(retailSettlementCreditsMinor,move.amountMinor);
   }
 }
 const foreign=await req().query(`
   SELECT s.SourceSliceID,s.CreditLedgerEntryID,s.ParentTransferLineID,s.CreditMinor,s.OriginalSliceMinor,s.CostCenter,s.OriginCreditEntryID,s.OriginBranchID,s.OriginPayrollMonth,
     CASE WHEN EXISTS(SELECT 1 FROM dbo.EmployeeExpenseAllocationEvent z WITH(HOLDLOCK) WHERE z.OriginalEventID=i.EventID AND z.Kind=N'transfer-in-reversal') THEN 1 ELSE 0 END Reversed,
     COALESCE(a.Reduced,0) Reduced
   FROM dbo.EmployeeExpenseAllocationSource s WITH(HOLDLOCK)
   JOIN dbo.EmployeeExpenseAllocationEvent i WITH(HOLDLOCK) ON i.TenantID=s.TenantID AND i.BranchID=s.BranchID AND i.EmpID=s.EmpID AND i.PayrollMonth=s.PayrollMonth AND i.LedgerEntryID=s.CreditLedgerEntryID AND i.Kind=N'transfer-in'
   OUTER APPLY(SELECT SUM(CONVERT(decimal(38,0),x.AmountMinor)) Reduced FROM dbo.EmployeeExpenseAllocationLine x WITH(HOLDLOCK) WHERE x.SourceSliceID=s.SourceSliceID AND x.LineKind=N'reduce') a
   WHERE s.TenantID=@tenant AND s.BranchID=@branch AND s.EmpID=@emp AND s.PayrollMonth=@month AND s.SourceKind=N'settlement' AND s.CostCenter=N'retail-product' AND s.OriginBranchID<>@branch;`);
 let incomingRetailCrossBranchDebtMinor=0;
 for(const x of foreign.recordset){
   await proveCrossBranchSettlementIncomingSource(tx,{tenantId:scope.tenantId,branchId:scope.branchId,employeeId,payrollMonth:month},{
    sourceSliceId:id(x.SourceSliceID),sourceLedgerId:id(x.CreditLedgerEntryID),parentLineId:id(x.ParentTransferLineID),creditMinor:id(x.CreditMinor),sliceMinor:id(x.OriginalSliceMinor),
    center:x.CostCenter,originId:x.OriginCreditEntryID,originBranch:x.OriginBranchID,originMonth:x.OriginPayrollMonth,reducedMinor:minor(x.Reduced),allowRetailDraft:true});
   if(!x.Reversed){incomingRetailCrossBranchDebtMinor=sum(incomingRetailCrossBranchDebtMinor,minor(x.OriginalSliceMinor));retailSettlementCreditsMinor=sum(retailSettlementCreditsMinor,minor(x.OriginalSliceMinor));}
 }
 const activity=await req().query(`
  SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.ProductTargetLedgerPosting WITH(HOLDLOCK)
   WHERE TenantID=@tenant AND BranchID=@branch AND SellerEmpID=@emp AND PayrollMonth<=@month) THEN 1 ELSE 0 END HasProductActivity;`);
 const accrual=provePartnerAccrualOnce({month,salaryMinor,ordinaryTargetMinor,combinedTargetMinor:combinedTarget,provenProductNetMinor:productNet});
 const retailCashPaidMinor=expenses.reduce((n,e)=>sum(n,e.retailProductMinor),0),unattributedExpenseMinor=expenses.reduce((n,e)=>sum(n,e.unattributedMinor),0),cashMinor=expenses.reduce((n,e)=>sum(n,e.cashMinor),0);
 const productExposure=Boolean(activity.recordset[0]?.HasProductActivity)||retailCashPaidMinor>0||retailSettlementCreditsMinor>0||retailSettlementDebitsMinor>0;
 return{state:'proof-only' as const,accrual,expenses,cashMinor,retailCashPaidMinor,retailNoncashDebtOffsetMinor,retailReversalDeficitMinor,retailSettlementCreditsMinor,retailSettlementDebitsMinor,incomingRetailCrossBranchDebtMinor,unattributedExpenseMinor,unprovedSettlementMinor,productExposure,attributionReview:productExposure&&(unattributedExpenseMinor>0||unprovedSettlementMinor>0),
   // Settlement proof needs full typed transfer/carryover lifecycle before
   // this projection can feed partner P&L; remain explicit.
   settlementAttribution:'pending-lifecycle-proof' as const};
}
