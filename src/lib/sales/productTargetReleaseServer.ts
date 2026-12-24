import 'server-only';
import type {Request} from 'mssql';
import {sql} from '@/lib/db';
import {productTargetReleaseConfig,type ProductTargetReleaseScope,type ProductTargetReleaseDecision} from './productTargetReleasePolicy';

/** Check actual deployed shape, not migration names or a request-supplied
 * approval. The disposable activation mode requires the isolated fixture
 * database/login AND marker; it can never open a production scope.
 */
export async function productTargetSchemaReady(request:Request,mode:ProductTargetReleaseDecision['mode']):Promise<boolean>{
 const r=await request.input('disposable',sql.Bit,mode==='disposable').query(`
  SELECT CASE WHEN (@disposable=0 OR (DB_NAME()=N'last132_agent' AND SUSER_SNAME()=N'drvo_agent'
    AND OBJECT_ID(N'dbo.ProductTargetReleaseFixtureMarker',N'U') IS NOT NULL))
  AND OBJECT_ID(N'dbo.TblInvoiceCorrectionEvent',N'U') IS NOT NULL
  AND OBJECT_ID(N'dbo.TblInvoiceCorrectionReplacement',N'U') IS NOT NULL
  AND OBJECT_ID(N'dbo.ProductTargetEarning',N'U') IS NOT NULL
  AND OBJECT_ID(N'dbo.ProductTargetLedgerPosting',N'U') IS NOT NULL
  AND OBJECT_ID(N'dbo.ProductTargetEarningReversalProof',N'U') IS NOT NULL
  AND OBJECT_ID(N'dbo.ProductTargetPayoutAllocation',N'U') IS NOT NULL
  AND OBJECT_ID(N'dbo.ProductTargetCorrectionLink',N'U') IS NOT NULL
  AND OBJECT_ID(N'dbo.ProductTargetClaimRollover',N'U') IS NOT NULL
  AND COL_LENGTH(N'dbo.ProductTargetEarning',N'ProvenCogsMinor') IS NOT NULL
  AND COL_LENGTH(N'dbo.ProductTargetCorrectionLink',N'EffectiveCogsMinor') IS NOT NULL
  AND (SELECT COUNT(DISTINCT name) FROM sys.triggers WHERE is_disabled=0 AND name IN(
   N'TR_TblInvoiceCorrectionEvent_Immutable',N'TR_InvoiceCorrectionReplacement_Immutable',N'ProductTargetEarning_Immutable',
   N'TR_ProductTargetLedgerPosting_Immutable',N'TR_ProductTargetReversalProof_Immutable',N'TR_ProductTargetAllocation_Immutable',
   N'TR_ProductTargetCorrectionLink_Immutable',N'TR_ProductClaim_Immutable',N'TR_ProductClaim_LedgerImmutable'))=9
  AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE name=N'CK_ProductTargetLedgerReasonBinding' AND is_disabled=0 AND is_not_trusted=0)
  AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE name=N'CK_TblEmpLedgerEntry_EntryReason' AND is_disabled=0 AND is_not_trusted=0
    AND definition LIKE N'%product_target%' AND definition LIKE N'%product_target_reversal%')
  THEN 1 ELSE 0 END AS ready;
 `);
 return r.recordset[0]?.ready===1;
}
/** A paused/reverted release must never quietly create a new untracked sale
 * once the branch has actually begun recording product earnings. */
export async function productTargetHistoryPresent(request:Request,scope:ProductTargetReleaseScope):Promise<boolean>{
 const r=await request.input('tenant',sql.UniqueIdentifier,scope.tenantId).input('branch',sql.Int,scope.branchId).query(`
 IF OBJECT_ID(N'dbo.ProductTargetEarning',N'U') IS NULL SELECT CAST(0 AS int) AS present;
 ELSE EXEC sp_executesql N'SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.ProductTargetEarning WITH(HOLDLOCK)
  WHERE TenantID=@t AND BranchID=@b) THEN 1 ELSE 0 END AS present;',N'@t uniqueidentifier,@b int',@tenant,@branch;
 `);
 return r.recordset[0]?.present===1;
}
export async function readProductTargetReleaseState(makeRequest:()=>Request,scope:ProductTargetReleaseScope):Promise<ProductTargetReleaseDecision>{
 const config=productTargetReleaseConfig(scope);
 if(config.state==='ready'){
   return await productTargetSchemaReady(makeRequest(),config.mode)?config:{...config,state:'blocked'};
 }
 if(config.state==='off'&&await productTargetHistoryPresent(makeRequest(),scope))return{...config,state:'blocked'};
 return config;
}
