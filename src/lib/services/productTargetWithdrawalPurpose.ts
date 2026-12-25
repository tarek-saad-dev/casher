import 'server-only';
import {productTargetReaderScope} from '@/lib/sales/productTargetReleasePolicy';
import {productTargetHistoryPresent} from '@/lib/sales/productTargetReleaseServer';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {positiveId,uuid,minorUnits,readProductPostingById,type ProductTargetScope} from './productTargetLedgerService';
import {readVerifiedProductAllocatedWithdrawals} from './productTargetPayoutAllocationService';
const invalid=(message:string):never=>{throw Object.assign(new Error(message),{statusCode:409});};
export function productWithdrawalCapacity(totalMinor:number,earnedMinor:number,allocatedMinor:number){
  if(!Number.isSafeInteger(totalMinor)||!Number.isSafeInteger(earnedMinor)||!Number.isSafeInteger(allocatedMinor)||allocatedMinor<0) return invalid('Invalid product withdrawal balance');
  const outstandingMinor=earnedMinor-allocatedMinor;
  const ordinaryMinor=totalMinor-outstandingMinor;
  if(!Number.isSafeInteger(ordinaryMinor))return invalid('Invalid ordinary withdrawal capacity');
  return {totalMinor,ordinaryMinor,outstandingMinor,ordinaryCapacityMinor:Math.max(0,Math.min(totalMinor,ordinaryMinor))};
}
function signedMinor(v:unknown){const n=Number(v);if(!Number.isSafeInteger(n))return invalid('Invalid signed balance');return n;}
export async function readProductWithdrawalPurpose(tx:Transaction,scope:ProductTargetScope,employeeId:number,month:string,allowInactiveEmployee=false){
  if(!uuid(scope.tenantId)||!positiveId(scope.branchId)||!positiveId(scope.actorUserId)||!positiveId(employeeId)||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))return invalid('Invalid employee product scope');
  const bind=()=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,scope.tenantId).input('branch',sql.Int,scope.branchId).input('emp',sql.Int,employeeId).input('month',sql.NVarChar(7),month).input('allowInactive',sql.Bit,allowInactiveEmployee);
  const capability=await new sql.Request(tx).query(`SELECT CASE WHEN OBJECT_ID(N'dbo.ProductTargetLedgerPosting',N'U') IS NULL THEN 0 WHEN OBJECT_ID(N'dbo.ProductTargetPayoutAllocation',N'U') IS NULL OR OBJECT_ID(N'dbo.ProductTargetEarning',N'U') IS NULL OR OBJECT_ID(N'dbo.ProductTargetEarningReversalProof',N'U') IS NULL THEN -1 ELSE 1 END AS state`);
  const state=Number(capability.recordset[0]?.state);
  if(state===0){
    if((productTargetReaderScope(scope)&&(process.env.PRODUCT_TARGET_LEDGER_ENABLED==='true'||process.env.PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED==='true'))||await productTargetHistoryPresent(new sql.Request(tx),scope))return invalid('Product withdrawal schema unavailable');
    return {available:false as const,options:[],capacity:null};
  }
  if(state!==1)return invalid('Incomplete product withdrawal schema');
  await bind().input('resource',sql.NVarChar(255),'ProductTargetLedger:'+scope.tenantId.toLowerCase()+':'+scope.branchId).query(`
    IF @@TRANCOUNT=0 OR XACT_STATE()<>1 THROW 51464,'Withdrawal purpose requires transaction',1;
    DECLARE @result int; EXEC @result=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
    IF @result<0 THROW 51465,'Withdrawal purpose lock unavailable',1;
    IF (SELECT COUNT(*) FROM dbo.Location WITH(HOLDLOCK) WHERE LegacyBranchId=@branch)<>1 OR NOT EXISTS(SELECT 1 FROM dbo.Location WITH(HOLDLOCK) WHERE LegacyBranchId=@branch AND TenantId=@tenant) OR NOT EXISTS(SELECT 1 FROM dbo.TblEmp WITH(HOLDLOCK) WHERE EmpID=@emp AND TenantId=@tenant AND (@allowInactive=1 OR ISNULL(isActive,1)=1)) THROW 51466,'Invalid employee branch scope',1;
  `);
  const ids=await bind().query(`SELECT TOP(501) PostingID FROM dbo.ProductTargetLedgerPosting WITH(UPDLOCK,HOLDLOCK) WHERE TenantID=@tenant AND BranchID=@branch AND SellerEmpID=@emp AND PayrollMonth=@month ORDER BY PostingID`);
  if(ids.recordset.length>500)return invalid('Employee product proof exceeds bounded limit');
  // Exact posting proof + ledger count detects orphan/invalid entries. No
  // product amount is inferred from an untyped payroll or cash label.
  const verified=await readVerifiedProductAllocatedWithdrawals(tx,scope,month,employeeId);
  if(!verified.available)return invalid('Product allocation proof unavailable');
  const totals=await bind().query(`SELECT COALESCE(SUM(CASE WHEN EntryDirection=N'credit' THEN Amount*100 ELSE -Amount*100 END),0) AS TotalMinor,
    SUM(CASE WHEN EntryReason IN(N'product_target',N'product_target_reversal') THEN 1 ELSE 0 END) AS ProductCount,
    SUM(CASE WHEN RefType IN(N'ProductTargetClaimRollover:source',N'ProductTargetClaimRollover:destination') THEN 1 ELSE 0 END) AS ProductClaimCount
    FROM dbo.TblEmpLedgerEntry WITH(UPDLOCK,HOLDLOCK) WHERE BranchID=@branch AND EmpID=@emp AND IsVoided=0
      AND (PayrollMonth=@month OR (PayrollMonth IS NULL AND EntryDate>=CONVERT(date,@month+N'-01') AND EntryDate<DATEADD(month,1,CONVERT(date,@month+N'-01'))))`);
  if(Number(totals.recordset[0]?.ProductCount??0)!==ids.recordset.length)return invalid('Product postings do not match employee ledger');
  const postings:Awaited<ReturnType<typeof readProductPostingById>>[]=[];
  for(const row of ids.recordset)postings.push(await readProductPostingById(tx,scope,row.PostingID));
  const byId=new Map(postings.map(p=>[p.PostingID,p]));
  const cancelled=new Set<number>();
  let earnedMinor=0;
  for(const p of postings){
    if(p.SellerEmpID!==employeeId||p.PayrollMonth!==month)return invalid('Product posting scope mismatch');
    earnedMinor+=p.Kind==='credit'?p.EarnedMinor:-p.EarnedMinor;
    if(p.Kind==='reversal'){
      const credit=p.OriginalPostingID==null?undefined:byId.get(p.OriginalPostingID);
      if(!credit||credit.Kind!=='credit'||cancelled.has(credit.PostingID)||credit.EarnedMinor!==p.EarnedMinor||credit.SourceRequestID!==p.SourceRequestID||credit.InvID!==p.InvID)return invalid('Broken reversal proof');
      cancelled.add(credit.PostingID);
    }
  }
  const {readProductClaimBalances,readProductClaimCreditIds}=await import('./productTargetClaimRolloverService');
  const candidateCreditIds=new Set(postings.filter(p=>p.Kind==='credit').map(p=>p.PostingID));
  for(const id of await readProductClaimCreditIds(tx,scope,employeeId,month))candidateCreditIds.add(id);
  if(candidateCreditIds.size>500)return invalid('Product claim source proof exceeds bounded limit');
  let claimProofCount=0;
  const options:{postingId:number;invoiceId:number;date:string;remainingMinor:number}[]=[];
  for(const id of candidateCreditIds){
    const p=byId.get(id)??await readProductPostingById(tx,scope,id);
    if(p.Kind!=='credit'||p.SellerEmpID!==employeeId)return invalid('Claim source employee mismatch');
    const claim=await readProductClaimBalances(tx,scope,p);
    claimProofCount+=claim.moves.filter(m=>m.SourceMonth===month||m.DestinationMonth===month).length;
    const funded=claim.funded.get(month)??0;
    // Original source earnings were included above only in the original period.
    earnedMinor+=funded-(p.PayrollMonth===month?p.EarnedMinor:0);
    if(!cancelled.has(id)&&(claim.remaining.get(month)??0)>0)options.push({postingId:id,invoiceId:p.InvID,date:p.BusinessDate,remainingMinor:claim.remaining.get(month)!});
  }
  if(claimProofCount!==Number(totals.recordset[0]?.ProductClaimCount??0))return invalid('Product claim ledger lacks exact rollover evidence');
  const employee=verified.rows.find(r=>r.employeeId===employeeId);
  const paid=(employee?.allocatedAdvanceMinor??0)+(employee?.allocatedPayoutMinor??0);
  const capacity=productWithdrawalCapacity(signedMinor(totals.recordset[0]?.TotalMinor),earnedMinor,paid);
  return {available:true as const,options,capacity};
}

