-- 070 additive evidence schema. Only the approved migration definition owns execution.
-- No existing ledger/cash data changes, history backfill or activation.
SET XACT_ABORT ON;
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;
SET ANSI_PADDING ON;
SET ANSI_WARNINGS ON;
SET CONCAT_NULL_YIELDS_NULL ON;
SET ARITHABORT ON;
SET NUMERIC_ROUNDABORT OFF;
IF @@TRANCOUNT=0 OR XACT_STATE()<>1 THROW 51720,'070 requires an existing driver-owned transaction',1;
-- Reject every schema-scoped declared table/constraint/trigger name, including
-- objects attached to unrelated tables. Table-local indexes cannot collide when
-- these tables are absent. No CREATE OR ALTER may touch a preexisting trigger.
IF EXISTS(SELECT 1 FROM sys.objects o WITH(HOLDLOCK) JOIN sys.schemas s ON s.schema_id=o.schema_id WHERE s.name=N'dbo' AND o.name IN(
  N'CK_EmployeeExpenseAllocationEvent_Amount',
  N'CK_EmployeeExpenseAllocationEvent_Balance',
  N'CK_EmployeeExpenseAllocationEvent_Cash',
  N'CK_EmployeeExpenseAllocationEvent_CreditDebt',
  N'CK_EmployeeExpenseAllocationEvent_IDs',
  N'CK_EmployeeExpenseAllocationEvent_Kind',
  N'CK_EmployeeExpenseAllocationEvent_Month',
  N'CK_EmployeeExpenseAllocationEvent_Reversal',
  N'CK_EmployeeExpenseAllocationEvent_Status',
  N'CK_EmployeeExpenseAllocationEvent_Transfer',
  N'CK_EmployeeExpenseAllocationLine_Amount',
  N'CK_EmployeeExpenseAllocationLine_Kind',
  N'CK_EmployeeExpenseAllocationLine_Original',
  N'CK_EmployeeExpenseAllocationSource_Actor',
  N'CK_EmployeeExpenseAllocationSource_Amount',
  N'CK_EmployeeExpenseAllocationSource_Center',
  N'CK_EmployeeExpenseAllocationSource_Direct',
  N'CK_EmployeeExpenseAllocationSource_IDs',
  N'CK_EmployeeExpenseAllocationSource_InitialDebt',
  N'CK_EmployeeExpenseAllocationSource_Kind',
  N'CK_EmployeeExpenseAllocationSource_Month',
  N'CK_EmployeeExpenseAllocationSource_Origin',
  N'CK_EmployeeExpenseCreditRevisionLine_Amount',
  N'CK_EmployeeExpenseCreditRevision_Actor',
  N'CK_EmployeeExpenseCreditRevision_Amount',
  N'CK_EmployeeExpenseCreditRevision_Scope',
  N'CK_EmployeeExpenseCreditRevision_Type',
  N'CK_EmployeeExpenseCreditRevision_Version',
  N'CK_EmployeeExpenseDeductionLine_Amount',
  N'CK_EmployeeExpenseDeductionLine_Kind',
  N'CK_EmployeeExpenseDeductionRevision_Actor',
  N'CK_EmployeeExpenseDeductionRevision_Amount',
  N'CK_EmployeeExpenseDeductionRevision_Scope',
  N'CK_EmployeeExpenseDeductionRevision_Version',
  N'CK_EmployeeExpenseManualTarget_Amounts',
  N'CK_EmployeeExpenseManualTarget_Scope',
  N'CK_EmployeeExpenseNotice_Scope',
  N'CK_EmployeeExpenseNotice_State',
  N'DF_EmployeeExpenseAllocationEvent_CreatedAt',
  N'DF_EmployeeExpenseAllocationEvent_CreditDebt',
  N'DF_EmployeeExpenseAllocationSource_ActorKind',
  N'DF_EmployeeExpenseAllocationSource_CreatedAt',
  N'DF_EmployeeExpenseAllocationSource_InitialDebt',
  N'DF_EmployeeExpenseCreditRevision_CreatedAt',
  N'DF_EmployeeExpenseDeductionRevision_CreatedAt',
  N'DF_EmployeeExpenseManualTarget_Created',
  N'DF_EmployeeExpenseNotice_Created',
  N'DF_EmployeeExpenseNotice_State',
  N'EmployeeExpenseAllocationEvent',
  N'EmployeeExpenseAllocationEvent_Immutable',
  N'EmployeeExpenseAllocationLine',
  N'EmployeeExpenseAllocationLine_Immutable',
  N'EmployeeExpenseAllocationSource',
  N'EmployeeExpenseAllocationSource_Immutable',
  N'EmployeeExpenseAttendanceNotice',
  N'EmployeeExpenseAttendanceNotice_Immutable',
  N'EmployeeExpenseManualTargetRequest',
  N'EmployeeExpenseManualTargetRequest_Immutable',
  N'EmployeeExpenseOrdinaryCreditRevision',
  N'EmployeeExpenseOrdinaryCreditRevisionLine',
  N'EmployeeExpenseOrdinaryCreditRevisionLine_Immutable',
  N'EmployeeExpenseOrdinaryCreditRevision_Immutable',
  N'EmployeeExpensePayrollDeductionLine',
  N'EmployeeExpensePayrollDeductionLine_Immutable',
  N'EmployeeExpensePayrollDeductionRevision',
  N'EmployeeExpensePayrollDeductionRevision_Immutable',
  N'FK_EmployeeExpenseAllocationEvent_Original',
  N'FK_EmployeeExpenseAllocationLine_Event',
  N'FK_EmployeeExpenseAllocationLine_Original',
  N'FK_EmployeeExpenseAllocationLine_Source',
  N'FK_EmployeeExpenseAllocationSource_Parent',
  N'FK_EmployeeExpenseCreditRevisionLine_Revision',
  N'FK_EmployeeExpenseCreditRevisionLine_Source',
  N'FK_EmployeeExpenseCreditRevision_Previous',
  N'FK_EmployeeExpenseDeductionLine_Original',
  N'FK_EmployeeExpenseDeductionLine_Revision',
  N'FK_EmployeeExpenseDeductionLine_Source',
  N'FK_EmployeeExpenseDeductionRevision_Previous',
  N'FK_EmployeeExpenseManualTarget_Source',
  N'FK_EmployeeExpenseNotice_Revision',
  N'PK_EmployeeExpenseAllocationEvent',
  N'PK_EmployeeExpenseAllocationLine',
  N'PK_EmployeeExpenseAllocationSource',
  N'PK_EmployeeExpenseManualTargetRequest',
  N'UQ_EmployeeExpenseAllocationEvent_LedgerKind',
  N'UQ_EmployeeExpenseAllocationEvent_Request',
  N'UQ_EmployeeExpenseAllocationEvent_Scope',
  N'UQ_EmployeeExpenseAllocationLine_Ordinal',
  N'UQ_EmployeeExpenseAllocationLine_ParentScope',
  N'UQ_EmployeeExpenseAllocationLine_Scope',
  N'UQ_EmployeeExpenseAllocationSource_Ordinal',
  N'UQ_EmployeeExpenseAllocationSource_Scope',
  N'UQ_EmployeeExpenseCreditRevisionLine_Ordinal',
  N'UQ_EmployeeExpenseCreditRevision_Scope',
  N'UQ_EmployeeExpenseCreditRevision_Version',
  N'UQ_EmployeeExpenseDeductionLine_Ordinal',
  N'UQ_EmployeeExpenseDeductionLine_Scope',
  N'UQ_EmployeeExpenseDeductionRevision_Scope',
  N'UQ_EmployeeExpenseDeductionRevision_Version',
  N'UQ_EmployeeExpenseManualTarget_Source',
  N'UQ_EmployeeExpenseNotice_Key'
))
  THROW 51721,'070 evidence objects already exist or partially collide; hold for review',1;
