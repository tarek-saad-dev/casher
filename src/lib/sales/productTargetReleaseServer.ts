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
 AND COL_LENGTH(N'dbo.ProductTargetClaimRollover',N'CreditPostingID') IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM (VALUES (N'TblInvoiceCorrectionEvent',N'TR_TblInvoiceCorrectionEvent_Immutable',1),
  (N'TblInvoiceCorrectionReplacement',N'TR_InvoiceCorrectionReplacement_Immutable',1),
  (N'ProductTargetEarning',N'ProductTargetEarning_Immutable',0),
  (N'ProductTargetLedgerPosting',N'TR_ProductTargetLedgerPosting_Immutable',0),
  (N'ProductTargetEarningReversalProof',N'TR_ProductTargetReversalProof_Immutable',0),
  (N'ProductTargetPayoutAllocation',N'TR_ProductTargetAllocation_Immutable',0),
  (N'ProductTargetCorrectionLink',N'TR_ProductTargetCorrectionLink_Immutable',0),
  (N'ProductTargetClaimRollover',N'TR_ProductClaim_Immutable',0),
  (N'TblEmpLedgerEntry',N'TR_ProductClaim_LedgerImmutable',0)) required(tbl,n,ins)
   WHERE NOT EXISTS(SELECT 1 FROM sys.triggers t WHERE t.parent_id=OBJECT_ID(N'dbo.'+required.tbl,N'U') AND t.name=required.n
     AND t.is_disabled=0 AND t.is_instead_of_trigger=required.ins
     AND EXISTS(SELECT 1 FROM sys.trigger_events e WHERE e.object_id=t.object_id AND e.type_desc=N'UPDATE')
     AND EXISTS(SELECT 1 FROM sys.trigger_events e WHERE e.object_id=t.object_id AND e.type_desc=N'DELETE')))
 AND NOT EXISTS(SELECT 1 FROM (VALUES (N'TblInvoiceCorrectionEvent',N'PK_TblInvoiceCorrectionEvent',1),
  (N'TblInvoiceCorrectionEvent',N'UQ_InvoiceCorrectionEvent_Audit',1),
  (N'TblInvoiceCorrectionEvent',N'IX_InvoiceCorrectionEvent_Scope',0),
  (N'TblInvoiceCorrectionReplacement',N'PK_InvoiceCorrectionReplacement',1),
  (N'TblInvoiceCorrectionReplacement',N'UQ_InvoiceReplacementNew',1),
  (N'ProductTargetEarning',N'PK_ProductTargetEarning',1),
  (N'ProductTargetEarning',N'UQ_ProductTargetEarning_Request',1),
  (N'ProductTargetEarning',N'UX_ProductTargetEarning_LedgerSource',1),
  (N'ProductTargetLedgerPosting',N'UQ_ProductTargetPosting_SourceKind',1),
  (N'ProductTargetLedgerPosting',N'UQ_ProductTargetPosting_RequestKind',1),
  (N'ProductTargetLedgerPosting',N'UQ_ProductTargetPosting_Ledger',1),
  (N'ProductTargetLedgerPosting',N'UX_ProductTargetPosting_OriginalReversal',1),
  (N'ProductTargetEarningReversalProof',N'UQ_ProductTargetReversal_Request',1),
  (N'ProductTargetEarningReversalProof',N'UQ_ProductTargetReversal_Original',1),
  (N'ProductTargetPayoutAllocation',N'UQ_ProductTargetAllocation_Identity',1),
  (N'ProductTargetPayoutAllocation',N'UQ_ProductTargetAllocation_Request',1),
  (N'ProductTargetPayoutAllocation',N'UX_ProductTargetAllocation_Reverse',1),
  (N'ProductTargetCorrectionLink',N'UQ_ProductCorrection_Revision',1),
  (N'ProductTargetClaimRollover',N'UQ_ProductClaim_SourceLedger',1),
  (N'ProductTargetClaimRollover',N'UQ_ProductClaim_DestLedger',1),
  (N'ProductTargetClaimRollover',N'UQ_ProductClaim_Request',1),
  (N'ProductTargetClaimRollover',N'UQ_ProductClaim_Identity',1),
  (N'ProductTargetClaimRollover',N'UX_ProductClaim_Reverse',1)) required(tbl,n,uniqueRequired)
   WHERE NOT EXISTS(SELECT 1 FROM sys.indexes i WHERE i.object_id=OBJECT_ID(N'dbo.'+required.tbl,N'U') AND i.name=required.n AND i.is_disabled=0 AND i.is_hypothetical=0 AND i.is_unique=required.uniqueRequired))
 AND EXISTS(SELECT 1 FROM sys.indexes i WHERE i.object_id=OBJECT_ID(N'dbo.ProductTargetEarning',N'U') AND i.is_primary_key=1 AND i.is_disabled=0
  AND (SELECT STRING_AGG(CONVERT(nvarchar(max),c.name),N',') WITHIN GROUP(ORDER BY ic.key_ordinal) FROM sys.index_columns ic JOIN sys.columns c ON c.object_id=ic.object_id AND c.column_id=ic.column_id
       WHERE ic.object_id=i.object_id AND ic.index_id=i.index_id AND ic.key_ordinal>0)=N'TenantID,BranchID,InvType,InvID')
 AND NOT EXISTS(SELECT 1 FROM (VALUES (N'ProductTargetLedgerPosting',N'PostingID'),
  (N'ProductTargetEarningReversalProof',N'ProofID'),
  (N'ProductTargetPayoutAllocation',N'AllocationID'),
  (N'ProductTargetCorrectionLink',N'CorrectionEventId'),
  (N'ProductTargetClaimRollover',N'MoveID')) required(tbl,col)
   WHERE NOT EXISTS(SELECT 1 FROM sys.indexes i JOIN sys.index_columns ic ON ic.object_id=i.object_id AND ic.index_id=i.index_id
     JOIN sys.columns c ON c.object_id=ic.object_id AND c.column_id=ic.column_id
     WHERE i.object_id=OBJECT_ID(N'dbo.'+required.tbl,N'U') AND i.is_primary_key=1 AND i.is_disabled=0 AND ic.key_ordinal=1 AND c.name=required.col
     AND NOT EXISTS(SELECT 1 FROM sys.index_columns ic2 WHERE ic2.object_id=i.object_id AND ic2.index_id=i.index_id AND ic2.key_ordinal>1)))
 AND NOT EXISTS(SELECT 1 FROM (VALUES (N'TblInvoiceCorrectionReplacement',N'FK_InvoiceReplacementEvent',N'TblInvoiceCorrectionEvent'),
  (N'ProductTargetLedgerPosting',N'FK_ProductTargetPosting_Source',N'ProductTargetEarning'),
  (N'ProductTargetLedgerPosting',N'FK_ProductTargetPosting_Ledger',N'TblEmpLedgerEntry'),
  (N'ProductTargetLedgerPosting',N'FK_ProductTargetPosting_Original',N'ProductTargetLedgerPosting'),
  (N'ProductTargetLedgerPosting',N'FK_ProductTargetPosting_Proof',N'ProductTargetEarningReversalProof'),
  (N'ProductTargetEarningReversalProof',N'FK_ProductTargetReversal_Source',N'ProductTargetEarning'),
  (N'ProductTargetEarningReversalProof',N'FK_ProductTargetReversal_Original',N'ProductTargetLedgerPosting'),
  (N'ProductTargetPayoutAllocation',N'FK_ProductTargetAllocation_Posting',N'ProductTargetLedgerPosting'),
  (N'ProductTargetPayoutAllocation',N'FK_ProductTargetAllocation_Payout',N'TblEmpLedgerEntry'),
  (N'ProductTargetPayoutAllocation',N'FK_ProductTargetAllocation_Original',N'ProductTargetPayoutAllocation'),
  (N'ProductTargetCorrectionLink',N'FK_ProductCorrection_Event',N'TblInvoiceCorrectionEvent'),
  (N'ProductTargetCorrectionLink',N'FK_ProductCorrection_Source',N'ProductTargetEarning'),
  (N'ProductTargetCorrectionLink',N'FK_ProductCorrection_Prior',N'ProductTargetCorrectionLink'),
  (N'ProductTargetClaimRollover',N'FK_ProductClaim_Credit',N'ProductTargetLedgerPosting'),
  (N'ProductTargetClaimRollover',N'FK_ProductClaim_SourceLedger',N'TblEmpLedgerEntry'),
  (N'ProductTargetClaimRollover',N'FK_ProductClaim_DestLedger',N'TblEmpLedgerEntry'),
  (N'ProductTargetClaimRollover',N'FK_ProductClaim_Original',N'ProductTargetClaimRollover')) required(tbl,n,refTbl)
   WHERE NOT EXISTS(SELECT 1 FROM sys.foreign_keys f WHERE f.parent_object_id=OBJECT_ID(N'dbo.'+required.tbl,N'U') AND f.name=required.n
      AND f.referenced_object_id=OBJECT_ID(N'dbo.'+required.refTbl,N'U') AND f.is_disabled=0 AND f.is_not_trusted=0))
 AND NOT EXISTS(SELECT 1 FROM (VALUES (N'TblInvoiceCorrectionEvent',N'CK_InvoiceCorrectionEvent_Type'),
  (N'TblInvoiceCorrectionEvent',N'CK_InvoiceCorrectionEvent_Disposition'),
  (N'TblInvoiceCorrectionEvent',N'CK_InvoiceCorrectionEvent_Link'),
  (N'TblInvoiceCorrectionReplacement',N'CK_InvoiceReplacementType'),
  (N'TblEmpLedgerEntry',N'CK_ProductTargetLedgerReasonBinding'),
  (N'TblEmpLedgerEntry',N'CK_TblEmpLedgerEntry_EntryReason'),
  (N'ProductTargetEarning',N'CK_ProductTargetEarning_PositiveIDs'),
  (N'ProductTargetEarning',N'CK_ProductTargetEarning_Amount'),
  (N'ProductTargetEarning',N'CK_ProductTargetEarning_ProvenCogs'),
  (N'ProductTargetLedgerPosting',N'CK_ProductTargetPosting_Version'),
  (N'ProductTargetLedgerPosting',N'CK_ProductTargetPosting_Money'),
  (N'ProductTargetLedgerPosting',N'CK_ProductTargetPosting_Month'),
  (N'ProductTargetLedgerPosting',N'CK_ProductTargetPosting_Kind'),
  (N'ProductTargetEarningReversalProof',N'CK_ProductTargetReversal_Kind'),
  (N'ProductTargetEarningReversalProof',N'CK_ProductTargetReversal_Version'),
  (N'ProductTargetPayoutAllocation',N'CK_ProductTargetAllocation_Amount'),
  (N'ProductTargetPayoutAllocation',N'CK_ProductTargetAllocation_Kind'),
  (N'ProductTargetCorrectionLink',N'CK_ProductCorrection_Revision'),
  (N'ProductTargetCorrectionLink',N'CK_ProductCorrection_Kind'),
  (N'ProductTargetCorrectionLink',N'CK_ProductCorrection_Cost'),
  (N'ProductTargetClaimRollover',N'CK_ProductClaim_Amount'),
  (N'ProductTargetClaimRollover',N'CK_ProductClaim_Kind')) required(tbl,n)
   WHERE NOT EXISTS(SELECT 1 FROM sys.check_constraints c WHERE c.parent_object_id=OBJECT_ID(N'dbo.'+required.tbl,N'U') AND c.name=required.n
      AND c.is_disabled=0 AND c.is_not_trusted=0))
 AND NOT EXISTS(SELECT 1 FROM (VALUES(N'ProductTargetLedgerPostingSeq'),(N'ProductTargetClaimRolloverSeq')) required(n)
   WHERE NOT EXISTS(SELECT 1 FROM sys.sequences s WHERE s.object_id=OBJECT_ID(N'dbo.'+required.n,N'SO') AND s.is_cycling=0 AND s.is_exhausted=0 AND CONVERT(bigint,s.increment)=1))
 AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.TblEmpLedgerEntry',N'U') AND name=N'CK_TblEmpLedgerEntry_EntryReason'
   AND is_disabled=0 AND is_not_trusted=0 AND definition LIKE N'%product_target%' AND definition LIKE N'%product_target_reversal%')
  THEN 1 ELSE 0 END AS ready;
 `);
 return r.recordset[0]?.ready===1;
}
/** A paused/reverted release must never quietly create a new untracked sale
 * once the branch has actually begun recording product earnings. */
export async function productTargetHistoryPresent(request:Request,scope:ProductTargetReleaseScope):Promise<boolean>{
 const r=await request.input('tenant',sql.UniqueIdentifier,scope.tenantId).input('branch',sql.Int,scope.branchId).query(`
 DECLARE @present bit=0;
 IF OBJECT_ID(N'dbo.ProductTargetEarning',N'U') IS NOT NULL
  EXEC sp_executesql N'IF EXISTS(SELECT 1 FROM dbo.ProductTargetEarning WITH(HOLDLOCK) WHERE TenantID=@t AND BranchID=@b) SET @p=1;',N'@t uniqueidentifier,@b int,@p bit OUTPUT',@tenant,@branch,@present OUTPUT;
 IF @present=0 AND OBJECT_ID(N'dbo.ProductTargetLedgerPosting',N'U') IS NOT NULL
  EXEC sp_executesql N'IF EXISTS(SELECT 1 FROM dbo.ProductTargetLedgerPosting WITH(HOLDLOCK) WHERE TenantID=@t AND BranchID=@b) SET @p=1;',N'@t uniqueidentifier,@b int,@p bit OUTPUT',@tenant,@branch,@present OUTPUT;
 IF @present=0 AND OBJECT_ID(N'dbo.ProductTargetPayoutAllocation',N'U') IS NOT NULL
  EXEC sp_executesql N'IF EXISTS(SELECT 1 FROM dbo.ProductTargetPayoutAllocation WITH(HOLDLOCK) WHERE TenantID=@t AND BranchID=@b) SET @p=1;',N'@t uniqueidentifier,@b int,@p bit OUTPUT',@tenant,@branch,@present OUTPUT;
 IF @present=0 AND OBJECT_ID(N'dbo.ProductTargetClaimRollover',N'U') IS NOT NULL
  EXEC sp_executesql N'IF EXISTS(SELECT 1 FROM dbo.ProductTargetClaimRollover WITH(HOLDLOCK) WHERE TenantID=@t AND BranchID=@b) SET @p=1;',N'@t uniqueidentifier,@b int,@p bit OUTPUT',@tenant,@branch,@present OUTPUT;
 SELECT CONVERT(int,@present) AS present;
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
