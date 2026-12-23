import 'server-only';
import type { Transaction } from 'mssql';
import { getPool,sql } from '@/lib/db';
import { HISTORICAL_HIGHLIGHTS_CORRECTION, HistoricalTypeError, historicalFingerprint, type HistoricalTypeScope, type HistoricalTypeState } from './historicalHighlightsTypeCorrection';
export async function historicalTypeReplay(scope:HistoricalTypeScope,requestId:string,expectedFingerprint:string){
  const db=await getPool();
  const r=await db.request().input('id',sql.UniqueIdentifier,requestId).input('tenant',sql.UniqueIdentifier,scope.tenantId).input('branch',sql.Int,scope.branchId).input('actor',sql.Int,scope.actorUserId).query(`
    SELECT TenantId,BranchId,ActorUserId,InvoiceType,InvoiceId,DetailId,ProductId,BeforeFingerprint,AfterFingerprint,CorrectedType
    FROM dbo.TblHistoricalInvoiceTypeCorrection WHERE RequestId=@id AND TenantId=@tenant AND BranchId=@branch AND ActorUserId=@actor
  `);
  const e=r.recordset[0];
  if(!e)return null;
  const c=HISTORICAL_HIGHLIGHTS_CORRECTION;
  if(String(e.TenantId).toLowerCase()!==scope.tenantId.toLowerCase()||Number(e.BranchId)!==scope.branchId||
    Number(e.ActorUserId)!==scope.actorUserId||e.BeforeFingerprint!==expectedFingerprint||
    Number(e.InvoiceId)!==c.invoiceId||Number(e.DetailId)!==c.detailId||Number(e.ProductId)!==c.productId||e.CorrectedType!==c.newType)
    throw new HistoricalTypeError('معرف طلب التصحيح غير مطابق للدليل');
  return {alreadyApplied:true,requestId,invoiceType:e.InvoiceType,invoiceId:c.invoiceId,detailId:c.detailId,afterFingerprint:e.AfterFingerprint};
}
/** Insert in executeAuditedAction.beforeCommit; the same UUID is the global audit RequestID. */
export async function recordHistoricalTypeEvent(tx:Transaction,scope:HistoricalTypeScope,requestId:string,before:HistoricalTypeState,after:HistoricalTypeState):Promise<void>{
  const c=HISTORICAL_HIGHLIGHTS_CORRECTION;
  await new sql.Request(tx).input('request',sql.UniqueIdentifier,requestId).input('tenant',sql.UniqueIdentifier,scope.tenantId)
    .input('branch',sql.Int,scope.branchId).input('actor',sql.Int,scope.actorUserId)
    .input('type',sql.NVarChar(20),before.head.InvoiceType).input('invoice',sql.Int,c.invoiceId)
    .input('detail',sql.Int,c.detailId).input('product',sql.Int,c.productId)
    .input('prior',sql.NVarChar(50),before.target.RecordedLineType??null).input('newType',sql.NVarChar(20),c.newType)
    .input('before',sql.Char(64),historicalFingerprint(before)).input('after',sql.Char(64),historicalFingerprint(after))
    .input('authority',sql.NVarChar(100),c.authority)
    .query(`
      INSERT dbo.TblHistoricalInvoiceTypeCorrection(RequestId,TenantId,BranchId,ActorUserId,InvoiceType,InvoiceId,DetailId,ProductId,
        PriorType,CorrectedType,BeforeFingerprint,AfterFingerprint,Authority)
      VALUES(@request,@tenant,@branch,@actor,@type,@invoice,@detail,@product,@prior,@newType,@before,@after,@authority)
    `);
}
