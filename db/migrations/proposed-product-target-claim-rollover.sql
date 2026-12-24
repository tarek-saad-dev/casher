-- PROPOSED ONLY -- reviewed additive schema; never automatically apply.
SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF OBJECT_ID(N'dbo.ProductTargetLedgerPosting',N'U') IS NULL THROW 51470,'Product target ledger required',1;
IF OBJECT_ID(N'dbo.ProductTargetClaimRolloverSeq',N'SO') IS NULL EXEC(N'CREATE SEQUENCE dbo.ProductTargetClaimRolloverSeq AS int START WITH 1 INCREMENT BY 1 NO CYCLE');
IF OBJECT_ID(N'dbo.ProductTargetClaimRollover',N'U') IS NULL
BEGIN
 CREATE TABLE dbo.ProductTargetClaimRollover(
  MoveID int NOT NULL PRIMARY KEY,TenantID uniqueidentifier NOT NULL,BranchID int NOT NULL,SellerEmpID int NOT NULL,CreditPostingID int NOT NULL,
  SourceMonth nvarchar(7) NOT NULL,DestinationMonth nvarchar(7) NOT NULL,AmountMinor bigint NOT NULL,Kind nvarchar(10) NOT NULL,
  OriginalMoveID int NULL,RequestID uniqueidentifier NOT NULL,ActorUserID int NOT NULL,Reason nvarchar(200) NOT NULL,
  SourceEntryID int NOT NULL,DestinationEntryID int NOT NULL,RecordedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
  CONSTRAINT FK_ProductClaim_Credit FOREIGN KEY(CreditPostingID) REFERENCES dbo.ProductTargetLedgerPosting(PostingID),
  CONSTRAINT FK_ProductClaim_SourceLedger FOREIGN KEY(SourceEntryID) REFERENCES dbo.TblEmpLedgerEntry(ID),
  CONSTRAINT FK_ProductClaim_DestLedger FOREIGN KEY(DestinationEntryID) REFERENCES dbo.TblEmpLedgerEntry(ID),
  CONSTRAINT UQ_ProductClaim_SourceLedger UNIQUE(SourceEntryID),CONSTRAINT UQ_ProductClaim_DestLedger UNIQUE(DestinationEntryID),
  CONSTRAINT UQ_ProductClaim_Request UNIQUE(TenantID,RequestID),
  CONSTRAINT UQ_ProductClaim_Identity UNIQUE(MoveID,TenantID,BranchID,SellerEmpID,CreditPostingID,SourceMonth,DestinationMonth,AmountMinor),
  CONSTRAINT FK_ProductClaim_Original FOREIGN KEY(OriginalMoveID,TenantID,BranchID,SellerEmpID,CreditPostingID,SourceMonth,DestinationMonth,AmountMinor)
   REFERENCES dbo.ProductTargetClaimRollover(MoveID,TenantID,BranchID,SellerEmpID,CreditPostingID,SourceMonth,DestinationMonth,AmountMinor),
  CONSTRAINT CK_ProductClaim_Amount CHECK(AmountMinor>0 AND AmountMinor<=999999999999 AND SourceEntryID<>DestinationEntryID AND SourceMonth<DestinationMonth),
  CONSTRAINT CK_ProductClaim_Kind CHECK((Kind=N'move' AND OriginalMoveID IS NULL) OR (Kind=N'reverse' AND OriginalMoveID IS NOT NULL)));
 CREATE UNIQUE INDEX UX_ProductClaim_Reverse ON dbo.ProductTargetClaimRollover(OriginalMoveID) WHERE OriginalMoveID IS NOT NULL;
 CREATE INDEX IX_ProductClaim_Credit ON dbo.ProductTargetClaimRollover(CreditPostingID,MoveID);
END;
EXEC(N'CREATE OR ALTER TRIGGER dbo.TR_ProductClaim_Immutable ON dbo.ProductTargetClaimRollover AFTER UPDATE,DELETE AS BEGIN SET NOCOUNT ON; THROW 51471,''Product claim rollover is immutable'',1; END');
EXEC(N'CREATE OR ALTER TRIGGER dbo.TR_ProductClaim_LedgerImmutable ON dbo.TblEmpLedgerEntry AFTER UPDATE,DELETE AS BEGIN SET NOCOUNT ON; IF EXISTS(SELECT 1 FROM deleted d JOIN dbo.ProductTargetClaimRollover c ON d.ID=c.SourceEntryID OR d.ID=c.DestinationEntryID) THROW 51472,''Product claim rollover ledger is immutable'',1; END');
COMMIT;
