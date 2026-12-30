import 'server-only';
import type { Transaction } from 'mssql';
import { sql } from '@/lib/db';
import { UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE } from '@/lib/reports/unifiedEmployeeExpenseDraftPolicy';

export const PRODUCT_TARGET_POSTING_REF_TYPE='ProductTargetLedgerPosting';
export const PRODUCT_TARGET_CREDIT_REASON='product_target';
export const PRODUCT_TARGET_REVERSAL_REASON='product_target_reversal';
export const MAX_PRODUCT_MINOR=999999999999;
export type ProductTargetScope={tenantId:string;branchId:number;actorUserId:number};
export type ProductTargetSourceKey={invType:'مبيعات';invId:number;sourceRequestId:string;sourceVersion:1};
export class ProductTargetLedgerError extends Error { readonly status=409; }
const reject=(message:string):never=>{throw new ProductTargetLedgerError(message);};
export const positiveId=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0&&v<=2147483647;
export const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
export function minorUnits(v:unknown):number{
  const n=typeof v==='number'?v:typeof v==='bigint'?Number(v):typeof v==='string'&&/^\d+$/.test(v)?Number(v):NaN;
  if(!Number.isSafeInteger(n)||n<0||n>MAX_PRODUCT_MINOR)return reject('Invalid product amount in minor units');
  return n;
}
export function dateYmd(v:unknown):string{
  const text=typeof v==='string'?v:v instanceof Date?v.toISOString().slice(0,10):'';
  if(!/^\d{4}-\d{2}-\d{2}$/.test(text)||!Number.isFinite(Date.parse(text))||new Date(text).toISOString().slice(0,10)!==text)return reject('Invalid product accounting date');
  return text;
}
const scopeRequest=(tx:Transaction,scope:ProductTargetScope)=>new sql.Request(tx)
  .input('tenantId',sql.UniqueIdentifier,scope.tenantId).input('branchId',sql.Int,scope.branchId);
export async function lockProductTargetTransaction(tx:Transaction,scope:ProductTargetScope,allocation=false){
  if(process.env.PRODUCT_TARGET_LEDGER_ENABLED!=='true' || (allocation&&process.env.PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED!=='true')){
    return reject('Product target ledger operation is disabled');
  }
  if(!uuid(scope.tenantId)||!positiveId(scope.branchId)||!positiveId(scope.actorUserId))return reject('Invalid signed product scope');
  // The caller owns the existing SERIALIZABLE checkout/withdrawal transaction.
  // No pool request, no commit and no autonomous mutation are allowed here.
  await scopeRequest(tx,scope).input('resource',sql.NVarChar(255),'ProductTargetLedger:'+scope.tenantId.toLowerCase()+':'+scope.branchId).query(`
    SET XACT_ABORT ON;
    IF @@TRANCOUNT=0 OR XACT_STATE()<>1 THROW 51420,'Product ledger requires a live transaction',1;
    DECLARE @lockResult int;
    EXEC @lockResult=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
    IF @lockResult<0 THROW 51421,'Product ledger lock unavailable',1;
    IF (SELECT COUNT_BIG(*) FROM dbo.Location WITH (HOLDLOCK) WHERE LegacyBranchId=@branchId)<>1
      OR NOT EXISTS(SELECT 1 FROM dbo.Location WITH (HOLDLOCK) WHERE LegacyBranchId=@branchId AND TenantId=@tenantId)
      OR NOT EXISTS(SELECT 1 FROM dbo.TblBranch WITH (HOLDLOCK) WHERE BranchID=@branchId AND IsActive=1)
      THROW 51422,'Invalid product tenant branch scope',1;
  `);
}
type Earning={TenantID:string;BranchID:number;InvType:string;InvID:number;SourceRequestID:string;
  SellerEmpID:number;OperatorUserID:number;BusinessDate:string;NetMinor:number;EarnedMinor:number};