CREATE TABLE dbo.EmployeeExpenseAllocationEvent (
 EventID bigint IDENTITY(1,1) NOT NULL,
 TenantID uniqueidentifier NOT NULL, BranchID int NOT NULL, EmpID int NOT NULL,
 PayrollMonth char(7) NOT NULL, RequestID uniqueidentifier NOT NULL,
 IntentHash binary(32) NOT NULL, Kind nvarchar(32) NOT NULL,
 LedgerEntryID int NOT NULL, CashMoveID int NULL, AmountMinor bigint NOT NULL,
 BalanceBeforeMinor bigint NOT NULL, BalanceAfterMinor bigint NOT NULL,
 SourceStatus nvarchar(40) NOT NULL, UnreconciledCreditDebtMinor bigint NOT NULL CONSTRAINT DF_EmployeeExpenseAllocationEvent_CreditDebt DEFAULT(0), ActorUserID int NOT NULL,
 OriginalEventID bigint NULL, TransferGroupID uniqueidentifier NULL,
 CreatedAt datetime2(3) NOT NULL CONSTRAINT DF_EmployeeExpenseAllocationEvent_CreatedAt DEFAULT SYSUTCDATETIME(),
 CONSTRAINT PK_EmployeeExpenseAllocationEvent PRIMARY KEY (EventID),
 CONSTRAINT UQ_EmployeeExpenseAllocationEvent_Request UNIQUE (TenantID,RequestID),
 CONSTRAINT UQ_EmployeeExpenseAllocationEvent_LedgerKind UNIQUE (TenantID,LedgerEntryID,Kind),
 CONSTRAINT UQ_EmployeeExpenseAllocationEvent_Scope UNIQUE(EventID,TenantID,BranchID,EmpID,PayrollMonth),
 CONSTRAINT CK_EmployeeExpenseAllocationEvent_IDs CHECK (BranchID>0 AND EmpID>0 AND LedgerEntryID>0 AND ActorUserID>0 AND (CashMoveID IS NULL OR CashMoveID>0)),
 CONSTRAINT CK_EmployeeExpenseAllocationEvent_Month CHECK (PayrollMonth LIKE '[0-9][0-9][0-9][0-9]-[0-1][0-9]' AND RIGHT(PayrollMonth,2) BETWEEN '01' AND '12' AND PayrollMonth>='2026-12'),
 CONSTRAINT CK_EmployeeExpenseAllocationEvent_Amount CHECK (AmountMinor BETWEEN 1 AND 9007199254740991 AND BalanceBeforeMinor BETWEEN -9007199254740991 AND 9007199254740991 AND BalanceAfterMinor BETWEEN -9007199254740991 AND 9007199254740991),
 CONSTRAINT CK_EmployeeExpenseAllocationEvent_CreditDebt CHECK(UnreconciledCreditDebtMinor BETWEEN 0 AND 9007199254740991),
 CONSTRAINT CK_EmployeeExpenseAllocationEvent_Status CHECK (SourceStatus IN(N'allocated',N'cost-center-review',N'balance-reconciliation-required',N'unclassified')),
 CONSTRAINT CK_EmployeeExpenseAllocationEvent_Kind CHECK (Kind IN(N'expense',N'expense-reversal',N'payroll-deduction',N'payroll-deduction-reversal',N'transfer-out',N'transfer-in',N'transfer-out-reversal',N'transfer-in-reversal',N'source-reversal')),
 CONSTRAINT CK_EmployeeExpenseAllocationEvent_Balance CHECK (
  (Kind IN(N'expense',N'payroll-deduction',N'transfer-out',N'transfer-in-reversal',N'source-reversal') AND BalanceAfterMinor=BalanceBeforeMinor-AmountMinor)
  OR (Kind IN(N'expense-reversal',N'payroll-deduction-reversal',N'transfer-in',N'transfer-out-reversal') AND BalanceAfterMinor=BalanceBeforeMinor+AmountMinor)
 ),
 CONSTRAINT CK_EmployeeExpenseAllocationEvent_Cash CHECK (
  (Kind IN(N'expense',N'expense-reversal') AND CashMoveID IS NOT NULL)
  OR (Kind IN(N'payroll-deduction',N'payroll-deduction-reversal') AND CashMoveID IS NULL)
  OR Kind=N'source-reversal'
  OR Kind IN(N'transfer-out',N'transfer-in',N'transfer-out-reversal',N'transfer-in-reversal')
 ),
 CONSTRAINT CK_EmployeeExpenseAllocationEvent_Transfer CHECK (
   (Kind IN(N'transfer-out',N'transfer-in',N'transfer-out-reversal',N'transfer-in-reversal') AND TransferGroupID IS NOT NULL)
   OR (Kind NOT IN(N'transfer-out',N'transfer-in',N'transfer-out-reversal',N'transfer-in-reversal') AND TransferGroupID IS NULL)
 ),
 CONSTRAINT CK_EmployeeExpenseAllocationEvent_Reversal CHECK (
   (Kind IN(N'expense-reversal',N'payroll-deduction-reversal',N'transfer-out-reversal',N'transfer-in-reversal') AND OriginalEventID IS NOT NULL)
   OR (Kind NOT IN(N'expense-reversal',N'payroll-deduction-reversal',N'transfer-out-reversal',N'transfer-in-reversal') AND OriginalEventID IS NULL)
 ),
 CONSTRAINT FK_EmployeeExpenseAllocationEvent_Original FOREIGN KEY(OriginalEventID,TenantID,BranchID,EmpID,PayrollMonth) REFERENCES dbo.EmployeeExpenseAllocationEvent(EventID,TenantID,BranchID,EmpID,PayrollMonth)
);
CREATE UNIQUE INDEX UX_EmployeeExpenseAllocationEvent_Cash ON dbo.EmployeeExpenseAllocationEvent(TenantID,CashMoveID) WHERE CashMoveID IS NOT NULL;
CREATE UNIQUE INDEX UX_EmployeeExpenseAllocationEvent_Reversal ON dbo.EmployeeExpenseAllocationEvent(OriginalEventID) WHERE OriginalEventID IS NOT NULL;
CREATE UNIQUE INDEX UX_EmployeeExpenseAllocationEvent_Transfer ON dbo.EmployeeExpenseAllocationEvent(TenantID,TransferGroupID,Kind) WHERE TransferGroupID IS NOT NULL;
CREATE TABLE dbo.EmployeeExpenseAllocationSource (
 SourceSliceID bigint IDENTITY(1,1) NOT NULL,
 TenantID uniqueidentifier NOT NULL, BranchID int NOT NULL, EmpID int NOT NULL, PayrollMonth char(7) NOT NULL,
 CreditLedgerEntryID int NOT NULL, CreditMinor bigint NOT NULL, Ordinal int NOT NULL,
 OriginalSliceMinor bigint NOT NULL, SourceKind nvarchar(32) NOT NULL, CostCenter nvarchar(32) NOT NULL,
 InitialBalanceBeforeMinor bigint NULL,InitialBalanceAfterMinor bigint NULL,InitialDebtAbsorbedMinor bigint NOT NULL CONSTRAINT DF_EmployeeExpenseAllocationSource_InitialDebt DEFAULT(0),
 OriginCreditEntryID int NULL, OriginBranchID int NULL, OriginPayrollMonth char(7) NULL,
 ParentTransferLineID bigint NULL, ActorKind nvarchar(24) NOT NULL CONSTRAINT DF_EmployeeExpenseAllocationSource_ActorKind DEFAULT(N'user'), ActorUserID int NULL,
 CreatedAt datetime2(3) NOT NULL CONSTRAINT DF_EmployeeExpenseAllocationSource_CreatedAt DEFAULT SYSUTCDATETIME(),
 CONSTRAINT PK_EmployeeExpenseAllocationSource PRIMARY KEY(SourceSliceID),
 CONSTRAINT UQ_EmployeeExpenseAllocationSource_Ordinal UNIQUE(TenantID,BranchID,EmpID,PayrollMonth,CreditLedgerEntryID,Ordinal),
 CONSTRAINT UQ_EmployeeExpenseAllocationSource_Scope UNIQUE(SourceSliceID,TenantID,BranchID,EmpID,PayrollMonth),
 CONSTRAINT CK_EmployeeExpenseAllocationSource_IDs CHECK (BranchID>0 AND EmpID>0 AND CreditLedgerEntryID>0 AND Ordinal>0),
 CONSTRAINT CK_EmployeeExpenseAllocationSource_Actor CHECK((ActorKind=N'user' AND ActorUserID IS NOT NULL AND ActorUserID>0) OR(ActorKind=N'payroll-system' AND ActorUserID IS NULL AND SourceKind IN(N'target',N'hourly_wage'))),
 CONSTRAINT CK_EmployeeExpenseAllocationSource_Month CHECK (PayrollMonth LIKE '[0-9][0-9][0-9][0-9]-[0-1][0-9]' AND RIGHT(PayrollMonth,2) BETWEEN '01' AND '12' AND PayrollMonth>='2026-12'),
 CONSTRAINT CK_EmployeeExpenseAllocationSource_Amount CHECK (OriginalSliceMinor>0 AND CreditMinor BETWEEN 1 AND 9007199254740991 AND OriginalSliceMinor<=CreditMinor),
 CONSTRAINT CK_EmployeeExpenseAllocationSource_Kind CHECK (SourceKind IN(N'carryover',N'settlement',N'employee_funding',N'tip',N'product_target',N'hourly_wage',N'monthly_salary',N'target',N'commission',N'bonus')),
 CONSTRAINT CK_EmployeeExpenseAllocationSource_Center CHECK (
  (SourceKind IN(N'carryover',N'settlement') AND CostCenter IN(N'ordinary-payroll',N'retail-product',N'employee-funding',N'tip',N'unknown'))
  OR (SourceKind=N'employee_funding' AND CostCenter=N'employee-funding')
  OR (SourceKind=N'tip' AND CostCenter=N'tip')
  OR (SourceKind=N'product_target' AND CostCenter=N'retail-product')
  OR (SourceKind IN(N'hourly_wage',N'monthly_salary',N'target',N'commission',N'bonus') AND CostCenter=N'ordinary-payroll')
 ),
 CONSTRAINT CK_EmployeeExpenseAllocationSource_InitialDebt CHECK((InitialBalanceBeforeMinor IS NULL AND InitialBalanceAfterMinor IS NULL AND InitialDebtAbsorbedMinor=0)
 OR(InitialBalanceBeforeMinor IS NOT NULL AND InitialBalanceAfterMinor IS NOT NULL AND SourceKind NOT IN(N'carryover',N'settlement')
  AND InitialBalanceBeforeMinor BETWEEN -9007199254740991 AND 9007199254740991 AND InitialBalanceAfterMinor BETWEEN -9007199254740991 AND 9007199254740991
  AND InitialBalanceAfterMinor=InitialBalanceBeforeMinor+OriginalSliceMinor AND InitialDebtAbsorbedMinor=CASE WHEN InitialBalanceBeforeMinor>=0 THEN 0 WHEN -InitialBalanceBeforeMinor>=OriginalSliceMinor THEN OriginalSliceMinor ELSE -InitialBalanceBeforeMinor END)),
 CONSTRAINT CK_EmployeeExpenseAllocationSource_Origin CHECK (
  (CostCenter=N'unknown' AND OriginCreditEntryID IS NULL AND OriginBranchID IS NULL AND OriginPayrollMonth IS NULL)
  OR (CostCenter<>N'unknown' AND OriginCreditEntryID IS NOT NULL AND OriginCreditEntryID>0 AND OriginBranchID IS NOT NULL AND OriginBranchID>0 AND OriginPayrollMonth IS NOT NULL AND OriginPayrollMonth<=PayrollMonth)
 ),
 CONSTRAINT CK_EmployeeExpenseAllocationSource_Direct CHECK (
  SourceKind IN(N'carryover',N'settlement') OR (OriginCreditEntryID=CreditLedgerEntryID AND OriginBranchID=BranchID AND OriginPayrollMonth=PayrollMonth AND ParentTransferLineID IS NULL)
 )
);
CREATE UNIQUE INDEX UX_EmployeeExpenseAllocationSource_Parent ON dbo.EmployeeExpenseAllocationSource(ParentTransferLineID) WHERE ParentTransferLineID IS NOT NULL;
CREATE TABLE dbo.EmployeeExpenseAllocationLine (
 AllocationLineID bigint IDENTITY(1,1) NOT NULL,
 EventID bigint NOT NULL,TenantID uniqueidentifier NOT NULL,BranchID int NOT NULL,EmpID int NOT NULL,PayrollMonth char(7) NOT NULL,
 SourceSliceID bigint NULL,Ordinal int NOT NULL,AmountMinor bigint NOT NULL,LineKind nvarchar(32) NOT NULL,OriginalLineID bigint NULL,
 CONSTRAINT PK_EmployeeExpenseAllocationLine PRIMARY KEY(AllocationLineID),
 CONSTRAINT UQ_EmployeeExpenseAllocationLine_Ordinal UNIQUE(EventID,Ordinal),
 CONSTRAINT UQ_EmployeeExpenseAllocationLine_ParentScope UNIQUE(AllocationLineID,TenantID,EmpID),
 CONSTRAINT UQ_EmployeeExpenseAllocationLine_Scope UNIQUE(AllocationLineID,TenantID,BranchID,EmpID,PayrollMonth),
 CONSTRAINT FK_EmployeeExpenseAllocationLine_Event FOREIGN KEY(EventID,TenantID,BranchID,EmpID,PayrollMonth)
   REFERENCES dbo.EmployeeExpenseAllocationEvent(EventID,TenantID,BranchID,EmpID,PayrollMonth),
 CONSTRAINT FK_EmployeeExpenseAllocationLine_Source FOREIGN KEY(SourceSliceID,TenantID,BranchID,EmpID,PayrollMonth)
   REFERENCES dbo.EmployeeExpenseAllocationSource(SourceSliceID,TenantID,BranchID,EmpID,PayrollMonth),
 CONSTRAINT FK_EmployeeExpenseAllocationLine_Original FOREIGN KEY(OriginalLineID,TenantID,BranchID,EmpID,PayrollMonth) REFERENCES dbo.EmployeeExpenseAllocationLine(AllocationLineID,TenantID,BranchID,EmpID,PayrollMonth),
 CONSTRAINT CK_EmployeeExpenseAllocationLine_Amount CHECK(Ordinal>0 AND AmountMinor BETWEEN 1 AND 9007199254740991),
 CONSTRAINT CK_EmployeeExpenseAllocationLine_Kind CHECK (
   (LineKind IN(N'consume',N'restore',N'reduce',N'introduce',N'retire-absorbed') AND SourceSliceID IS NOT NULL)
   OR (LineKind IN(N'unverified-balance',N'uncovered-debt') AND SourceSliceID IS NULL)
 ),
 CONSTRAINT CK_EmployeeExpenseAllocationLine_Original CHECK ((LineKind=N'restore' AND OriginalLineID IS NOT NULL) OR LineKind<>N'restore')
);
CREATE UNIQUE INDEX UX_EmployeeExpenseAllocationLine_Restore ON dbo.EmployeeExpenseAllocationLine(OriginalLineID) WHERE OriginalLineID IS NOT NULL;
ALTER TABLE dbo.EmployeeExpenseAllocationSource ADD CONSTRAINT FK_EmployeeExpenseAllocationSource_Parent
 FOREIGN KEY(ParentTransferLineID,TenantID,EmpID) REFERENCES dbo.EmployeeExpenseAllocationLine(AllocationLineID,TenantID,EmpID);
