import 'server-only';
import { UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE } from '@/lib/reports/unifiedEmployeeExpenseDraftPolicy';
import {productTargetReaderScope} from '@/lib/sales/productTargetReleasePolicy';
import {productTargetHistoryPresent} from '@/lib/sales/productTargetReleaseServer';
import type { Transaction } from 'mssql';
import { sql } from '@/lib/db';
import {
  lockProductTargetTransaction,readProductPostingById,minorUnits,positiveId,uuid,dateYmd,
  ProductTargetLedgerError,type ProductTargetScope,type ProductPosting,
} from './productTargetLedgerService';

const reject=(message:string):never=>{throw new ProductTargetLedgerError(message);};
type AllocationKind='allocate'|'reverse';
type AllocationRow={AllocationID:number;TenantID:string;BranchID:number;SellerEmpID:number;PayrollMonth:string;
  CreditPostingID:number;PayoutLedgerEntryID:number;AmountMinor:number;Kind:AllocationKind;
  OriginalAllocationID:number|null;OperationRequestID:string;ActorUserID:number;Reason:string};
type Payout={ID:number;EmpID:number;BranchID:number;EntryDate:string;PayrollMonth:string;AmountMinor:number;CashMoveID:number;EntryReason:'advance'|'payout'};
export type ProductAllocationInput={creditPostingId:number;payoutLedgerEntryId:number;amountMinor:number;requestId:string;reason:string;requireExistingAllocation?:boolean};
export type ProductAllocationReversalInput={allocationId:number;requestId:string;reason:string};

const req=(tx:Transaction,scope:ProductTargetScope)=>new sql.Request(tx)
  .input('tenantId',sql.UniqueIdentifier,scope.tenantId).input('branchId',sql.Int,scope.branchId);