export type ProductPosting={
  PostingID:number;TenantID:string;BranchID:number;InvType:string;InvID:number;SourceRequestID:string;SourceVersion:number;
  SellerEmpID:number;OperatorUserID:number;BusinessDate:string;PostingDate:string;PayrollMonth:string;NetMinor:number;EarnedMinor:number;
  Kind:'credit'|'reversal';OriginalPostingID:number|null;ReversalProofID:number|null;LedgerEntryID:number;OperationRequestID:string;ActorUserID:number;
  LedgerMatches:number;
};
const keyRequest=(tx:Transaction,scope:ProductTargetScope,key:ProductTargetSourceKey)=>scopeRequest(tx,scope)
  .input('invType',sql.NVarChar(20),key.invType).input('invId',sql.Int,key.invId).input('sourceRequestId',sql.UniqueIdentifier,key.sourceRequestId);

async function readEarning(tx:Transaction,scope:ProductTargetScope,key:ProductTargetSourceKey):Promise<Earning>{
  if(key.invType!=='مبيعات'||key.sourceVersion!==1||!positiveId(key.invId)||!uuid(key.sourceRequestId))return reject('Invalid product source version');
  const result=await keyRequest(tx,scope,key).query(`
    SELECT TOP(2) e.TenantID,e.BranchID,e.InvType,e.InvID,e.RequestID AS SourceRequestID,e.SellerEmpID,e.OperatorUserID,
      CONVERT(nvarchar(10),e.BusinessDate,23) AS BusinessDate,e.NetMinor,e.EarnedMinor
    FROM dbo.ProductTargetEarning e WITH (UPDLOCK,HOLDLOCK)
    JOIN dbo.TblEmp emp WITH (HOLDLOCK) ON emp.EmpID=e.SellerEmpID AND emp.TenantId=@tenantId
    WHERE e.TenantID=@tenantId AND e.BranchID=@branchId AND e.InvType=@invType AND e.InvID=@invId AND e.RequestID=@sourceRequestId;
  `);
  const row=result.recordset[0];
  if(result.recordset.length!==1||!positiveId(row.SellerEmpID)||!positiveId(row.OperatorUserID))return reject('Product earning source is not exact');
  const net=minorUnits(row.NetMinor),earned=minorUnits(row.EarnedMinor);
  if(earned!==Math.floor((net+2)/5))return reject('Product target source does not match approved 20% calculation');
  return {...row,TenantID:scope.tenantId,SourceRequestID:key.sourceRequestId,BusinessDate:dateYmd(row.BusinessDate),NetMinor:net,EarnedMinor:earned};
}

async function verifyCheckout(tx:Transaction,scope:ProductTargetScope,key:ProductTargetSourceKey,earning:Earning,sellerEmpId:number){
  if(earning.OperatorUserID!==scope.actorUserId||earning.SellerEmpID!==sellerEmpId)return reject('Product seller/operator mismatch');
  // Verify exact single legacy invoice header and product-only detail; no ID-only
  // join is permitted. Caller has already captured the typed earning in this TX.
  await keyRequest(tx,scope,key).input('sellerEmpId',sql.Int,sellerEmpId).input('operator',sql.Int,scope.actorUserId)
    .input('businessDate',sql.Date,earning.BusinessDate).input('net',sql.BigInt,earning.NetMinor).query(`
      IF (SELECT COUNT_BIG(*) FROM dbo.TblinvServHead WITH (UPDLOCK,HOLDLOCK) WHERE invType=@invType AND invID=@invId)<>1
        THROW 51423,'Product invoice identity is ambiguous',1;
      IF NOT EXISTS(SELECT 1 FROM dbo.TblinvServHead WITH (UPDLOCK,HOLDLOCK) WHERE invType=@invType AND invID=@invId
        AND BranchID=@branchId AND UserID=@operator AND CONVERT(date,invDate)=@businessDate AND GrandTotal*100=@net)
        THROW 51424,'Product checkout source is stale or foreign',1;
      IF NOT EXISTS(SELECT 1 FROM dbo.TblinvServDetail WITH (HOLDLOCK) WHERE invType=@invType AND invID=@invId)
        OR EXISTS(SELECT 1 FROM dbo.TblinvServDetail WITH (HOLDLOCK) WHERE invType=@invType AND invID=@invId AND ISNULL(ProType,N'')<>N'pro')
        THROW 51425,'Product invoice is not proven product-only',1;
      IF NOT EXISTS(SELECT 1 FROM dbo.TblEmpBranchAssignment a WITH (HOLDLOCK)
        JOIN dbo.TblEmp e WITH (HOLDLOCK) ON e.EmpID=a.EmpID AND e.TenantId=@tenantId
        WHERE a.EmpID=@sellerEmpId AND a.BranchID=@branchId AND a.IsActive=1 AND e.isActive=1
          AND a.EffectiveFrom<=@businessDate AND (a.EffectiveTo IS NULL OR a.EffectiveTo>=@businessDate))
        THROW 51426,'Product seller is not authorized for invoice branch',1;
    `);
}

