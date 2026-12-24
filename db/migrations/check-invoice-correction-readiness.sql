-- READ ONLY deployment preflight; never creates or alters any objects.
-- Execute with approved deployment-reader credentials, in the intended database.
SET NOCOUNT ON;
DECLARE @events int=OBJECT_ID(N'dbo.TblInvoiceCorrectionEvent',N'U'),
        @links int=OBJECT_ID(N'dbo.TblInvoiceCorrectionReplacement',N'U');
IF @events IS NULL OR @links IS NULL THROW 51000,N'Invoice correction schema not ready',1;
IF EXISTS(SELECT name FROM (VALUES
(N'CorrectionEventId'),(N'TenantId'),(N'BranchId'),(N'InvoiceId'),(N'InvoiceType'),
(N'OriginalBusinessDayId'),(N'OriginalShiftId'),(N'ActorUserId'),(N'ActorDisplayName'),
(N'OccurredAt'),(N'Disposition'),(N'ReasonCode'),(N'Reason'),(N'BeforeTotal'),(N'AfterTotal'),
(N'OriginalCashTotal'),(N'ResultCashTotal'),(N'ReversalVerified'),(N'OldData'),(N'NewData'),
(N'ReplacementInvoiceId'),(N'ReplacementInvoiceType'),(N'ReplacementBranchId'),(N'SourceAuditId')) required(name)
EXCEPT SELECT name FROM sys.columns WHERE object_id=@events)
THROW 51000,N'Invoice event columns not ready',1;
IF EXISTS(SELECT name FROM (VALUES
(N'CorrectionEventId'),(N'TenantId'),(N'BranchId'),(N'NewInvoiceId'),(N'NewInvoiceType'),
(N'ActorUserId'),(N'LinkedAt'),(N'ReconciledCashTotal'),(N'EvidenceJson')) required(name)
EXCEPT SELECT name FROM sys.columns WHERE object_id=@links)
THROW 51000,N'Invoice replacement columns not ready',1;
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=@events AND name=N'PK_TblInvoiceCorrectionEvent' AND is_unique=1 AND is_disabled=0)
 OR NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=@events AND name=N'UQ_InvoiceCorrectionEvent_Audit' AND is_unique=1 AND is_disabled=0)
 OR NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=@events AND name=N'IX_InvoiceCorrectionEvent_Scope' AND is_disabled=0)
 OR NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=@links AND name=N'PK_InvoiceCorrectionReplacement' AND is_unique=1 AND is_disabled=0)
 OR NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=@links AND name=N'UQ_InvoiceReplacementNew' AND is_unique=1 AND is_disabled=0)
 THROW 51000,N'Invoice correction key indexes not ready',1;
IF NOT EXISTS(SELECT 1 FROM sys.foreign_keys WHERE parent_object_id=@links AND referenced_object_id=@events AND name=N'FK_InvoiceReplacementEvent' AND is_disabled=0 AND is_not_trusted=0)
 THROW 51000,N'Invoice replacement foreign key not ready',1;
IF (SELECT COUNT(*) FROM sys.check_constraints WHERE parent_object_id=@events AND name IN(N'CK_InvoiceCorrectionEvent_Type',N'CK_InvoiceCorrectionEvent_Disposition',N'CK_InvoiceCorrectionEvent_Link') AND is_disabled=0 AND is_not_trusted=0)<>3
 OR NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=@links AND name=N'CK_InvoiceReplacementType' AND is_disabled=0 AND is_not_trusted=0)
 THROW 51000,N'Invoice correction type and disposition constraints not ready',1;
IF NOT EXISTS(SELECT 1 FROM sys.triggers WHERE parent_id=@events AND name=N'TR_TblInvoiceCorrectionEvent_Immutable' AND is_disabled=0 AND is_instead_of_trigger=1)
 OR NOT EXISTS(SELECT 1 FROM sys.triggers WHERE parent_id=@links AND name=N'TR_InvoiceCorrectionReplacement_Immutable' AND is_disabled=0 AND is_instead_of_trigger=1)
 THROW 51000,N'Invoice correction immutability triggers not ready',1;
SELECT N'READINESS_PASS' AS status;
