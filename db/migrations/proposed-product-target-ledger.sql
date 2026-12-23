-- PROPOSED ONLY, not registered in production migration manifest.
-- Prerequisite: independently approved immutable dbo.ProductTargetEarning capture.
-- No existing ledger rows are changed. Preserve the existing reason CHECK predicate verbatim.
SET XACT_ABORT ON;
SET NOCOUNT ON;
BEGIN TRY
  BEGIN TRANSACTION;
  IF OBJECT_ID(N'dbo.ProductTargetEarning',N'U') IS NULL
    THROW 51401,'Product target earning capture schema must be reviewed first',1;
  DECLARE @reason nvarchar(max),@trusted bit,@disabled bit;
  SELECT @reason=definition,@trusted=is_not_trusted,@disabled=is_disabled
  FROM sys.check_constraints
  WHERE parent_object_id=OBJECT_ID(N'dbo.TblEmpLedgerEntry') AND name=N'CK_TblEmpLedgerEntry_EntryReason';
  IF @reason IS NULL OR @trusted<>0 OR @disabled<>0
    THROW 51402,'Existing ledger reason constraint is missing or untrusted',1;
  IF CHARINDEX(N'''product_target''',@reason)=0 AND CHARINDEX(N'''product_target_reversal''',@reason)=0
  BEGIN
    ALTER TABLE dbo.TblEmpLedgerEntry DROP CONSTRAINT CK_TblEmpLedgerEntry_EntryReason;
    DECLARE @ddl nvarchar(max)=N'ALTER TABLE dbo.TblEmpLedgerEntry WITH CHECK ADD CONSTRAINT CK_TblEmpLedgerEntry_EntryReason CHECK (('+@reason+N') OR [EntryReason] IN (N''product_target'',N''product_target_reversal''));';
    EXEC sp_executesql @ddl;
  END
  ELSE IF CHARINDEX(N'''product_target''',@reason)=0 OR CHARINDEX(N'''product_target_reversal''',@reason)=0
    THROW 51403,'Partial product target reason schema, review required',1;
  IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.TblEmpLedgerEntry') AND name=N'CK_ProductTargetLedgerReasonBinding')
    ALTER TABLE dbo.TblEmpLedgerEntry WITH CHECK ADD CONSTRAINT CK_ProductTargetLedgerReasonBinding CHECK(
      EntryReason NOT IN (N'product_target',N'product_target_reversal') OR
      (RefType IS NOT NULL AND RefType=N'ProductTargetLedgerPosting' AND RefID IS NOT NULL AND CashMoveID IS NULL AND
       ((EntryReason=N'product_target' AND EntryDirection=N'credit') OR (EntryReason=N'product_target_reversal' AND EntryDirection=N'debit'))));
  IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.ProductTargetEarning') AND name=N'UX_ProductTargetEarning_LedgerSource')
    CREATE UNIQUE INDEX UX_ProductTargetEarning_LedgerSource ON dbo.ProductTargetEarning(TenantID,BranchID,InvType,InvID,RequestID);
  IF OBJECT_ID(N'dbo.ProductTargetLedgerPostingSeq',N'SO') IS NULL
    EXEC(N'CREATE SEQUENCE dbo.ProductTargetLedgerPostingSeq AS int START WITH 1 INCREMENT BY 1 NO CYCLE;');
  IF OBJECT_ID(N'dbo.ProductTargetLedgerPosting',N'U') IS NULL
  BEGIN
    CREATE TABLE dbo.ProductTargetLedgerPosting(
      PostingID int NOT NULL PRIMARY KEY,
      TenantID uniqueidentifier NOT NULL, BranchID int NOT NULL,
      InvType nvarchar(20) NOT NULL, InvID int NOT NULL, SourceRequestID uniqueidentifier NOT NULL,
      SourceVersion int NOT NULL, SellerEmpID int NOT NULL, OperatorUserID int NOT NULL,
      BusinessDate date NOT NULL, PostingDate date NOT NULL, PayrollMonth nvarchar(7) NOT NULL,
      NetMinor bigint NOT NULL, EarnedMinor bigint NOT NULL, Kind nvarchar(10) NOT NULL,
      OriginalPostingID int NULL, ReversalProofID int NULL, LedgerEntryID int NOT NULL,
      OperationRequestID uniqueidentifier NOT NULL, ActorUserID int NOT NULL,
      CreatedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
      CONSTRAINT FK_ProductTargetPosting_Source FOREIGN KEY(TenantID,BranchID,InvType,InvID,SourceRequestID)
        REFERENCES dbo.ProductTargetEarning(TenantID,BranchID,InvType,InvID,RequestID),
      CONSTRAINT FK_ProductTargetPosting_Ledger FOREIGN KEY(LedgerEntryID) REFERENCES dbo.TblEmpLedgerEntry(ID),
      CONSTRAINT FK_ProductTargetPosting_Original FOREIGN KEY(OriginalPostingID) REFERENCES dbo.ProductTargetLedgerPosting(PostingID),
      CONSTRAINT UQ_ProductTargetPosting_SourceKind UNIQUE(TenantID,BranchID,InvType,InvID,SourceRequestID,SourceVersion,Kind),
      CONSTRAINT UQ_ProductTargetPosting_RequestKind UNIQUE(TenantID,OperationRequestID,Kind),
      CONSTRAINT UQ_ProductTargetPosting_Ledger UNIQUE(LedgerEntryID),
      CONSTRAINT CK_ProductTargetPosting_Version CHECK(SourceVersion=1),
      CONSTRAINT CK_ProductTargetPosting_Money CHECK(NetMinor BETWEEN 0 AND 999999999999 AND EarnedMinor>0 AND EarnedMinor=(NetMinor+2)/5),
      CONSTRAINT CK_ProductTargetPosting_Month CHECK(PayrollMonth=CONVERT(nvarchar(7),BusinessDate,126) AND PayrollMonth=CONVERT(nvarchar(7),PostingDate,126) AND PostingDate>=BusinessDate),
      CONSTRAINT CK_ProductTargetPosting_Kind CHECK(
        (Kind=N'credit' AND OriginalPostingID IS NULL AND ReversalProofID IS NULL AND OperationRequestID=SourceRequestID AND PostingDate=BusinessDate) OR
        (Kind=N'reversal' AND OriginalPostingID IS NOT NULL AND ReversalProofID IS NOT NULL AND OperationRequestID<>SourceRequestID))
    );
    CREATE UNIQUE INDEX UX_ProductTargetPosting_OriginalReversal ON dbo.ProductTargetLedgerPosting(OriginalPostingID) WHERE OriginalPostingID IS NOT NULL;
  END;
  -- A future reviewed sale edit/refund/void transaction must persist this immutable
  -- proof BEFORE invoking the reversal port. This draft does NOT implement that
  -- capture path and no existing mutation is enabled by this table.
  IF OBJECT_ID(N'dbo.ProductTargetEarningReversalProof',N'U') IS NULL
  BEGIN
    CREATE TABLE dbo.ProductTargetEarningReversalProof(
      ProofID int IDENTITY(1,1) NOT NULL PRIMARY KEY,
      TenantID uniqueidentifier NOT NULL, BranchID int NOT NULL, InvType nvarchar(20) NOT NULL,
      InvID int NOT NULL, SourceRequestID uniqueidentifier NOT NULL, SourceVersion int NOT NULL,
      OriginalPostingID int NOT NULL, ReversalRequestID uniqueidentifier NOT NULL,
      ReversalKind nvarchar(20) NOT NULL, ReversalBusinessDate date NOT NULL,
      EarnedMinor bigint NOT NULL, ActorUserID int NOT NULL, MutationFingerprint char(64) NOT NULL,
      CreatedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
      CONSTRAINT FK_ProductTargetReversal_Source FOREIGN KEY(TenantID,BranchID,InvType,InvID,SourceRequestID)
        REFERENCES dbo.ProductTargetEarning(TenantID,BranchID,InvType,InvID,RequestID),
      CONSTRAINT FK_ProductTargetReversal_Original FOREIGN KEY(OriginalPostingID) REFERENCES dbo.ProductTargetLedgerPosting(PostingID),
      CONSTRAINT UQ_ProductTargetReversal_Request UNIQUE(TenantID,ReversalRequestID),
      CONSTRAINT UQ_ProductTargetReversal_Original UNIQUE(OriginalPostingID),
      CONSTRAINT CK_ProductTargetReversal_Kind CHECK(ReversalKind IN (N'full_void',N'full_refund',N'superseded')),
      CONSTRAINT CK_ProductTargetReversal_Version CHECK(SourceVersion=1 AND EarnedMinor>0 AND ReversalRequestID<>SourceRequestID)
    );
  END;
  IF NOT EXISTS(SELECT 1 FROM sys.foreign_keys WHERE parent_object_id=OBJECT_ID(N'dbo.ProductTargetLedgerPosting') AND name=N'FK_ProductTargetPosting_Proof')
    ALTER TABLE dbo.ProductTargetLedgerPosting WITH CHECK ADD CONSTRAINT FK_ProductTargetPosting_Proof FOREIGN KEY(ReversalProofID) REFERENCES dbo.ProductTargetEarningReversalProof(ProofID);
  IF OBJECT_ID(N'dbo.ProductTargetPayoutAllocation',N'U') IS NULL
  BEGIN
    CREATE TABLE dbo.ProductTargetPayoutAllocation(
      AllocationID int IDENTITY(1,1) NOT NULL PRIMARY KEY, TenantID uniqueidentifier NOT NULL,
      BranchID int NOT NULL, SellerEmpID int NOT NULL, PayrollMonth nvarchar(7) NOT NULL,
      CreditPostingID int NOT NULL, PayoutLedgerEntryID int NOT NULL, AmountMinor bigint NOT NULL,
      Kind nvarchar(10) NOT NULL, OriginalAllocationID int NULL,
      OperationRequestID uniqueidentifier NOT NULL, ActorUserID int NOT NULL, Reason nvarchar(300) NOT NULL,
      CreatedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
      CONSTRAINT FK_ProductTargetAllocation_Posting FOREIGN KEY(CreditPostingID) REFERENCES dbo.ProductTargetLedgerPosting(PostingID),
      CONSTRAINT FK_ProductTargetAllocation_Payout FOREIGN KEY(PayoutLedgerEntryID) REFERENCES dbo.TblEmpLedgerEntry(ID),
      CONSTRAINT UQ_ProductTargetAllocation_Identity UNIQUE(AllocationID,TenantID,BranchID,SellerEmpID,PayrollMonth,CreditPostingID,PayoutLedgerEntryID,AmountMinor),
      CONSTRAINT FK_ProductTargetAllocation_Original FOREIGN KEY(OriginalAllocationID,TenantID,BranchID,SellerEmpID,PayrollMonth,CreditPostingID,PayoutLedgerEntryID,AmountMinor)
        REFERENCES dbo.ProductTargetPayoutAllocation(AllocationID,TenantID,BranchID,SellerEmpID,PayrollMonth,CreditPostingID,PayoutLedgerEntryID,AmountMinor),
      CONSTRAINT UQ_ProductTargetAllocation_Request UNIQUE(TenantID,OperationRequestID),
      CONSTRAINT CK_ProductTargetAllocation_Amount CHECK(AmountMinor>0 AND AmountMinor<=999999999999),
      CONSTRAINT CK_ProductTargetAllocation_Kind CHECK((Kind=N'allocate' AND OriginalAllocationID IS NULL) OR (Kind=N'reverse' AND OriginalAllocationID IS NOT NULL))
    );
    CREATE UNIQUE INDEX UX_ProductTargetAllocation_Reverse ON dbo.ProductTargetPayoutAllocation(OriginalAllocationID) WHERE OriginalAllocationID IS NOT NULL;
    CREATE INDEX IX_ProductTargetAllocation_Payout ON dbo.ProductTargetPayoutAllocation(PayoutLedgerEntryID,Kind);
    CREATE INDEX IX_ProductTargetAllocation_Credit ON dbo.ProductTargetPayoutAllocation(CreditPostingID,Kind);
  END;
  EXEC(N'CREATE OR ALTER TRIGGER dbo.TR_ProductTargetLedgerPosting_Immutable ON dbo.ProductTargetLedgerPosting AFTER UPDATE, DELETE AS BEGIN SET NOCOUNT ON; THROW 51410, ''Product target posting is immutable'', 1; END;');
  EXEC(N'CREATE OR ALTER TRIGGER dbo.TR_ProductTargetReversalProof_Immutable ON dbo.ProductTargetEarningReversalProof AFTER UPDATE, DELETE AS BEGIN SET NOCOUNT ON; THROW 51411, ''Product target reversal proof is immutable'', 1; END;');
  EXEC(N'CREATE OR ALTER TRIGGER dbo.TR_ProductTargetAllocation_Immutable ON dbo.ProductTargetPayoutAllocation AFTER UPDATE, DELETE AS BEGIN SET NOCOUNT ON; THROW 51412, ''Product target allocation is immutable'', 1; END;');
  COMMIT;
END TRY
BEGIN CATCH
  IF XACT_STATE()<>0 ROLLBACK;
  THROW;
END CATCH;