-- Cross-row sums, exact receipt amount, paired transfer scope/origin and active
-- availability must also be verified under shared source locks before commit.
-- Checks above are necessary but NOT substitutes for audited ledger/cash proof.
EXEC(N'CREATE OR ALTER TRIGGER dbo.EmployeeExpenseAllocationEvent_Immutable ON dbo.EmployeeExpenseAllocationEvent AFTER UPDATE, DELETE AS BEGIN SET NOCOUNT ON; IF EXISTS(SELECT 1 FROM deleted) THROW 51486, ''Allocation event is immutable'', 1; END');
EXEC(N'CREATE OR ALTER TRIGGER dbo.EmployeeExpenseAllocationSource_Immutable ON dbo.EmployeeExpenseAllocationSource AFTER UPDATE, DELETE AS BEGIN SET NOCOUNT ON; IF EXISTS(SELECT 1 FROM deleted) THROW 51487, ''Allocation source is immutable'', 1; END');
EXEC(N'CREATE OR ALTER TRIGGER dbo.EmployeeExpenseAllocationLine_Immutable ON dbo.EmployeeExpenseAllocationLine AFTER UPDATE, DELETE AS BEGIN SET NOCOUNT ON; IF EXISTS(SELECT 1 FROM deleted) THROW 51488, ''Allocation slice is immutable'', 1; END');

