-- Read-only release preflight. No DDL/DML, no employee or customer rows.
-- Run after the reviewed additive migrations, with normal scoped deployment tooling.
SET NOCOUNT ON;
DECLARE @RequiredTables table(Name sysname PRIMARY KEY);
INSERT @RequiredTables VALUES(N'TblInvoiceCorrectionEvent'),(N'TblInvoiceCorrectionReplacement'),(N'ProductTargetEarning'),
 (N'ProductTargetLedgerPosting'),(N'ProductTargetEarningReversalProof'),(N'ProductTargetPayoutAllocation'),
 (N'ProductTargetCorrectionLink'),(N'ProductTargetClaimRollover');
DECLARE @RequiredTriggers table(Name sysname PRIMARY KEY);
INSERT @RequiredTriggers VALUES(N'TR_TblInvoiceCorrectionEvent_Immutable'),(N'TR_InvoiceCorrectionReplacement_Immutable'),(N'ProductTargetEarning_Immutable'),
 (N'TR_ProductTargetLedgerPosting_Immutable'),(N'TR_ProductTargetReversalProof_Immutable'),
 (N'TR_ProductTargetAllocation_Immutable'),(N'TR_ProductTargetCorrectionLink_Immutable'),
 (N'TR_ProductClaim_Immutable'),(N'TR_ProductClaim_LedgerImmutable');
SELECT Name AS requiredObject,CASE WHEN OBJECT_ID(N'dbo.'+Name,N'U') IS NOT NULL THEN N'PASS' ELSE N'MISSING' END AS status
FROM @RequiredTables ORDER BY Name;
SELECT Name AS requiredTrigger,CASE WHEN EXISTS(SELECT 1 FROM sys.triggers t WHERE t.name=r.Name AND t.is_disabled=0)
 THEN N'PASS' ELSE N'MISSING_OR_DISABLED' END AS status FROM @RequiredTriggers r ORDER BY Name;
SELECT CASE WHEN COL_LENGTH(N'dbo.ProductTargetEarning',N'ProvenCogsMinor') IS NOT NULL
 AND COL_LENGTH(N'dbo.ProductTargetCorrectionLink',N'EffectiveCogsMinor') IS NOT NULL
 AND COL_LENGTH(N'dbo.ProductTargetClaimRollover',N'CreditPostingID') IS NOT NULL
 AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE name=N'CK_ProductTargetLedgerReasonBinding' AND is_disabled=0 AND is_not_trusted=0)
 AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE name=N'CK_TblEmpLedgerEntry_EntryReason' AND is_disabled=0 AND is_not_trusted=0
   AND definition LIKE N'%product_target%' AND definition LIKE N'%product_target_reversal%')
 THEN N'PASS' ELSE N'REVIEW' END AS sourceLedgerShape;
IF EXISTS(SELECT 1 FROM @RequiredTables WHERE OBJECT_ID(N'dbo.'+Name,N'U') IS NULL)
 OR EXISTS(SELECT 1 FROM @RequiredTriggers r WHERE NOT EXISTS(SELECT 1 FROM sys.triggers t WHERE t.name=r.Name AND t.is_disabled=0))
 OR EXISTS(SELECT 1 FROM sys.foreign_keys fk WHERE OBJECT_NAME(fk.parent_object_id) IN(SELECT Name FROM @RequiredTables) AND (fk.is_disabled=1 OR fk.is_not_trusted=1))
 OR EXISTS(SELECT 1 FROM sys.check_constraints ck WHERE OBJECT_NAME(ck.parent_object_id) IN(SELECT Name FROM @RequiredTables) AND (ck.is_disabled=1 OR ck.is_not_trusted=1))
 OR COL_LENGTH(N'dbo.ProductTargetEarning',N'ProvenCogsMinor') IS NULL
 OR NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE name=N'CK_ProductTargetLedgerReasonBinding' AND is_disabled=0 AND is_not_trusted=0)
 THROW 51590,'Product target release readiness failed',1;
