import 'server-only';
import type { Transaction } from 'mssql';
import { sql } from '@/lib/db';
import { lockProductTargetTransaction,postProductTargetCredit } from '@/lib/services/productTargetLedgerService';
import { readProductTargetReleaseState } from './productTargetReleaseServer';
export { PRODUCT_TARGET_CAPTURE_AVAILABLE } from './productTargetReleasePolicy';

export const productTargetCaptureSql = `
IF @@TRANCOUNT = 0 THROW 51331, 'Product target requires checkout transaction', 1;
IF @invType <> N'مبيعات' OR @lineCount < 1 OR @sellerEmpId < 1
  THROW 51332, 'Invalid product target checkout scope', 1;
IF (SELECT COUNT_BIG(*) FROM dbo.Location WITH (HOLDLOCK)
    WHERE LegacyBranchId = @branchId) <> 1
  OR NOT EXISTS (SELECT 1 FROM dbo.Location WITH (HOLDLOCK)
    WHERE LegacyBranchId = @branchId AND TenantId = @tenantId)
  THROW 51333, 'Invalid product target tenant and branch', 1;
IF NOT EXISTS (
  SELECT 1 FROM dbo.TblEmpBranchAssignment a WITH (HOLDLOCK)
  JOIN dbo.TblEmp e WITH (HOLDLOCK) ON e.EmpID = a.EmpID
  JOIN dbo.TblBranch b WITH (HOLDLOCK) ON b.BranchID = a.BranchID
  WHERE a.BranchID = @branchId AND a.EmpID = @sellerEmpId
    AND a.IsActive = 1 AND b.IsActive = 1 AND e.isActive = 1 AND e.TenantId=@tenantId
    AND a.EffectiveFrom <= @businessDate
    AND (a.EffectiveTo IS NULL OR a.EffectiveTo >= @businessDate)
) THROW 51334, 'Seller is not active at the invoice branch', 1;
-- Legacy detail has no branch key. Never consume its rows unless the entire
-- (type, ID) header identity is globally unambiguous while locked.
IF (SELECT COUNT_BIG(*) FROM dbo.TblinvServHead WITH (UPDLOCK,HOLDLOCK)
    WHERE invID = @invId AND invType = @invType) <> 1
  THROW 51335, 'Ambiguous product target invoice identity', 1;
DECLARE @netMinor bigint;
SELECT @netMinor=CONVERT(bigint, GrandTotal * 100)
  FROM dbo.TblinvServHead WITH (UPDLOCK,HOLDLOCK)
 WHERE invID=@invId AND invType=@invType AND BranchID=@branchId
   AND UserID=@operatorUserId AND CONVERT(date,invDate)=@businessDate;
IF @netMinor IS NULL OR @netMinor<0
  THROW 51336, 'Product target invoice does not match checkout', 1;
IF (SELECT COUNT_BIG(*) FROM dbo.TblinvServDetail WITH (HOLDLOCK)
    WHERE invID=@invId AND invType=@invType) <> @lineCount
   OR EXISTS (SELECT 1 FROM dbo.TblinvServDetail WITH (HOLDLOCK)
    WHERE invID=@invId AND invType=@invType AND ISNULL(ProType,N'') <> N'pro')
  THROW 51337, 'Invoice details are not proven product-only', 1;
-- Both sale writers have already stored PPrice/PValue/QTY under the existing
-- SERIALIZABLE checkout transaction. Legacy zero-filled costs are not evidence.
-- Prove every individual line against the unique tenant catalog cost at sale
-- time; repeated products remain separate lines. Any missing/disputed cost
-- makes the *whole invoice* unknown, never a partial profit or zero estimate.
DECLARE @cogsDecimal decimal(38,0), @knownLines bigint, @cogsMinor bigint=NULL;
SELECT @knownLines=COUNT_BIG(CASE WHEN p.matches=1 AND p.catalogCost>0
       AND d.PPrice=p.catalogCost AND d.Qty>0 AND d.PValue=ROUND(d.PPrice*d.Qty,2)
       AND d.PValue>=0 THEN 1 END),
       @cogsDecimal=SUM(CONVERT(decimal(38,0),d.PValue*100))
FROM dbo.TblinvServDetail d WITH (HOLDLOCK)
OUTER APPLY (
 SELECT COUNT_BIG(*) AS matches, MAX(p.PPrice) AS catalogCost
 FROM dbo.TblPro p WITH (HOLDLOCK)
 WHERE p.ProID=d.ProID AND p.TenantId=@tenantId
) p
WHERE d.invID=@invId AND d.invType=@invType;
IF @knownLines=@lineCount AND @cogsDecimal BETWEEN 0 AND 999999999999
  SET @cogsMinor=CONVERT(bigint,@cogsDecimal);
INSERT dbo.ProductTargetEarning
 (TenantID,BranchID,InvType,InvID,SellerEmpID,OperatorUserID,BusinessDate,NetMinor,EarnedMinor,RequestID,ProvenCogsMinor)
VALUES
 (@tenantId,@branchId,@invType,@invId,@sellerEmpId,@operatorUserId,@businessDate,@netMinor,(@netMinor+2)/5,@requestId,@cogsMinor);
`;