-- Separate lifecycle evidence for existing mutable late-attendance ledger;
-- preserves the original LedgerEntryID and never adds a cash movement.
CREATE TABLE dbo.EmployeeExpensePayrollDeductionRevision(
 RevisionID bigint IDENTITY PRIMARY KEY,TenantID uniqueidentifier NOT NULL,BranchID int NOT NULL,EmpID int NOT NULL,PayrollMonth char(7) NOT NULL,
 AttendanceID int NOT NULL,CaseID int NOT NULL,LedgerEntryID int NOT NULL,RevisionNumber int NOT NULL,PreviousRevisionID bigint NULL,
 BeforeMinor bigint NOT NULL,AfterMinor bigint NOT NULL,BalanceBeforeMinor bigint NOT NULL,BalanceAfterMinor bigint NOT NULL,
 ActorKind nvarchar(24) NOT NULL,ActorUserID int NULL,CreatedAt datetime2(3) NOT NULL CONSTRAINT DF_EmployeeExpenseDeductionRevision_CreatedAt DEFAULT SYSUTCDATETIME(),
 CONSTRAINT UQ_EmployeeExpenseDeductionRevision_Version UNIQUE(TenantID,BranchID,EmpID,PayrollMonth,AttendanceID,RevisionNumber),
 CONSTRAINT UQ_EmployeeExpenseDeductionRevision_Scope UNIQUE(RevisionID,TenantID,BranchID,EmpID,PayrollMonth,AttendanceID),
 CONSTRAINT CK_EmployeeExpenseDeductionRevision_Scope CHECK(BranchID>0 AND EmpID>0 AND AttendanceID>0 AND CaseID>0 AND LedgerEntryID>0 AND RevisionNumber>0 AND PayrollMonth>='2026-12'),
 CONSTRAINT CK_EmployeeExpenseDeductionRevision_Amount CHECK(BeforeMinor BETWEEN 0 AND 9007199254740991 AND AfterMinor BETWEEN 0 AND 9007199254740991
  AND BeforeMinor<>AfterMinor AND BalanceBeforeMinor BETWEEN -9007199254740991 AND 9007199254740991 AND BalanceAfterMinor BETWEEN -9007199254740991 AND 9007199254740991
  AND BalanceAfterMinor=BalanceBeforeMinor+BeforeMinor-AfterMinor),
 CONSTRAINT CK_EmployeeExpenseDeductionRevision_Actor CHECK((ActorKind=N'user' AND ActorUserID IS NOT NULL AND ActorUserID>0) OR (ActorKind=N'attendance-system' AND ActorUserID IS NULL)),
 CONSTRAINT CK_EmployeeExpenseDeductionRevision_Version CHECK((RevisionNumber=1 AND PreviousRevisionID IS NULL AND BeforeMinor=0) OR (RevisionNumber>1 AND PreviousRevisionID IS NOT NULL)),
 CONSTRAINT FK_EmployeeExpenseDeductionRevision_Previous FOREIGN KEY(PreviousRevisionID,TenantID,BranchID,EmpID,PayrollMonth,AttendanceID)
   REFERENCES dbo.EmployeeExpensePayrollDeductionRevision(RevisionID,TenantID,BranchID,EmpID,PayrollMonth,AttendanceID)
);
CREATE UNIQUE INDEX UX_EmployeeExpenseDeductionRevision_Previous ON dbo.EmployeeExpensePayrollDeductionRevision(PreviousRevisionID) WHERE PreviousRevisionID IS NOT NULL;
CREATE TABLE dbo.EmployeeExpensePayrollDeductionLine(
 DeductionLineID bigint IDENTITY PRIMARY KEY,RevisionID bigint NOT NULL,TenantID uniqueidentifier NOT NULL,BranchID int NOT NULL,EmpID int NOT NULL,PayrollMonth char(7) NOT NULL,
 AttendanceID int NOT NULL,SourceSliceID bigint NULL,Ordinal int NOT NULL,AmountMinor bigint NOT NULL,LineKind nvarchar(28) NOT NULL,OriginalLineID bigint NULL,
 CONSTRAINT UQ_EmployeeExpenseDeductionLine_Ordinal UNIQUE(RevisionID,Ordinal),
 CONSTRAINT UQ_EmployeeExpenseDeductionLine_Scope UNIQUE(DeductionLineID,TenantID,BranchID,EmpID,PayrollMonth,AttendanceID),
 CONSTRAINT CK_EmployeeExpenseDeductionLine_Amount CHECK(Ordinal>0 AND AmountMinor BETWEEN 1 AND 9007199254740991),
 CONSTRAINT CK_EmployeeExpenseDeductionLine_Kind CHECK((LineKind=N'reduce' AND SourceSliceID IS NOT NULL AND OriginalLineID IS NULL)
  OR(LineKind=N'restore-reduction' AND SourceSliceID IS NOT NULL AND OriginalLineID IS NOT NULL)
  OR(LineKind=N'uncovered-payroll' AND SourceSliceID IS NULL AND OriginalLineID IS NULL)),
 CONSTRAINT FK_EmployeeExpenseDeductionLine_Revision FOREIGN KEY(RevisionID,TenantID,BranchID,EmpID,PayrollMonth,AttendanceID)
   REFERENCES dbo.EmployeeExpensePayrollDeductionRevision(RevisionID,TenantID,BranchID,EmpID,PayrollMonth,AttendanceID),
 CONSTRAINT FK_EmployeeExpenseDeductionLine_Source FOREIGN KEY(SourceSliceID,TenantID,BranchID,EmpID,PayrollMonth)
   REFERENCES dbo.EmployeeExpenseAllocationSource(SourceSliceID,TenantID,BranchID,EmpID,PayrollMonth),
 CONSTRAINT FK_EmployeeExpenseDeductionLine_Original FOREIGN KEY(OriginalLineID,TenantID,BranchID,EmpID,PayrollMonth,AttendanceID)
   REFERENCES dbo.EmployeeExpensePayrollDeductionLine(DeductionLineID,TenantID,BranchID,EmpID,PayrollMonth,AttendanceID)
);
CREATE UNIQUE INDEX UX_EmployeeExpenseDeductionLine_Restore ON dbo.EmployeeExpensePayrollDeductionLine(OriginalLineID) WHERE OriginalLineID IS NOT NULL;
EXEC(N'CREATE OR ALTER TRIGGER dbo.EmployeeExpensePayrollDeductionRevision_Immutable ON dbo.EmployeeExpensePayrollDeductionRevision AFTER UPDATE, DELETE AS BEGIN SET NOCOUNT ON; IF EXISTS(SELECT 1 FROM deleted) THROW 51520, ''Payroll deduction revision is immutable'', 1; END');
EXEC(N'CREATE OR ALTER TRIGGER dbo.EmployeeExpensePayrollDeductionLine_Immutable ON dbo.EmployeeExpensePayrollDeductionLine AFTER UPDATE, DELETE AS BEGIN SET NOCOUNT ON; IF EXISTS(SELECT 1 FROM deleted) THROW 51521, ''Payroll deduction source line is immutable'', 1; END');


