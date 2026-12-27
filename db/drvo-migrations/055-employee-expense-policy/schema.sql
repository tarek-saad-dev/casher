-- Additive sparse policy table. No employee, ledger, treasury, or historical records are modified.
IF OBJECT_ID(N'dbo.TblEmpExpensePolicy',N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TblEmpExpensePolicy (
    TenantId uniqueidentifier NOT NULL,
    EmpID int NOT NULL,
    AllowExpenses bit NOT NULL,
    UpdatedAt datetime2 NOT NULL,
    UpdatedByUserID int NOT NULL,
    CONSTRAINT PK_TblEmpExpensePolicy PRIMARY KEY (TenantId,EmpID)
  );
END;