export type EmployeeWithdrawalPurpose={kind:'ordinary'}|{kind:'product';creditPostingId:number;requestId:string};
export async function authorizeEmployeeWithdrawalPurpose(tx:Transaction,scope:ProductTargetScope,empId:number,month:string,amountMinor:number,purpose:EmployeeWithdrawalPurpose){
  if(!Number.isSafeInteger(amountMinor)||amountMinor<=0)return invalid('Invalid withdrawal amount');
  const current=await readProductWithdrawalPurpose(tx,scope,empId,month);
  if(purpose.kind==='ordinary'){
    if(current.available&&current.capacity.outstandingMinor>0&&amountMinor>current.capacity.ordinaryCapacityMinor)return invalid('المبلغ يتجاوز الرصيد العادي المتاح؛ اختار صرف تارجت المنتجات بشكل مستقل.');
    return;
  }
  if(process.env.PRODUCT_TARGET_LEDGER_ENABLED!=='true'||process.env.PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED!=='true')return invalid('صرف تارجت المنتجات غير مفعل');
  if(!current.available||!uuid(purpose.requestId)||!positiveId(purpose.creditPostingId))return invalid('اختيار تارجت المنتجات غير مؤكد');
  const option=current.options.find(p=>p.postingId===purpose.creditPostingId);
  if(!option||amountMinor>option.remainingMinor||amountMinor>Math.max(0,current.capacity.outstandingMinor))return invalid('مبلغ التارجت المطلوب يتجاوز المستحق المثبت');
}