-- Actual typed daily-target/hourly-payroll credits can update/void/delete
-- the same legacy ledger row. Version its source amount without adding money.
CREATE TABLE dbo.EmployeeExpenseOrdinaryCreditRevision(
 RevisionID bigint IDENTITY PRIMARY KEY,TenantID uniqueidentifier NOT NULL,BranchID int NOT NULL,EmpID int NOT NULL,PayrollMonth char(7) NOT NULL,
 LedgerEntryID int NOT NULL,RefType nvarchar(80) NOT NULL,RefID int NOT NULL,SourceKind nvarchar(32) NOT NULL,WorkDate date NOT NULL,VersionNumber int NOT NULL,PreviousRevisionID bigint NULL,
 BeforeMinor bigint NOT NULL,AfterMinor bigint NOT NULL,BalanceBeforeMinor bigint NOT NULL,BalanceAfterMinor bigint NOT NULL,
 ActorKind nvarchar(24) NOT NULL,ActorUserID int NULL,CreatedAt datetime2(3) NOT NULL CONSTRAINT DF_EmployeeExpenseCreditRevision_CreatedAt DEFAULT SYSUTCDATETIME(),
 CONSTRAINT UQ_EmployeeExpenseCreditRevision_Version UNIQUE(TenantID,LedgerEntryID,VersionNumber),
 CONSTRAINT UQ_EmployeeExpenseCreditRevision_Scope UNIQUE(RevisionID,TenantID,BranchID,EmpID,PayrollMonth,LedgerEntryID),
 CONSTRAINT CK_EmployeeExpenseCreditRevision_Scope CHECK(BranchID>0 AND EmpID>0 AND LedgerEntryID>0 AND RefID>0 AND VersionNumber>0 AND PayrollMonth>='2026-12' AND PayrollMonth=CONVERT(char(7),WorkDate,126)),
 CONSTRAINT CK_EmployeeExpenseCreditRevision_Type CHECK((RefType=N'TblEmpDailyTarget' AND SourceKind=N'target') OR(RefType=N'TblEmpDailyPayroll' AND SourceKind=N'hourly_wage')),
 CONSTRAINT CK_EmployeeExpenseCreditRevision_Amount CHECK(BeforeMinor BETWEEN 0 AND 9007199254740991 AND AfterMinor BETWEEN 0 AND 9007199254740991
  AND BeforeMinor<>AfterMinor AND BalanceBeforeMinor BETWEEN -9007199254740991 AND 9007199254740991 AND BalanceAfterMinor BETWEEN -9007199254740991 AND 9007199254740991
  AND BalanceAfterMinor=BalanceBeforeMinor+AfterMinor-BeforeMinor),
 CONSTRAINT CK_EmployeeExpenseCreditRevision_Actor CHECK((ActorKind=N'user' AND ActorUserID IS NOT NULL AND ActorUserID>0) OR(ActorKind=N'payroll-system' AND ActorUserID IS NULL)),
 CONSTRAINT CK_EmployeeExpenseCreditRevision_Version CHECK((VersionNumber=1 AND PreviousRevisionID IS NULL AND BeforeMinor=0) OR(VersionNumber>1 AND PreviousRevisionID IS NOT NULL)),
 CONSTRAINT FK_EmployeeExpenseCreditRevision_Previous FOREIGN KEY(PreviousRevisionID,TenantID,BranchID,EmpID,PayrollMonth,LedgerEntryID)
  REFERENCES dbo.EmployeeExpenseOrdinaryCreditRevision(RevisionID,TenantID,BranchID,EmpID,PayrollMonth,LedgerEntryID)
);
CREATE UNIQUE INDEX UX_EmployeeExpenseCreditRevision_Previous ON dbo.EmployeeExpenseOrdinaryCreditRevision(PreviousRevisionID) WHERE PreviousRevisionID IS NOT NULL;
CREATE TABLE dbo.EmployeeExpenseOrdinaryCreditRevisionLine(
 RevisionLineID bigint IDENTITY PRIMARY KEY,RevisionID bigint NOT NULL,TenantID uniqueidentifier NOT NULL,BranchID int NOT NULL,EmpID int NOT NULL,PayrollMonth char(7) NOT NULL,
 LedgerEntryID int NOT NULL,SourceSliceID bigint NOT NULL,Ordinal int NOT NULL,AmountMinor bigint NOT NULL,LineKind nvarchar(16) NOT NULL,
 CONSTRAINT UQ_EmployeeExpenseCreditRevisionLine_Ordinal UNIQUE(RevisionID,Ordinal),
 CONSTRAINT CK_EmployeeExpenseCreditRevisionLine_Amount CHECK(Ordinal>0 AND AmountMinor BETWEEN 1 AND 9007199254740991 AND LineKind IN(N'issue',N'reduce')),
 CONSTRAINT FK_EmployeeExpenseCreditRevisionLine_Revision FOREIGN KEY(RevisionID,TenantID,BranchID,EmpID,PayrollMonth,LedgerEntryID)
  REFERENCES dbo.EmployeeExpenseOrdinaryCreditRevision(RevisionID,TenantID,BranchID,EmpID,PayrollMonth,LedgerEntryID),
 CONSTRAINT FK_EmployeeExpenseCreditRevisionLine_Source FOREIGN KEY(SourceSliceID,TenantID,BranchID,EmpID,PayrollMonth)
  REFERENCES dbo.EmployeeExpenseAllocationSource(SourceSliceID,TenantID,BranchID,EmpID,PayrollMonth)
);
CREATE UNIQUE INDEX UX_EmployeeExpenseCreditRevisionLine_SourceIssue ON dbo.EmployeeExpenseOrdinaryCreditRevisionLine(SourceSliceID) WHERE LineKind=N'issue';
EXEC(N'CREATE OR ALTER TRIGGER dbo.EmployeeExpenseOrdinaryCreditRevision_Immutable ON dbo.EmployeeExpenseOrdinaryCreditRevision AFTER UPDATE, DELETE AS BEGIN SET NOCOUNT ON; IF EXISTS(SELECT 1 FROM deleted) THROW 51540, ''Ordinary credit revision is immutable'', 1; END');
EXEC(N'CREATE OR ALTER TRIGGER dbo.EmployeeExpenseOrdinaryCreditRevisionLine_Immutable ON dbo.EmployeeExpenseOrdinaryCreditRevisionLine AFTER UPDATE, DELETE AS BEGIN SET NOCOUNT ON; IF EXISTS(SELECT 1 FROM deleted) THROW 51541, ''Ordinary credit revision line is immutable'', 1; END');


