-- REVIEW-ONLY SQL. Not a registered migration. Do not execute on production.
-- This does not write existing ledger/cash data. Requires coordinated migration
-- numbering, actual schema review, disposable SQL and approved release plan.
SET XACT_ABORT ON;
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;
SET ANSI_PADDING ON;
SET ANSI_WARNINGS ON;
SET CONCAT_NULL_YIELDS_NULL ON;
SET ARITHABORT ON;
SET NUMERIC_ROUNDABORT OFF;
BEGIN TRANSACTION;
CREATE TABLE dbo.EmployeeExpenseAllocationEvent (
 EventID bigint IDENTITY(1,1) NOT NULL,
 TenantID uniqueidentifier NOT NULL, BranchID int NOT NULL, EmpID int NOT NULL,
 PayrollMonth char(7) NOT NULL, RequestID uniqueidentifier NOT NULL,
 IntentHash binary(32) NOT NULL, Kind nvarchar(32) NOT NULL,
 LedgerEntryID int NOT NULL, CashMoveID int NULL, AmountMinor bigint NOT NULL,
 BalanceBeforeMinor bigint NOT NULL, BalanceAfterMinor bigint NOT NULL,
 SourceStatus nvarchar(40) NOT NULL, ActorUserID int NOT NULL,
 OriginalEventID bigint NULL, TransferGroupID uniqueidentifier NULL,
 CreatedAt datetime2(3) NOT NULL CONSTRAINT DF_EmployeeExpenseAllocationEvent_CreatedAt DEFAULT SYSUTCDATETIME(),
 CONSTRAINT PK_EmployeeExpenseAllocationEvent PRIMARY KEY (EventID),
 CONSTRAINT UQ_EmployeeExpenseAllocationEvent_Request UNIQUE (TenantID,RequestID),
 CONSTRAINT UQ_EmployeeExpenseAllocationEvent_Ledger UNIQUE (TenantID,LedgerEntryID),
 CONSTRAINT UQ_EmployeeExpenseAllocationEvent_Scope UNIQUE(EventID,TenantID,BranchID,EmpID,PayrollMonth),
 CONSTRAINT CK_EmployeeExpenseAllocationEvent_IDs CHECK (BranchID>0 AND EmpID>0 AND LedgerEntryID>0 AND ActorUserID>0 AND (CashMoveID IS NULL OR CashMoveID>0)),
 CONSTRAINT CK_EmployeeExpenseAllocationEvent_Month CHECK (PayrollMonth LIKE '[0-9][0-9][0-9][0-9]-[0-1][0-9]' AND RIGHT(PayrollMonth,2) BETWEEN '01' AND '12' AND PayrollMonth>='2026-12'),
 CONSTRAINT CK_EmployeeExpenseAllocationEvent_Amount CHECK (AmountMinor BETWEEN 1 AND 9007199254740991 AND BalanceBeforeMinor BETWEEN -9007199254740991 AND 9007199254740991 AND BalanceAfterMinor BETWEEN -9007199254740991 AND 9007199254740991),
 CONSTRAINT CK_EmployeeExpenseAllocationEvent_Status CHECK (SourceStatus IN(N'allocated',N'cost-center-review',N'balance-reconciliation-required',N'unclassified')),
 CONSTRAINT CK_EmployeeExpenseAllocationEvent_Kind CHECK (Kind IN(N'expense',N'expense-reversal',N'payroll-deduction',N'payroll-deduction-reversal',N'transfer-out',N'transfer-in',N'transfer-out-reversal',N'transfer-in-reversal',N'source-reversal')),
 CONSTRAINT CK_EmployeeExpenseAllocationEvent_Balance CHECK (
  (Kind IN(N'expense',N'payroll-deduction',N'transfer-out',N'transfer-in-reversal',N'source-reversal') AND BalanceAfterMinor=BalanceBeforeMinor-AmountMinor)
  OR (Kind IN(N'expense-reversal',N'payroll-deduction-reversal',N'transfer-in',N'transfer-out-reversal') AND BalanceAfterMinor=BalanceBeforeMinor+AmountMinor)
 ),
 CONSTRAINT CK_EmployeeExpenseAllocationEvent_Cash CHECK (
  (Kind IN(N'expense',N'expense-reversal') AND CashMoveID IS NOT NULL)
  OR (Kind IN(N'payroll-deduction',N'payroll-deduction-reversal',N'source-reversal') AND CashMoveID IS NULL)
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
 OriginCreditEntryID int NULL, OriginBranchID int NULL, OriginPayrollMonth char(7) NULL,
 ParentTransferLineID bigint NULL, ActorUserID int NOT NULL,
 CreatedAt datetime2(3) NOT NULL CONSTRAINT DF_EmployeeExpenseAllocationSource_CreatedAt DEFAULT SYSUTCDATETIME(),
 CONSTRAINT PK_EmployeeExpenseAllocationSource PRIMARY KEY(SourceSliceID),
 CONSTRAINT UQ_EmployeeExpenseAllocationSource_Ordinal UNIQUE(TenantID,BranchID,EmpID,PayrollMonth,CreditLedgerEntryID,Ordinal),
 CONSTRAINT UQ_EmployeeExpenseAllocationSource_Scope UNIQUE(SourceSliceID,TenantID,BranchID,EmpID,PayrollMonth),
 CONSTRAINT CK_EmployeeExpenseAllocationSource_IDs CHECK (BranchID>0 AND EmpID>0 AND CreditLedgerEntryID>0 AND Ordinal>0 AND ActorUserID>0),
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
   (LineKind IN(N'consume',N'restore',N'reduce') AND SourceSliceID IS NOT NULL)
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
COMMIT TRANSACTION;