export type ProductTargetCapture = {
  tenantId: string; branchId: number; invId: number; invType: string;
  sellerEmpId: number; operatorUserId: number; businessDate: string | Date;
  lineCount: number; requestId: string;
};

// Invoked by an existing checkout transaction only, never a new pool request.
export async function captureProductTargetEarning(tx: Transaction, value: ProductTargetCapture) {
  await new sql.Request(tx)
    .input('tenantId',sql.UniqueIdentifier,value.tenantId)
    .input('branchId',sql.Int,value.branchId)
    .input('invId',sql.Int,value.invId)
    .input('invType',sql.NVarChar(20),value.invType)
    .input('sellerEmpId',sql.Int,value.sellerEmpId)
    .input('operatorUserId',sql.Int,value.operatorUserId)
    .input('businessDate',sql.Date,value.businessDate)
    .input('lineCount',sql.Int,value.lineCount)
    .input('requestId',sql.UniqueIdentifier,value.requestId)
    .query(productTargetCaptureSql);
}

/** Immutable earning and typed employee credit belong to the same checkout
 * transaction. The existing checkout owner controls commit/replay/rollback.
 * Zero-net proven invoice records source only (ledger service returns zero).
 */
export async function captureAndPostProductTarget(tx:Transaction,value:ProductTargetCapture){
  if(value.invType!=='مبيعات')throw new Error('Invalid product checkout invoice type');
  const scope={tenantId:value.tenantId,branchId:value.branchId,actorUserId:value.operatorUserId};
  await lockProductTargetTransaction(tx,scope);
  await captureProductTargetEarning(tx,value);
  return postProductTargetCredit(tx,scope,{invType:value.invType,invId:value.invId,sourceRequestId:value.requestId,sourceVersion:1},value.sellerEmpId);
}
export type PendingProductTarget = { sellerEmpId: number };
export class ProductTargetCaptureError extends Error {
  readonly status=409;
  constructor(public readonly code:'PRODUCT_SELLER_REQUIRED'|'PRODUCT_SELLER_NOT_APPLICABLE'|'PRODUCT_TARGET_SCOPE_INVALID'|'PRODUCT_TARGET_RELEASE_BLOCKED',message:string){super(message);}
}

/** A classified sale must never bypass the explicit seller choice when enabled.
 * The proof uses the same transaction and persisted invoice lines, not client
 * categories or an employee selected for service commission.
 */