CREATE TABLE dbo.EmployeeExpenseAttendanceNotice(
 NoticeID bigint IDENTITY PRIMARY KEY,TenantID uniqueidentifier NOT NULL,BranchID int NOT NULL,EmpID int NOT NULL,
 PayrollMonth char(7) NOT NULL,WorkDate date NOT NULL,AttendanceID int NOT NULL,CaseID int NOT NULL,DeductionRevisionID bigint NULL,
 NoticeKey binary(32) NOT NULL,EventName nvarchar(80) NOT NULL,MessageText nvarchar(2000) NOT NULL,
 ExpectedStatus nvarchar(40) NOT NULL,ExpectedLateMinutes int NOT NULL,ExpectedMinor bigint NULL,
 NoticeState nvarchar(16) NOT NULL CONSTRAINT DF_EmployeeExpenseNotice_State DEFAULT N'pending',
 CreatedAt datetime2(3) NOT NULL CONSTRAINT DF_EmployeeExpenseNotice_Created DEFAULT SYSUTCDATETIME(),
 ClaimedAt datetime2(3) NULL,CompletedAt datetime2(3) NULL,
 CONSTRAINT UQ_EmployeeExpenseNotice_Key UNIQUE(TenantID,NoticeKey),
 CONSTRAINT CK_EmployeeExpenseNotice_Scope CHECK(BranchID>0 AND EmpID>0 AND AttendanceID>0 AND CaseID>0 AND PayrollMonth>='2026-12' AND PayrollMonth=CONVERT(char(7),WorkDate,126)),
 CONSTRAINT CK_EmployeeExpenseNotice_State CHECK(NoticeState IN(N'pending',N'claimed',N'sent',N'skipped',N'uncertain')),
 CONSTRAINT FK_EmployeeExpenseNotice_Revision FOREIGN KEY(DeductionRevisionID,TenantID,BranchID,EmpID,PayrollMonth,AttendanceID)
 REFERENCES dbo.EmployeeExpensePayrollDeductionRevision(RevisionID,TenantID,BranchID,EmpID,PayrollMonth,AttendanceID)
);
CREATE INDEX IX_EmployeeExpenseNotice_Pending ON dbo.EmployeeExpenseAttendanceNotice(BranchID,WorkDate,NoticeState,NoticeID);
EXEC(N'CREATE OR ALTER TRIGGER dbo.EmployeeExpenseAttendanceNotice_Immutable ON dbo.EmployeeExpenseAttendanceNotice AFTER UPDATE,DELETE AS
BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.NoticeID=d.NoticeID WHERE i.NoticeID IS NULL)
  THROW 51680,''Attendance notice is immutable'',1;
 IF UPDATE(TenantID) OR UPDATE(BranchID) OR UPDATE(EmpID) OR UPDATE(PayrollMonth) OR UPDATE(WorkDate) OR UPDATE(AttendanceID) OR UPDATE(CaseID) OR UPDATE(DeductionRevisionID) OR UPDATE(NoticeKey) OR UPDATE(EventName) OR UPDATE(MessageText) OR UPDATE(ExpectedStatus) OR UPDATE(ExpectedLateMinutes) OR UPDATE(ExpectedMinor) OR UPDATE(CreatedAt)
  THROW 51681,''Attendance notice identity is immutable'',1;
 IF EXISTS(SELECT 1 FROM deleted d JOIN inserted i ON i.NoticeID=d.NoticeID WHERE NOT((d.NoticeState=N''pending'' AND i.NoticeState IN(N''claimed'',N''skipped'')) OR(d.NoticeState=N''claimed'' AND i.NoticeState IN(N''sent'',N''skipped'',N''uncertain''))))
  THROW 51682,''Invalid attendance notice transition'',1;