const ALLOCATION_COLUMNS='AllocationID,TenantID,BranchID,SellerEmpID,PayrollMonth,CreditPostingID,PayoutLedgerEntryID,AmountMinor,Kind,OriginalAllocationID,OperationRequestID,ActorUserID,Reason';
function validRequest(requestId:string,reason:string){
  if(!uuid(requestId)||typeof reason!=='string'||!reason.trim()||reason.trim().length>300)return reject('Explicit product allocation reason and request identity required');
  return{requestId:requestId.toLowerCase(),reason:reason.trim()};
}
function normalize(row:any):AllocationRow{
  if(!positiveId(row.AllocationID)||!positiveId(row.CreditPostingID)||!positiveId(row.PayoutLedgerEntryID)||!positiveId(row.SellerEmpID)||
    !uuid(row.OperationRequestID)||!['allocate','reverse'].includes(row.Kind)||minorUnits(row.AmountMinor)<=0)return reject('Invalid immutable allocation row');
  return{...row,OperationRequestID:row.OperationRequestID.toLowerCase(),AmountMinor:minorUnits(row.AmountMinor)};
}
async function byRequest(tx:Transaction,scope:ProductTargetScope,requestId:string){
  const result=await req(tx,scope).input('requestId',sql.UniqueIdentifier,requestId).query(`
    SELECT TOP(2) ${ALLOCATION_COLUMNS} FROM dbo.ProductTargetPayoutAllocation WITH (UPDLOCK,HOLDLOCK)
    WHERE TenantID=@tenantId AND BranchID=@branchId AND OperationRequestID=@requestId;
  `);
  if(result.recordset.length>1)return reject('Ambiguous allocation replay');
  return result.recordset.length===1?normalize(result.recordset[0]):null;
}
async function byId(tx:Transaction,scope:ProductTargetScope,id:number){
  if(!positiveId(id))return reject('Invalid allocation ID');
  const result=await req(tx,scope).input('id',sql.Int,id).query(`
    SELECT TOP(2) ${ALLOCATION_COLUMNS} FROM dbo.ProductTargetPayoutAllocation WITH (UPDLOCK,HOLDLOCK)
    WHERE TenantID=@tenantId AND BranchID=@branchId AND AllocationID=@id;
  `);
  if(result.recordset.length!==1)return reject('Allocation not found in signed scope');
  return normalize(result.recordset[0]);
}
export async function readProductPayoutProof(tx:Transaction,scope:ProductTargetScope,ledgerId:number):Promise<Payout>{
  if(!positiveId(ledgerId))return reject('Invalid employee withdrawal ID');
  const result=await req(tx,scope).input('ledgerId',sql.Int,ledgerId).query(`
    SELECT TOP(2) l.ID,l.EmpID,l.BranchID,CONVERT(nvarchar(10),l.EntryDate,23) AS EntryDate,
      l.PayrollMonth,l.EntryReason,CONVERT(bigint,l.Amount*100) AS AmountMinor,l.CashMoveID
    FROM dbo.TblEmpLedgerEntry l WITH (UPDLOCK,HOLDLOCK)
    JOIN dbo.TblEmp e WITH (HOLDLOCK) ON e.EmpID=l.EmpID AND e.TenantId=@tenantId
    JOIN dbo.TblCashMove cm WITH (UPDLOCK,HOLDLOCK) ON cm.ID=l.CashMoveID AND cm.BranchID=l.BranchID
    JOIN dbo.TblExpINCat cat WITH (HOLDLOCK) ON cat.ExpINID=cm.ExpINID AND cat.TenantId=@tenantId AND cat.ExpINType=N'مصروفات'
    JOIN dbo.TblPaymentMethods pm WITH (HOLDLOCK) ON pm.PaymentID=cm.PaymentMethodID AND pm.TenantId=@tenantId
    WHERE l.ID=@ledgerId AND l.BranchID=@branchId AND l.IsVoided=0 AND l.EntryDirection=N'debit'
      AND l.EntryReason IN(N'advance',N'payout') AND l.RefType=N'TblCashMove' AND l.RefID=l.CashMoveID
      AND cm.invType=N'مصروفات' AND cm.inOut=N'out' AND cm.GrandTolal=l.Amount AND cm.GrandTolal>0
      AND CONVERT(date,cm.invDate)=l.EntryDate AND ISNULL(cm.IsReversed,0)=0 AND cm.ReversalOfCashMoveId IS NULL
      AND NOT EXISTS(SELECT 1 FROM dbo.TblCashMove r WITH (HOLDLOCK) WHERE r.ReversalOfCashMoveId=cm.ID)
      AND (SELECT COUNT(DISTINCT m.EmpID) FROM dbo.TblExpCatEmpMap m WITH (HOLDLOCK) WHERE m.ExpINID=cm.ExpINID AND m.TxnKind=N'advance' AND m.IsActive=1)=1
      AND EXISTS(SELECT 1 FROM dbo.TblExpCatEmpMap m WITH (HOLDLOCK)
        WHERE m.ExpINID=cm.ExpINID AND m.EmpID=l.EmpID AND m.TxnKind=N'advance' AND m.IsActive=1);
  `);
  const row=result.recordset[0];
  if(result.recordset.length!==1||!positiveId(row.EmpID)||!positiveId(row.CashMoveID)||minorUnits(row.AmountMinor)<=0)return reject('Withdrawal lacks exact employee cash evidence');
  return{...row,EntryDate:dateYmd(row.EntryDate),AmountMinor:minorUnits(row.AmountMinor)};
}
function matchCreditAndPayout(credit:ProductPosting,payout:Payout){
  if(credit.Kind!=='credit'||credit.SellerEmpID!==payout.EmpID||credit.BranchID!==payout.BranchID||
    payout.PayrollMonth<credit.PayrollMonth||payout.EntryDate<credit.BusinessDate)return reject('Product and withdrawal employee/branch/payroll-month do not match');
}
async function reversalExists(tx:Transaction,scope:ProductTargetScope,creditId:number){
  const r=await req(tx,scope).input('credit',sql.Int,creditId).query(`
    SELECT COUNT(*) AS ReversalCount FROM dbo.ProductTargetLedgerPosting WITH (UPDLOCK,HOLDLOCK)
    WHERE OriginalPostingID=@credit AND Kind=N'reversal';
  `);
  return Number(r.recordset[0]?.ReversalCount)!==0;
}
async function effectiveTotals(tx:Transaction,scope:ProductTargetScope,credit:ProductPosting,payout:Payout){
  // Same globally unique posting/debit IDs must never be attributed to foreign
  // scope. Fail closed if an inconsistent allocation somehow exists.
  const r=await req(tx,scope).input('credit',sql.Int,credit.PostingID).input('payout',sql.Int,payout.ID)
    .input('seller',sql.Int,credit.SellerEmpID).input('month',sql.NVarChar(7),payout.PayrollMonth).query(`
    IF EXISTS(SELECT 1 FROM dbo.ProductTargetPayoutAllocation a WITH(UPDLOCK,HOLDLOCK)
      WHERE (a.CreditPostingID=@credit OR a.PayoutLedgerEntryID=@payout)
        AND (a.TenantID<>@tenantId OR a.BranchID<>@branchId OR a.SellerEmpID<>@seller OR (a.PayoutLedgerEntryID=@payout AND a.PayrollMonth<>@month)))
      THROW 51430,'Ambiguous product allocation scope',1;
    SELECT
      (SELECT ISNULL(SUM(a.AmountMinor),0) FROM dbo.ProductTargetPayoutAllocation a WITH(UPDLOCK,HOLDLOCK)
        WHERE a.PayoutLedgerEntryID=@payout AND a.Kind=N'allocate'
          AND NOT EXISTS(SELECT 1 FROM dbo.ProductTargetPayoutAllocation rev WITH(UPDLOCK,HOLDLOCK) WHERE rev.OriginalAllocationID=a.AllocationID AND rev.Kind=N'reverse')) AS PayoutAllocated,
      (SELECT ISNULL(SUM(a.AmountMinor),0) FROM dbo.ProductTargetPayoutAllocation a WITH(UPDLOCK,HOLDLOCK)
        WHERE a.CreditPostingID=@credit AND a.Kind=N'allocate'
          AND NOT EXISTS(SELECT 1 FROM dbo.ProductTargetPayoutAllocation rev WITH(UPDLOCK,HOLDLOCK) WHERE rev.OriginalAllocationID=a.AllocationID AND rev.Kind=N'reverse')) AS CreditAllocated;
  `);
  return{payoutAllocated:minorUnits(r.recordset[0]?.PayoutAllocated),creditAllocated:minorUnits(r.recordset[0]?.CreditAllocated)};
}
async function insertAllocation(tx:Transaction,scope:ProductTargetScope,value:{
  creditId:number;payoutId:number;seller:number;month:string;amount:number;kind:AllocationKind;originalId:number|null;requestId:string;reason:string;
}){
  const r=await req(tx,scope).input('credit',sql.Int,value.creditId).input('payout',sql.Int,value.payoutId)
    .input('seller',sql.Int,value.seller).input('month',sql.NVarChar(7),value.month).input('amount',sql.BigInt,value.amount)
    .input('kind',sql.NVarChar(10),value.kind).input('original',sql.Int,value.originalId)
    .input('requestId',sql.UniqueIdentifier,value.requestId).input('actor',sql.Int,scope.actorUserId).input('reason',sql.NVarChar(300),value.reason).query(`
      IF @@TRANCOUNT=0 OR XACT_STATE()<>1 THROW 51431,'Allocation requires existing transaction',1;
      DECLARE @inserted TABLE(ID int NOT NULL);
      INSERT dbo.ProductTargetPayoutAllocation(TenantID,BranchID,SellerEmpID,PayrollMonth,CreditPostingID,PayoutLedgerEntryID,
        AmountMinor,Kind,OriginalAllocationID,OperationRequestID,ActorUserID,Reason)
      OUTPUT INSERTED.AllocationID INTO @inserted(ID)
      VALUES(@tenantId,@branchId,@seller,@month,@credit,@payout,@amount,@kind,@original,@requestId,@actor,@reason);
      SELECT ID FROM @inserted;
    `);
  const id=r.recordset[0]?.ID;
  if(!positiveId(id))return reject('Allocation insert identity missing');
  return byId(tx,scope,id);
}