export async function assertProductSellerSelection(tx: Transaction,input:{
  tenantId:string;branchId:number;operatorUserId:number;businessDate:string|Date;invID:number;invType:string;lineCount:number;
  sellerEmpId?:number;requireSeller?:boolean;
}):Promise<boolean>{
  const r=await new sql.Request(tx)
    .input('tenantId',sql.UniqueIdentifier,input.tenantId)
    .input('branchId',sql.Int,input.branchId)
    .input('operatorUserId',sql.Int,input.operatorUserId)
    .input('businessDate',sql.Date,input.businessDate)
    .input('invId',sql.Int,input.invID)
    .input('invType',sql.NVarChar(20),input.invType)
    .input('lineCount',sql.Int,input.lineCount)
    .query<{productOnly:number}>(`
      IF @@TRANCOUNT=0 THROW 51331,'Product seller proof requires checkout transaction',1;
      IF (SELECT COUNT_BIG(*) FROM dbo.Location WITH (HOLDLOCK) WHERE LegacyBranchId=@branchId)<>1
         OR NOT EXISTS(SELECT 1 FROM dbo.Location WITH (HOLDLOCK) WHERE LegacyBranchId=@branchId AND TenantId=@tenantId)
         OR (SELECT COUNT_BIG(*) FROM dbo.TblinvServHead WITH (HOLDLOCK) WHERE invID=@invId AND invType=@invType)<>1
         OR NOT EXISTS(SELECT 1 FROM dbo.TblinvServHead WITH (HOLDLOCK) WHERE invID=@invId AND invType=@invType
           AND BranchID=@branchId AND UserID=@operatorUserId AND CONVERT(date,invDate)=@businessDate)
         OR @lineCount<1 OR (SELECT COUNT_BIG(*) FROM dbo.TblinvServDetail WITH (HOLDLOCK) WHERE invID=@invId AND invType=@invType)<>@lineCount
        THROW 51335,'Ambiguous product seller proof',1;
      SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dbo.TblinvServDetail WITH (HOLDLOCK) WHERE invID=@invId AND invType=@invType
        AND ISNULL(ProType,N'')<>N'pro') THEN 1 ELSE 0 END AS productOnly;
    `);
  const productOnly=r.recordset.length===1&&r.recordset[0]?.productOnly===1;
  if(input.requireSeller!==false&&productOnly&&(!Number.isSafeInteger(input.sellerEmpId)||Number(input.sellerEmpId)<1||Number(input.sellerEmpId)>2147483647))
    throw new ProductTargetCaptureError('PRODUCT_SELLER_REQUIRED','Product-only invoice requires an explicit seller');
  if(!productOnly&&input.sellerEmpId!==undefined)
    throw new ProductTargetCaptureError('PRODUCT_SELLER_NOT_APPLICABLE','Product seller requires a proven product-only invoice');
  return productOnly;
}

/** The server verifies exact deployment scope and schema in the sale transaction. */
export async function completeProductTargetCapture(
  tx: Transaction,
  input: {
    productTarget?: PendingProductTarget;
    tenantId?: string;
    idempotency?: { tenantId: string; requestId: string; branchId: number; userId: number } | null;
    branchId: number; userID: number; invDate: string | Date; items: readonly unknown[];
  },
  invoice: { invID: number; invType: string },
) {
  const key = input.idempotency;
  const tenantId=input.tenantId||key?.tenantId;
  if (!tenantId) {
    if(input.productTarget)throw new Error('Product target capture is not available for this checkout');
    return;
  }
  if(key && key.tenantId.toLowerCase()!==tenantId.toLowerCase())throw new Error('Product target tenant scope is not available');
  const release=await readProductTargetReleaseState(()=>new sql.Request(tx),{tenantId,branchId:input.branchId});
  if(release.state==='off'){
    if(input.productTarget)throw new Error('Product target capture is not available for this checkout');
    return;
  }
  if(release.state==='blocked'&&input.productTarget)throw new ProductTargetCaptureError('PRODUCT_TARGET_RELEASE_BLOCKED','Product target release blocked');
  const productOnly=await assertProductSellerSelection(tx,{tenantId,branchId:input.branchId,operatorUserId:input.userID,
    businessDate:input.invDate,invID:invoice.invID,invType:invoice.invType,lineCount:input.items.length,sellerEmpId:input.productTarget?.sellerEmpId,requireSeller:release.state==='ready'});
  if(!productOnly)return;
  if(release.state==='blocked')throw new ProductTargetCaptureError('PRODUCT_TARGET_RELEASE_BLOCKED','Product target release blocked');
  if (!input.productTarget || !key || key.branchId !== input.branchId || key.userId !== input.userID)
    throw new Error('Product target capture requires a scoped idempotent checkout');
  await captureAndPostProductTarget(tx, {
    tenantId: key.tenantId, requestId: key.requestId, invId: invoice.invID, invType: invoice.invType,
    sellerEmpId: input.productTarget.sellerEmpId, operatorUserId: input.userID,
    branchId: input.branchId, businessDate: input.invDate, lineCount: input.items.length,
  });
}