export const productPostingProjectionSql=`
  SELECT p.PostingID,p.TenantID,p.BranchID,p.InvType,p.InvID,p.SourceRequestID,p.SourceVersion,p.SellerEmpID,p.OperatorUserID,
    CONVERT(nvarchar(10),p.BusinessDate,23) AS BusinessDate,CONVERT(nvarchar(10),p.PostingDate,23) AS PostingDate,
    p.PayrollMonth,p.NetMinor,p.EarnedMinor,p.Kind,p.OriginalPostingID,p.ReversalProofID,p.LedgerEntryID,p.OperationRequestID,p.ActorUserID,
    CASE WHEN l.ID=p.LedgerEntryID AND l.EmpID=p.SellerEmpID AND l.BranchID=p.BranchID AND l.EntryDate=p.PostingDate AND l.PayrollMonth=p.PayrollMonth
      AND l.Amount*100=p.EarnedMinor AND l.RefType=N'ProductTargetLedgerPosting' AND l.RefID=p.PostingID AND l.CashMoveID IS NULL AND l.IsVoided=0
      AND ((p.Kind=N'credit' AND l.EntryReason=N'product_target' AND l.EntryDirection=N'credit' AND p.OriginalPostingID IS NULL AND p.ReversalProofID IS NULL)
        OR (p.Kind=N'reversal' AND l.EntryReason=N'product_target_reversal' AND l.EntryDirection=N'debit'
          AND proof.ProofID=p.ReversalProofID AND proof.OriginalPostingID=p.OriginalPostingID
          AND proof.TenantID=p.TenantID AND proof.BranchID=p.BranchID AND proof.InvType=p.InvType AND proof.InvID=p.InvID
          AND proof.SourceRequestID=p.SourceRequestID AND proof.SourceVersion=p.SourceVersion AND proof.ReversalRequestID=p.OperationRequestID
          AND proof.ActorUserID=p.ActorUserID AND proof.ReversalBusinessDate=p.PostingDate AND proof.EarnedMinor=p.EarnedMinor))
      THEN 1 ELSE 0 END AS LedgerMatches
  FROM dbo.ProductTargetLedgerPosting p WITH (UPDLOCK,HOLDLOCK)
  JOIN dbo.TblEmp e WITH (HOLDLOCK) ON e.EmpID=p.SellerEmpID AND e.TenantId=p.TenantID
  JOIN dbo.ProductTargetEarning src WITH (HOLDLOCK) ON src.TenantID=p.TenantID AND src.BranchID=p.BranchID AND src.InvType=p.InvType AND src.InvID=p.InvID
    AND src.RequestID=p.SourceRequestID AND src.SellerEmpID=p.SellerEmpID AND src.OperatorUserID=p.OperatorUserID
    AND src.BusinessDate=p.BusinessDate AND src.NetMinor=p.NetMinor AND src.EarnedMinor=p.EarnedMinor
  LEFT JOIN dbo.TblEmpLedgerEntry l WITH (UPDLOCK,HOLDLOCK) ON l.ID=p.LedgerEntryID
  LEFT JOIN dbo.ProductTargetEarningReversalProof proof WITH (HOLDLOCK) ON proof.ProofID=p.ReversalProofID
`;
function normalizePosting(row:any):ProductPosting{
  if(Number(row.LedgerMatches)!==1||!positiveId(row.PostingID)||!positiveId(row.LedgerEntryID)||!positiveId(row.SellerEmpID)||
    (row.Kind!=='credit'&&row.Kind!=='reversal')||row.SourceVersion!==1||!uuid(row.SourceRequestID)||!uuid(row.OperationRequestID))return reject('Product target ledger link is not exact');
  return {...row,SourceRequestID:row.SourceRequestID.toLowerCase(),OperationRequestID:row.OperationRequestID.toLowerCase(),
    BusinessDate:dateYmd(row.BusinessDate),PostingDate:dateYmd(row.PostingDate),NetMinor:minorUnits(row.NetMinor),EarnedMinor:minorUnits(row.EarnedMinor)};
}
export async function readProductPostingById(tx:Transaction,scope:ProductTargetScope,postingId:number):Promise<ProductPosting>{
  if(!positiveId(postingId))return reject('Invalid product posting ID');
  const r=await scopeRequest(tx,scope).input('postingId',sql.Int,postingId).query(productPostingProjectionSql+
    ' WHERE p.TenantID=@tenantId AND p.BranchID=@branchId AND p.PostingID=@postingId');
  if(r.recordset.length!==1)return reject('Product posting does not belong to active branch');
  return normalizePosting(r.recordset[0]);
}
async function readPostingBySource(tx:Transaction,scope:ProductTargetScope,key:ProductTargetSourceKey,kind:'credit'|'reversal'){
  const r=await keyRequest(tx,scope,key).input('kind',sql.NVarChar(10),kind).query(productPostingProjectionSql+
    ' WHERE p.TenantID=@tenantId AND p.BranchID=@branchId AND p.InvType=@invType AND p.InvID=@invId AND p.SourceRequestID=@sourceRequestId AND p.SourceVersion=1 AND p.Kind=@kind');
  if(r.recordset.length>1)return reject('Duplicate product posting identity');
  return r.recordset.length===1?normalizePosting(r.recordset[0]):null;
}
function exactPosting(p:ProductPosting,earning:Earning){
  if(p.InvType!==earning.InvType||p.InvID!==earning.InvID||p.SourceRequestID!==earning.SourceRequestID.toLowerCase()||
    p.SellerEmpID!==earning.SellerEmpID||p.OperatorUserID!==earning.OperatorUserID||p.BusinessDate!==earning.BusinessDate||
    p.PayrollMonth!==earning.BusinessDate.slice(0,7)||p.NetMinor!==earning.NetMinor||p.EarnedMinor!==earning.EarnedMinor)return reject('Product posting does not match immutable earning');
}
async function writePosting(tx:Transaction,scope:ProductTargetScope,key:ProductTargetSourceKey,earning:Earning,posting:{
  kind:'credit'|'reversal';postingDate:string;operationRequestId:string;originalId:number|null;proofId:number|null;
}){
  const result=await keyRequest(tx,scope,key).input('seller',sql.Int,earning.SellerEmpID).input('operator',sql.Int,earning.OperatorUserID)
    .input('businessDate',sql.Date,earning.BusinessDate).input('postingDate',sql.Date,posting.postingDate)
    .input('month',sql.NVarChar(7),earning.BusinessDate.slice(0,7)).input('net',sql.BigInt,earning.NetMinor).input('earned',sql.BigInt,earning.EarnedMinor)
    .input('amount',sql.Decimal(12,2),earning.EarnedMinor/100).input('kind',sql.NVarChar(10),posting.kind)
    .input('direction',sql.NVarChar(10),posting.kind==='credit'?'credit':'debit')
    .input('reason',sql.NVarChar(40),posting.kind==='credit'?PRODUCT_TARGET_CREDIT_REASON:PRODUCT_TARGET_REVERSAL_REASON)
    .input('actor',sql.Int,scope.actorUserId).input('operationRequestId',sql.UniqueIdentifier,posting.operationRequestId)
    .input('originalId',sql.Int,posting.originalId).input('proofId',sql.Int,posting.proofId).query(`
      IF @@TRANCOUNT=0 OR XACT_STATE()<>1 THROW 51427,'Product posting requires caller transaction',1;
      DECLARE @postingId int=NEXT VALUE FOR dbo.ProductTargetLedgerPostingSeq;
      DECLARE @ledger TABLE(ID int NOT NULL);
      INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,
        RefType,RefID,CashMoveID,AttendanceID,Notes,IsVoided,CreatedByUserID,CreatedAt)
      OUTPUT INSERTED.ID INTO @ledger(ID)
      VALUES(@branchId,@seller,@postingDate,@direction,@reason,@amount,@month,
        N'ProductTargetLedgerPosting',@postingId,NULL,NULL,N'تارجت منتجات موثق',0,@actor,SYSDATETIME());
      IF (SELECT COUNT(*) FROM @ledger)<>1 THROW 51428,'Product ledger posting failed',1;
      DECLARE @ledgerId int=(SELECT ID FROM @ledger);
      INSERT dbo.ProductTargetLedgerPosting(PostingID,TenantID,BranchID,InvType,InvID,SourceRequestID,SourceVersion,
        SellerEmpID,OperatorUserID,BusinessDate,PostingDate,PayrollMonth,NetMinor,EarnedMinor,Kind,
        OriginalPostingID,ReversalProofID,LedgerEntryID,OperationRequestID,ActorUserID)
      VALUES(@postingId,@tenantId,@branchId,@invType,@invId,@sourceRequestId,1,@seller,@operator,@businessDate,@postingDate,@month,
        @net,@earned,@kind,@originalId,@proofId,@ledgerId,@operationRequestId,@actor);
      SELECT @postingId AS PostingID,@ledgerId AS LedgerEntryID;
    `);
  const id=result.recordset[0]?.PostingID;
  if(!positiveId(id))return reject('Product posting identity was not returned');
  return readProductPostingById(tx,scope,id);
}
/** Existing checkout transaction port only. Never run independently or on old invoices. */
export async function postProductTargetCredit(tx:Transaction,scope:ProductTargetScope,key:ProductTargetSourceKey,sellerEmpId:number){
  await lockProductTargetTransaction(tx,scope);
  if(!positiveId(sellerEmpId))return reject('Explicit product seller is required');
  const earning=await readEarning(tx,scope,key);
  await verifyCheckout(tx,scope,key,earning,sellerEmpId);
  if(earning.EarnedMinor===0)return{kind:'zero' as const,earnedMinor:0};
  const prior=await readPostingBySource(tx,scope,key,'credit');
  if(prior){exactPosting(prior,earning);if(prior.ActorUserID!==scope.actorUserId||prior.OperationRequestID!==key.sourceRequestId.toLowerCase()||await readPostingBySource(tx,scope,key,'reversal'))return reject('Product posting replay conflict or earning already reversed');return{kind:'credit' as const,replayed:true,posting:prior};}
  const created=await writePosting(tx,scope,key,earning,{kind:'credit',postingDate:earning.BusinessDate,operationRequestId:key.sourceRequestId,originalId:null,proofId:null});
  if(UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE){
    const {captureNewProductExpenseSource}=await import('@/lib/reports/unifiedEmployeeProductBridgeDraft');
    await captureNewProductExpenseSource(tx,scope,created);
  }
  return{kind:'credit' as const,replayed:false,posting:created};
}