/** Explicit selection only, never called for an unselected generic withdrawal.
 * Caller must use the existing authorized expense/payout transaction.
 * Adds a link to the already-existing debit; no second employee or cash debit.
 */
export async function allocateProductTargetPayout(tx:Transaction,scope:ProductTargetScope,input:ProductAllocationInput,includeUnifiedDraft=false){
  await lockProductTargetTransaction(tx,scope,true);
  const identity=validRequest(input.requestId,input.reason);
  const amount=minorUnits(input.amountMinor);if(amount<=0)return reject('Allocation amount must be positive');
  const credit=await readProductPostingById(tx,scope,input.creditPostingId);
  const payout=await readProductPayoutProof(tx,scope,input.payoutLedgerEntryId);
  matchCreditAndPayout(credit,payout);
  const prior=await byRequest(tx,scope,identity.requestId);
  if(prior){
    if(prior.Kind!=='allocate'||prior.CreditPostingID!==credit.PostingID||prior.PayoutLedgerEntryID!==payout.ID||
      prior.AmountMinor!==amount||prior.SellerEmpID!==credit.SellerEmpID||prior.PayrollMonth!==payout.PayrollMonth||
      prior.ActorUserID!==scope.actorUserId||prior.Reason!==identity.reason)return reject('Product allocation replay conflict');
    return{replayed:true,allocation:prior};
  }
  if(input.requireExistingAllocation)return reject('Product withdrawal replay has no original allocation');
  if(UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE&&!includeUnifiedDraft)return reject('Use the unified employee expense allocation');
  if(await reversalExists(tx,scope,credit.PostingID))return reject('Reversed product earning cannot receive new allocation');
  const totals=await effectiveTotals(tx,scope,credit,payout);
  const {readProductClaimBalances}=await import('./productTargetClaimRolloverService');
  const claim=await readProductClaimBalances(tx,scope,credit,includeUnifiedDraft);
  if(amount>payout.AmountMinor-totals.payoutAllocated||amount>credit.EarnedMinor-totals.creditAllocated||amount>(claim.remaining.get(payout.PayrollMonth)??0))
    return reject('Product allocation exceeds unallocated withdrawal or outstanding target');
  const allocation=await insertAllocation(tx,scope,{creditId:credit.PostingID,payoutId:payout.ID,seller:credit.SellerEmpID,
    month:payout.PayrollMonth,amount,kind:'allocate',originalId:null,...identity});
  return{replayed:false,allocation};
}