/** Link only the already-written canonical cash+ledger debit. The allocation
 * is recorded by the existing immutable service in the same caller TX. */
export async function allocateExistingProductWithdrawal(tx:Transaction,scope:ProductTargetScope,input:{employeeId:number;payrollMonth:string;cashMoveId:number;amountMinor:number;creditPostingId:number;requestId:string;idempotentReplay:boolean}){
  const {allocateProductTargetPayout}=await import('./productTargetPayoutAllocationService');
  const r=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,scope.tenantId).input('branch',sql.Int,scope.branchId).input('emp',sql.Int,input.employeeId)
    .input('cashId',sql.Int,input.cashMoveId).input('month',sql.NVarChar(7),input.payrollMonth).input('amount',sql.BigInt,input.amountMinor).query(`
      SELECT TOP(2) l.ID FROM dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK)
      JOIN dbo.TblEmp e ON e.EmpID=l.EmpID AND e.TenantId=@tenant
      WHERE l.BranchID=@branch AND l.EmpID=@emp AND l.PayrollMonth=@month AND l.CashMoveID=@cashId AND l.RefType=N'TblCashMove' AND l.RefID=@cashId
        AND l.EntryReason=N'advance' AND l.EntryDirection=N'debit' AND l.IsVoided=0 AND l.Amount*100=@amount;`);
  if(r.recordset.length!==1||!positiveId(r.recordset[0].ID))return invalid('لم يتم إثبات قيد سحب الموظف؛ تم إلغاء المصروف.');
  return allocateProductTargetPayout(tx,scope,{creditPostingId:input.creditPostingId,payoutLedgerEntryId:r.recordset[0].ID,
    amountMinor:input.amountMinor,requestId:input.requestId,reason:'explicit product target withdrawal',requireExistingAllocation:input.idempotentReplay});
}