/** Contract for future invoice mutation port. Requires separately persisted,
 * immutable source-mutation proof. No source-proof writer or POS hook is enabled
 * in this draft; never infer a reversal from an absent or changed invoice alone.
 */
export async function postProductTargetReversal(tx:Transaction,scope:ProductTargetScope,key:ProductTargetSourceKey,operation:{requestId:string;mutationFingerprint:string}){
  await lockProductTargetTransaction(tx,scope);
  if(!uuid(operation.requestId)||operation.requestId.toLowerCase()===key.sourceRequestId.toLowerCase()||
    !/^[0-9a-f]{64}$/.test(operation.mutationFingerprint))return reject('Product reversal identity is invalid');
  const earning=await readEarning(tx,scope,key);
  const original=await readPostingBySource(tx,scope,key,'credit');
  if(!original)return reject('No exact original product credit');
  exactPosting(original,earning);
  const result=await keyRequest(tx,scope,key).input('operation',sql.UniqueIdentifier,operation.requestId).query(`
    SELECT TOP(2) ProofID,OriginalPostingID,SourceVersion,ReversalKind,CONVERT(nvarchar(10),ReversalBusinessDate,23) AS ReversalDate,
      EarnedMinor,ActorUserID,MutationFingerprint
    FROM dbo.ProductTargetEarningReversalProof WITH (UPDLOCK,HOLDLOCK)
    WHERE TenantID=@tenantId AND BranchID=@branchId AND InvType=@invType AND InvID=@invId
      AND SourceRequestID=@sourceRequestId AND ReversalRequestID=@operation;
  `);
  const proof=result.recordset[0];
  if(result.recordset.length!==1||!positiveId(proof.ProofID)||proof.OriginalPostingID!==original.PostingID||proof.SourceVersion!==1||
    !['full_void','full_refund','superseded'].includes(proof.ReversalKind)||minorUnits(proof.EarnedMinor)!==earning.EarnedMinor||
    proof.ActorUserID!==scope.actorUserId||proof.MutationFingerprint!==operation.mutationFingerprint)return reject('Product reversal has no exact immutable sale-mutation proof');
  const date=dateYmd(proof.ReversalDate);
  if(date<earning.BusinessDate||date.slice(0,7)!==earning.BusinessDate.slice(0,7))return reject('Cross-period product reversal requires reviewed carryover policy');
  const prior=await readPostingBySource(tx,scope,key,'reversal');
  if(prior){exactPosting(prior,earning);if(prior.OriginalPostingID!==original.PostingID||prior.ReversalProofID!==proof.ProofID||
    prior.OperationRequestID!==operation.requestId.toLowerCase()||prior.ActorUserID!==scope.actorUserId||prior.PostingDate!==date)return reject('Product reversal replay conflict');
    if(UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE){
      const {readUnifiedProductCreditReversalDraft}=await import('@/lib/reports/unifiedEmployeeProductCreditReversalDraft');
      if(!await readUnifiedProductCreditReversalDraft(tx,scope,original))return reject('Product reversal replay lacks immutable expense source receipt');
    }
    return{kind:'reversal' as const,replayed:true,posting:prior};}
  const {assertProductCreditCanReverseAfterRollover}=await import('./productTargetClaimRolloverService');
  await assertProductCreditCanReverseAfterRollover(tx,scope,original.PostingID);
  const draft=UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE?await import('@/lib/reports/unifiedEmployeeProductCreditReversalDraft'):null;
  const plan=draft?await draft.prepareUnifiedProductCreditReversalDraft(tx,scope,original):null;
  const created=await writePosting(tx,scope,key,earning,{kind:'reversal',postingDate:date,operationRequestId:operation.requestId,originalId:original.PostingID,proofId:proof.ProofID});
  if(draft&&plan)await draft.captureUnifiedProductCreditReversalDraft(tx,scope,original,created,plan);
  return{kind:'reversal' as const,replayed:false,posting:created};
}
