-- PROPOSED, intentionally outside the automatic deployment migration registry.
-- Run only after an independently approved release, never backfill.
SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF OBJECT_ID(N'dbo.TreasuryDeductionOffsetLink', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TreasuryDeductionOffsetLink (
    LinkId BIGINT IDENTITY PRIMARY KEY,
    TenantId UNIQUEIDENTIFIER NOT NULL, BranchId INT NOT NULL,
    OutCashMoveId INT NOT NULL UNIQUE, InCashMoveId INT NOT NULL UNIQUE,
    DeductionLedgerEntryId INT NOT NULL UNIQUE REFERENCES dbo.TblEmpLedgerEntry(ID),
    CreatedByUserId INT NOT NULL,
    RequestKey UNIQUEIDENTIFIER NOT NULL,
    CommandHash CHAR(64) NOT NULL,
    CONSTRAINT UQ_DeductionOffsetLink_Tenant_Request UNIQUE(TenantId, RequestKey),
    CreatedAtUtc DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT CK_DeductionOffsetLink_Order CHECK (OutCashMoveId < InCashMoveId),
    CONSTRAINT FK_DeductionOffsetLink_Location FOREIGN KEY (TenantId, BranchId) REFERENCES dbo.Location(TenantId, LegacyBranchId),
    CONSTRAINT FK_DeductionOffsetLink_Out FOREIGN KEY (OutCashMoveId) REFERENCES dbo.TblCashMove(ID),
    CONSTRAINT FK_DeductionOffsetLink_In FOREIGN KEY (InCashMoveId) REFERENCES dbo.TblCashMove(ID)
  );
  CREATE TABLE dbo.TreasuryDeductionOffsetLeg (
    CashMoveId INT PRIMARY KEY, LinkId BIGINT NOT NULL REFERENCES dbo.TreasuryDeductionOffsetLink(LinkId),
    Leg NVARCHAR(3) NOT NULL CHECK (Leg IN (N'in',N'out')),
    CONSTRAINT UQ_DeductionOffsetLeg_Link UNIQUE(LinkId, Leg),
    CONSTRAINT FK_DeductionOffsetLeg_CashMove FOREIGN KEY(CashMoveId) REFERENCES dbo.TblCashMove(ID)
  );
END;

EXEC(N'CREATE OR ALTER TRIGGER dbo.TR_DeductionOffsetLink_Validate ON dbo.TreasuryDeductionOffsetLink AFTER INSERT AS
BEGIN
  SET NOCOUNT ON;
  IF EXISTS (
    SELECT 1 FROM inserted l
    LEFT JOIN dbo.TblCashMove expense ON expense.ID=l.OutCashMoveId
    LEFT JOIN dbo.TblCashMove receipt ON receipt.ID=l.InCashMoveId
    WHERE NOT EXISTS (
      SELECT 1
      FROM dbo.TblExpINCat catIn
      JOIN dbo.TblExpINCat catOut ON catOut.ExpINID=expense.ExpINID AND catOut.TenantId=l.TenantId
      JOIN dbo.TblPaymentMethods pm ON pm.PaymentID=expense.PaymentMethodID AND pm.TenantId=l.TenantId
      WHERE catIn.ExpINID=receipt.ExpINID AND catIn.TenantId=l.TenantId AND catIn.CatName=N''معادلة''
        AND catIn.ExpINType=N''ايرادات'' AND catOut.ExpINType=N''مصروفات''
        AND expense.BranchID=l.BranchId AND receipt.BranchID=l.BranchId
        AND expense.invType=N''مصروفات'' AND expense.inOut=N''out'' AND receipt.invType=N''ايرادات'' AND receipt.inOut=N''in''
        AND expense.BusinessDayID=receipt.BusinessDayID AND expense.ShiftMoveID=receipt.ShiftMoveID
        AND expense.invDate=receipt.invDate AND expense.PaymentMethodID=receipt.PaymentMethodID
        AND expense.GrandTolal=receipt.GrandTolal AND receipt.GrandTolal>0
        AND expense.IsReversed=0 AND receipt.IsReversed=0
        AND expense.ReversalOfCashMoveId IS NULL AND receipt.ReversalOfCashMoveId IS NULL
        AND EXISTS (SELECT 1 FROM dbo.TblEmpLedgerEntry pin WHERE pin.ID=l.DeductionLedgerEntryId
          AND pin.CashMoveID=expense.ID AND pin.BranchID=l.BranchId AND pin.EntryReason=N''deduction''
          AND pin.EntryDirection=N''debit'' AND pin.IsVoided=0 AND pin.Amount=expense.GrandTolal
          AND pin.RefType=N''TblCashMove'' AND pin.RefID=expense.ID AND pin.EntryDate=CONVERT(date,expense.invDate))
        AND 1=(SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry ledger
          JOIN dbo.TblEmp e ON e.EmpID=ledger.EmpID AND e.TenantId=l.TenantId
          JOIN dbo.TblExpCatEmpMap m ON m.EmpID=e.EmpID AND m.ExpINID=catOut.ExpINID AND m.IsActive=1 AND m.TxnKind=N''advance''
          WHERE ledger.ID=l.DeductionLedgerEntryId AND ledger.CashMoveID=expense.ID AND ledger.BranchID=l.BranchId
            AND ledger.RefID=expense.ID AND ledger.RefType=N''TblCashMove''
            AND ledger.EntryDate=CONVERT(date,expense.invDate) AND ledger.Amount=expense.GrandTolal
            AND ledger.EntryReason=N''deduction'' AND ledger.EntryDirection=N''debit'' AND ledger.IsVoided=0)
    )
  ) THROW 51020, ''Deduction pair does not have exact live evidence'', 1;
  INSERT dbo.TreasuryDeductionOffsetLeg(CashMoveId,LinkId,Leg)
  SELECT OutCashMoveId,LinkId,N''out'' FROM inserted
  UNION ALL SELECT InCashMoveId,LinkId,N''in'' FROM inserted;
END;');
EXEC(N'CREATE OR ALTER TRIGGER dbo.TR_DeductionOffsetLink_Immutable ON dbo.TreasuryDeductionOffsetLink INSTEAD OF UPDATE,DELETE AS
BEGIN
  THROW 51021, ''A recorded deduction link cannot be changed or deleted'', 1;
END;');
EXEC(N'CREATE OR ALTER TRIGGER dbo.TR_DeductionOffsetLeg_Immutable ON dbo.TreasuryDeductionOffsetLeg INSTEAD OF UPDATE,DELETE AS
BEGIN
  THROW 51021, ''A recorded deduction leg cannot be changed or deleted'', 1;
END;');
COMMIT;