/** Full allocation correction only. Partial reallocation reverses the old link,
 * then posts a new explicit link in the same caller transaction. Does not
 * refund cash, reverse an earned credit, or create/delete employee debits.
 */
export async function reverseProductTargetPayoutAllocation(tx:Transaction,scope:ProductTargetScope,input:ProductAllocationReversalInput,includeUnifiedDraft=false){
  await lockProductTargetTransaction(tx,scope,true);
  const identity=validRequest(input.requestId,input.reason);
  const original=await byId(tx,scope,input.allocationId);
  if(original.Kind!=='allocate')return reject('Only an original product payout allocation can be reversed');
  const credit=await readProductPostingById(tx,scope,original.CreditPostingID);
  if(credit.Kind!=='credit'||credit.SellerEmpID!==original.SellerEmpID||original.PayrollMonth<credit.PayrollMonth)return reject('Allocation earning identity changed');
  // A voided payout can still require release of its allocation. Verify the
  // exact durable ledger identity, not its current active/amount state.
  const payout=await req(tx,scope).input('payout',sql.Int,original.PayoutLedgerEntryID)
    .input('seller',sql.Int,original.SellerEmpID).input('month',sql.NVarChar(7),original.PayrollMonth).query(`
    SELECT l.ID FROM dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK)
    JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=l.EmpID AND e.TenantId=@tenantId
    WHERE l.ID=@payout AND l.BranchID=@branchId AND l.EmpID=@seller AND l.PayrollMonth=@month
      AND l.EntryDirection=N'debit' AND l.EntryReason IN(N'advance',N'payout') AND l.RefType=N'TblCashMove' AND l.RefID=l.CashMoveID;
  `);
  if(payout.recordset.length!==1)return reject('Original product payout identity changed');
  const prior=await byRequest(tx,scope,identity.requestId);
  if(prior){
    if(prior.Kind!=='reverse'||prior.OriginalAllocationID!==original.AllocationID||prior.AmountMinor!==original.AmountMinor||
      prior.CreditPostingID!==original.CreditPostingID||prior.PayoutLedgerEntryID!==original.PayoutLedgerEntryID||
      prior.ActorUserID!==scope.actorUserId||prior.Reason!==identity.reason)return reject('Allocation reversal replay conflict');
    return{replayed:true,allocation:prior};
  }
  if(UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE&&!includeUnifiedDraft){
    const unified=await req(tx,scope).input('ledger',sql.Int,original.PayoutLedgerEntryID).query(`SELECT TOP(1) EventID FROM dbo.EmployeeExpenseAllocationEvent WITH(UPDLOCK,HOLDLOCK) WHERE TenantID=@tenantId AND BranchID=@branchId AND LedgerEntryID=@ledger AND Kind=N'expense';`);
    if(unified.recordset.length)return reject('Reverse the unified employee expense and its product allocation together');
  }
  const existing=await req(tx,scope).input('id',sql.Int,original.AllocationID).query(`
    SELECT COUNT(*) AS Reversals FROM dbo.ProductTargetPayoutAllocation WITH(UPDLOCK,HOLDLOCK)
    WHERE Kind=N'reverse' AND OriginalAllocationID=@id;
  `);
  if(Number(existing.recordset[0]?.Reversals)!==0)return reject('Allocation already reversed');
  const allocation=await insertAllocation(tx,scope,{creditId:original.CreditPostingID,payoutId:original.PayoutLedgerEntryID,
    seller:original.SellerEmpID,month:original.PayrollMonth,amount:original.AmountMinor,kind:'reverse',originalId:original.AllocationID,...identity});
  return{replayed:false,allocation};
}

