-- Effective-dated management fee for the partner settlement.
--
-- The fee used to be a constant in src/lib/reports/monthlyFinancialEquations.ts (5%, and 10% from
-- December 2026, chosen by year*12+month). It is a commercial term that changes by agreement, not by
-- a deploy, so it gets a table. A branch may carry its own row; a row with BranchID NULL applies to
-- every branch that has none. The newest row that covers the report date wins.
--
-- Nothing is seeded: with no rows the resolver falls back to the old rule, so applying this
-- migration changes no number.

SET NOCOUNT ON;
SET XACT_ABORT ON;
IF OBJECT_ID(N'dbo.TblBranchPartnerManagementFee', N'U') IS NULL
BEGIN
  BEGIN TRANSACTION;
  CREATE TABLE dbo.TblBranchPartnerManagementFee (
    ManagementFeeID   INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TblBranchPartnerManagementFee PRIMARY KEY,
    BranchID          INT NULL,
    FeePercent        DECIMAL(9,6) NOT NULL,
    EffectiveFrom     DATE NOT NULL,
    EffectiveTo       DATE NULL,
    Notes             NVARCHAR(250) NULL,
    CreatedByUserID   INT NULL,
    UpdatedByUserID   INT NULL,
    CreatedAt         DATETIME2(0) NOT NULL CONSTRAINT DF_TblBranchPartnerManagementFee_CreatedAt DEFAULT SYSUTCDATETIME(),
    UpdatedAt         DATETIME2(0) NOT NULL CONSTRAINT DF_TblBranchPartnerManagementFee_UpdatedAt DEFAULT SYSUTCDATETIME(),
    CONSTRAINT CK_TblBranchPartnerManagementFee_Percent CHECK (FeePercent >= 0 AND FeePercent <= 100),
    CONSTRAINT CK_TblBranchPartnerManagementFee_Dates CHECK (EffectiveTo IS NULL OR EffectiveTo >= EffectiveFrom)
  );

  CREATE INDEX IX_TblBranchPartnerManagementFee_Lookup
    ON dbo.TblBranchPartnerManagementFee (BranchID, EffectiveFrom, EffectiveTo);
  COMMIT TRANSACTION;
END;
GO
