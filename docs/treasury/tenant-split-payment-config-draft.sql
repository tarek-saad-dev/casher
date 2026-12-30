-- DESIGN CANDIDATE ONLY. NOT REGISTERED; DO NOT APPLY TO PRODUCTION.
-- Requires reviewed DRVO-015 master-data tenant migration / composite unique indexes.
-- Intentionally inserts no rows, copies no legacy global settings, reassigns no master data,
-- and changes no historic payment or financial records.
SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF OBJECT_ID(N'dbo.TenantSplitPaymentConfig', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TenantSplitPaymentConfig (
    TenantId uniqueidentifier NOT NULL,
    ClearingPaymentMethodId int NOT NULL,
    ExpenseCategoryId int NOT NULL,
    IncomeCategoryId int NOT NULL,
    CONSTRAINT PK_TenantSplitPaymentConfig PRIMARY KEY(TenantId),
    CONSTRAINT FK_TenantSplitPaymentConfig_Tenant FOREIGN KEY(TenantId) REFERENCES dbo.Tenant(TenantId),
    CONSTRAINT FK_TenantSplitPaymentConfig_Method FOREIGN KEY(TenantId,ClearingPaymentMethodId)
      REFERENCES dbo.TblPaymentMethods(TenantId,PaymentID),
    CONSTRAINT FK_TenantSplitPaymentConfig_Expense FOREIGN KEY(TenantId,ExpenseCategoryId)
      REFERENCES dbo.TblExpINCat(TenantId,ExpINID),
    CONSTRAINT FK_TenantSplitPaymentConfig_Income FOREIGN KEY(TenantId,IncomeCategoryId)
      REFERENCES dbo.TblExpINCat(TenantId,ExpINID),
    CONSTRAINT CK_TenantSplitPaymentConfig_Ids CHECK(ClearingPaymentMethodId>0 AND ExpenseCategoryId>0
      AND IncomeCategoryId>0 AND ExpenseCategoryId<>IncomeCategoryId)
  );
END;
COMMIT TRANSACTION;