/** Future generic withdrawal mutation port must call this BEFORE edit/void.
 * Deployment is blocked until those routes integrate this guard; hard-delete
 * is additionally protected by the allocation ledger FK.
 */
export async function assertProductPayoutAllocationCanMutate(tx:Transaction,scope:ProductTargetScope,payoutLedgerEntryId:number){
  if(!positiveId(payoutLedgerEntryId))return reject('Invalid employee payout ID');
  if(!uuid(scope.tenantId)||!positiveId(scope.branchId))return reject('Invalid signed product payout scope');
  // Do not bypass linked-row protection when capture/allocate flags are off.
  // Before schema migration, no allocation exists; an enabled-but-missing schema is unsafe.
  const capability=await new sql.Request(tx).query("SELECT CASE WHEN OBJECT_ID(N'dbo.ProductTargetPayoutAllocation',N'U') IS NULL THEN 0 ELSE 1 END AS present");
  if(Number(capability.recordset[0]?.present)!==1){
    if((productTargetReaderScope(scope)&&(process.env.PRODUCT_TARGET_LEDGER_ENABLED==='true'||process.env.PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED==='true'))||await productTargetHistoryPresent(new sql.Request(tx),scope))return reject('Product allocation schema missing');
    return;
  }
  await req(tx,scope).input('resource',sql.NVarChar(255),'ProductTargetLedger:'+scope.tenantId.toLowerCase()+':'+scope.branchId).query(`
    IF @@TRANCOUNT=0 OR XACT_STATE()<>1 THROW 51433,'Payout guard requires caller transaction',1;
    DECLARE @result int; EXEC @result=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
    IF @result<0 THROW 51434,'Product payout guard lock unavailable',1;
  `);
  const r=await req(tx,scope).input('payout',sql.Int,payoutLedgerEntryId).query(`
    SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.ProductTargetPayoutAllocation a WITH(UPDLOCK,HOLDLOCK)
      WHERE a.PayoutLedgerEntryID=@payout AND a.Kind=N'allocate'
        AND NOT EXISTS(SELECT 1 FROM dbo.ProductTargetPayoutAllocation rev WITH(UPDLOCK,HOLDLOCK) WHERE rev.OriginalAllocationID=a.AllocationID AND rev.Kind=N'reverse'))
      THEN 1 ELSE 0 END AS Blocked;
  `);
  if(Number(r.recordset[0]?.Blocked)!==0)return reject('Explicit product payout allocation must be reversed before withdrawal mutation');
}