END');


CREATE TABLE dbo.EmployeeExpenseManualTargetRequest(
 TenantID uniqueidentifier NOT NULL,BranchID int NOT NULL,EmpID int NOT NULL,PayrollMonth char(7) NOT NULL,WorkDate date NOT NULL,
 RequestKey nvarchar(80) NOT NULL,IntentHash binary(32) NOT NULL,LedgerEntryID int NOT NULL,SourceSliceID bigint NOT NULL,
 AmountMinor bigint NOT NULL,PreviousDayMinor bigint NOT NULL,PreviousMonthMinor bigint NOT NULL,ActorUserID int NOT NULL,
 CreatedAt datetime2(3) NOT NULL CONSTRAINT DF_EmployeeExpenseManualTarget_Created DEFAULT SYSUTCDATETIME(),
 CONSTRAINT PK_EmployeeExpenseManualTargetRequest PRIMARY KEY(TenantID,BranchID,RequestKey),
 CONSTRAINT UQ_EmployeeExpenseManualTarget_Source UNIQUE(TenantID,SourceSliceID),
 CONSTRAINT CK_EmployeeExpenseManualTarget_Scope CHECK(BranchID>0 AND EmpID>0 AND LedgerEntryID>0 AND SourceSliceID>0 AND ActorUserID>0 AND PayrollMonth>='2026-12' AND PayrollMonth=CONVERT(char(7),WorkDate,126)),
 CONSTRAINT CK_EmployeeExpenseManualTarget_Amounts CHECK(AmountMinor BETWEEN 1 AND 9007199254740991 AND PreviousDayMinor BETWEEN 0 AND 9007199254740991 AND PreviousMonthMinor BETWEEN 0 AND 9007199254740991),
 CONSTRAINT FK_EmployeeExpenseManualTarget_Source FOREIGN KEY(SourceSliceID,TenantID,BranchID,EmpID,PayrollMonth) REFERENCES dbo.EmployeeExpenseAllocationSource(SourceSliceID,TenantID,BranchID,EmpID,PayrollMonth)
);
EXEC(N'CREATE OR ALTER TRIGGER dbo.EmployeeExpenseManualTargetRequest_Immutable ON dbo.EmployeeExpenseManualTargetRequest AFTER UPDATE,DELETE AS BEGIN SET NOCOUNT ON; IF EXISTS(SELECT 1 FROM deleted) THROW 51685,''Manual target request is immutable'',1; END');

-- Transaction committed only after exact catalog proof by 070 migration definition.
