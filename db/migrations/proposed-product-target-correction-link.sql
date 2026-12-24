-- Proposed only; no production apply. Requires reviewed invoice event/source/ledger schemas.
SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF OBJECT_ID(N'dbo.TblInvoiceCorrectionEvent',N'U') IS NULL OR OBJECT_ID(N'dbo.ProductTargetLedgerPosting',N'U') IS NULL
 OR COL_LENGTH(N'dbo.ProductTargetEarning',N'ProvenCogsMinor') IS NULL
 THROW 51500,'Product correction prerequisites not installed',1;
IF OBJECT_ID(N'dbo.ProductTargetCorrectionLink',N'U') IS NULL
BEGIN
 CREATE TABLE dbo.ProductTargetCorrectionLink(
  CorrectionEventId uniqueidentifier NOT NULL PRIMARY KEY,
  TenantID uniqueidentifier NOT NULL, BranchID int NOT NULL, InvType nvarchar(20) NOT NULL, InvID int NOT NULL,
  SourceRequestID uniqueidentifier NOT NULL, RevisionNo int NOT NULL, PriorCorrectionEventId uniqueidentifier NULL,
  Kind nvarchar(30) NOT NULL, EffectiveCogsMinor bigint NULL, MutationFingerprint char(64) NOT NULL,
  ActorUserID int NOT NULL, CreatedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
  CONSTRAINT FK_ProductCorrection_Event FOREIGN KEY(CorrectionEventId) REFERENCES dbo.TblInvoiceCorrectionEvent(CorrectionEventId),
  CONSTRAINT FK_ProductCorrection_Source FOREIGN KEY(TenantID,BranchID,InvType,InvID,SourceRequestID)
     REFERENCES dbo.ProductTargetEarning(TenantID,BranchID,InvType,InvID,RequestID),
  CONSTRAINT FK_ProductCorrection_Prior FOREIGN KEY(PriorCorrectionEventId) REFERENCES dbo.ProductTargetCorrectionLink(CorrectionEventId),
  CONSTRAINT UQ_ProductCorrection_Revision UNIQUE(TenantID,BranchID,InvType,InvID,SourceRequestID,RevisionNo),
  CONSTRAINT CK_ProductCorrection_Revision CHECK((RevisionNo=2 AND PriorCorrectionEventId IS NULL) OR (RevisionNo>2 AND PriorCorrectionEventId IS NOT NULL)),
  CONSTRAINT CK_ProductCorrection_Kind CHECK(Kind IN(N'unchanged_credit',N'superseded',N'full_refund',N'full_void')),
  CONSTRAINT CK_ProductCorrection_Cost CHECK((EffectiveCogsMinor IS NULL OR EffectiveCogsMinor BETWEEN 0 AND 999999999999) AND
     (Kind=N'unchanged_credit' OR EffectiveCogsMinor IS NULL))
 );
END;
EXEC(N'CREATE OR ALTER TRIGGER dbo.TR_ProductTargetCorrectionLink_Immutable ON dbo.ProductTargetCorrectionLink AFTER UPDATE,DELETE AS BEGIN SET NOCOUNT ON; THROW 51501,''Product correction link is immutable'',1; END');
COMMIT TRANSACTION;