export type VerifiedProductWithdrawalTotals={
  employeeId:number;allocatedAdvanceMinor:number;allocatedPayoutMinor:number;reversedEarningAllocatedMinor:number;
};

/** Read-only contract for the partner/employee projections. A broken link is
 * unavailable, not a zero allocation or permission to guess. No writer flag
 * can hide already recorded history. The caller supplies signed scope and a
 * short read transaction; use after separate integration review.
 */
export async function readVerifiedProductAllocatedWithdrawals(tx:Transaction,scope:ProductTargetScope,month:string,employeeId?:number,includeUnifiedDraft=false){
  if(!uuid(scope.tenantId)||!positiveId(scope.branchId)||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||(employeeId!==undefined&&!positiveId(employeeId)))return reject('Invalid product allocation report scope');
  const capability=await new sql.Request(tx).query(`
    SELECT CASE WHEN OBJECT_ID(N'dbo.ProductTargetPayoutAllocation',N'U') IS NOT NULL
      AND OBJECT_ID(N'dbo.ProductTargetLedgerPosting',N'U') IS NOT NULL AND OBJECT_ID(N'dbo.ProductTargetEarning',N'U') IS NOT NULL
      THEN 1 ELSE 0 END AS present;
  `);
  if(Number(capability.recordset[0]?.present)!==1)return {available:false as const,rows:[] as VerifiedProductWithdrawalTotals[]};
  await req(tx,scope).input('resource',sql.NVarChar(255),'ProductTargetLedger:'+scope.tenantId.toLowerCase()+':'+scope.branchId).query(`
    IF @@TRANCOUNT=0 OR XACT_STATE()<>1 THROW 51435,'Product allocation report requires read transaction',1;
    DECLARE @result int; EXEC @result=sys.sp_getapplock @Resource=@resource,@LockMode='Shared',@LockOwner='Transaction',@LockTimeout=10000;
    IF @result<0 THROW 51436,'Product allocation report lock unavailable',1;
    IF (SELECT COUNT(*) FROM dbo.Location WITH(HOLDLOCK) WHERE LegacyBranchId=@branchId)<>1
      OR NOT EXISTS(SELECT 1 FROM dbo.Location WITH(HOLDLOCK) WHERE LegacyBranchId=@branchId AND TenantId=@tenantId)
      THROW 51437,'Invalid product report branch',1;
  `);
  const result=await req(tx,scope).input('month',sql.NVarChar(7),month).input('employee',sql.Int,employeeId??null).query(`
    SELECT TOP(5001) ${ALLOCATION_COLUMNS}
    FROM dbo.ProductTargetPayoutAllocation a WITH(HOLDLOCK)
    WHERE a.TenantID=@tenantId AND a.BranchID=@branchId AND a.PayrollMonth=@month AND a.Kind=N'allocate' AND (@employee IS NULL OR a.SellerEmpID=@employee)
      AND NOT EXISTS(SELECT 1 FROM dbo.ProductTargetPayoutAllocation rev WITH(HOLDLOCK) WHERE rev.OriginalAllocationID=a.AllocationID AND rev.Kind=N'reverse')
    ORDER BY a.AllocationID;
  `);
  if(result.recordset.length>5000)return reject('Product allocation report exceeds bounded proof limit');
  const credits=new Map<number,ProductPosting>(), payouts=new Map<number,Payout>();
  const rows=new Map<number,VerifiedProductWithdrawalTotals>();
  const checked=new Set<string>(), reversed=new Map<number,boolean>();
  for(const source of result.recordset){
    const a=normalize(source);
    let credit=credits.get(a.CreditPostingID);
    if(!credit){credit=await readProductPostingById(tx,scope,a.CreditPostingID);credits.set(a.CreditPostingID,credit);}
    let payout=payouts.get(a.PayoutLedgerEntryID);
    if(!payout){payout=await readProductPayoutProof(tx,scope,a.PayoutLedgerEntryID);payouts.set(a.PayoutLedgerEntryID,payout);}
    matchCreditAndPayout(credit,payout);
    if(a.SellerEmpID!==credit.SellerEmpID||a.PayrollMonth!==payout.PayrollMonth)return reject('Product allocation report identity mismatch');
    const combination=credit.PostingID+':'+payout.ID;
    if(!checked.has(combination)){
      const totals=await effectiveTotals(tx,scope,credit,payout);
      const {readProductClaimBalances}=await import('./productTargetClaimRolloverService');
      await readProductClaimBalances(tx,scope,credit,includeUnifiedDraft);
      if(totals.payoutAllocated>payout.AmountMinor||totals.creditAllocated>credit.EarnedMinor)return reject('Product allocation totals exceed exact source');
      checked.add(combination);
    }
    let wasReversed=reversed.get(credit.PostingID);
    if(wasReversed==null){
      const r=await req(tx,scope).input('credit',sql.Int,credit.PostingID).query(`
        SELECT TOP(2) PostingID FROM dbo.ProductTargetLedgerPosting WITH(HOLDLOCK)
        WHERE OriginalPostingID=@credit AND Kind=N'reversal';
      `);
      if(r.recordset.length>1)return reject('Ambiguous product credit reversal');
      wasReversed=r.recordset.length===1;
      if(wasReversed){
        const undo=await readProductPostingById(tx,scope,r.recordset[0].PostingID);
        if(undo.Kind!=='reversal'||undo.OriginalPostingID!==credit.PostingID||undo.EarnedMinor!==credit.EarnedMinor||undo.SellerEmpID!==credit.SellerEmpID||
          undo.SourceRequestID!==credit.SourceRequestID||undo.InvID!==credit.InvID||undo.InvType!==credit.InvType||undo.PayrollMonth!==credit.PayrollMonth)
          return reject('Unproved product credit reversal');
      }
      reversed.set(credit.PostingID,wasReversed);
    }
    const row=rows.get(a.SellerEmpID)??{employeeId:a.SellerEmpID,allocatedAdvanceMinor:0,allocatedPayoutMinor:0,reversedEarningAllocatedMinor:0};
    if(payout.EntryReason==='advance')row.allocatedAdvanceMinor=minorUnits(row.allocatedAdvanceMinor+a.AmountMinor);
    else row.allocatedPayoutMinor=minorUnits(row.allocatedPayoutMinor+a.AmountMinor);
    if(wasReversed)row.reversedEarningAllocatedMinor=minorUnits(row.reversedEarningAllocatedMinor+a.AmountMinor);
    rows.set(a.SellerEmpID,row);
  }
  return {available:true as const,rows:[...rows.values()]};
}

/** Only the proved allocated slice is removed from the company partner
 * advance-excess calculation. Actual withdrawals and employee balance remain
 * untouched. Unproved or excessive input must fail, not be clipped.
 */
export function ordinaryPartnerWithdrawalsAfterProductAllocation(raw:{
  advanceDebits:number;payoutDebits:number;allocatedAdvanceMinor:number;allocatedPayoutMinor:number;
}){
  const advanceMinor=minorUnits(Math.round(raw.advanceDebits*100)),payoutMinor=minorUnits(Math.round(raw.payoutDebits*100));
  const productAdvance=minorUnits(raw.allocatedAdvanceMinor),productPayout=minorUnits(raw.allocatedPayoutMinor);
  if(productAdvance>advanceMinor||productPayout>payoutMinor)return reject('Verified product allocation exceeds employee withdrawal buckets');
  return{advanceDebits:(advanceMinor-productAdvance)/100,payoutDebits:(payoutMinor-productPayout)/100};
}
