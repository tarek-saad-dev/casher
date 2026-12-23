-- CUT CLUB reward purchase receipts: one row per committed website purchase.
-- Additive only. Same shape as the reviewed staging table (reward-command-staging-v2
-- plus account provenance), so staging, where the table already exists, is a no-op.
SET NOCOUNT ON;
GO
IF OBJECT_ID(N'dbo.CutClubRewardCommand',N'U') IS NULL
BEGIN
 CREATE TABLE dbo.CutClubRewardCommand(
  TenantId UNIQUEIDENTIFIER NOT NULL,
  CustomerId INT NOT NULL,
  BranchId INT NOT NULL,
  IdempotencyKey VARCHAR(64) COLLATE Latin1_General_100_BIN2 NOT NULL,
  ItemId INT NOT NULL,
  InventoryId INT NOT NULL,
  CoinsCharged DECIMAL(18,2) NOT NULL,
  BalanceAfter DECIMAL(18,2) NOT NULL,
  VoucherCode VARCHAR(100) COLLATE Latin1_General_100_BIN2 NOT NULL,
  CreatedAtUtc DATETIME2 NOT NULL CONSTRAINT DF_CutClubRewardCommand_Created DEFAULT SYSUTCDATETIME(),
  PurchaseAccountId UNIQUEIDENTIFIER NULL,
  CONSTRAINT PK_CutClubRewardCommand PRIMARY KEY(TenantId,CustomerId,IdempotencyKey),
  CONSTRAINT FK_CutClubRewardCommand_Tenant FOREIGN KEY(TenantId) REFERENCES dbo.Tenant(TenantId),
  CONSTRAINT FK_CutClubRewardCommand_Customer FOREIGN KEY(CustomerId) REFERENCES dbo.TblClient(ClientID),
  CONSTRAINT FK_CutClubRewardCommand_Inventory FOREIGN KEY(InventoryId) REFERENCES dbo.TblClientInventory(InventoryID),
  CONSTRAINT UQ_CutClubRewardCommand_Voucher UNIQUE(VoucherCode),
  CONSTRAINT CK_CutClubRewardCommand_Ids CHECK(CustomerId>0 AND BranchId>0 AND ItemId>0 AND InventoryId>0),
  CONSTRAINT CK_CutClubRewardCommand_Amounts CHECK(CoinsCharged>0 AND BalanceAfter>=0)
 );
END;
GO
IF COL_LENGTH(N'dbo.CutClubRewardCommand',N'PurchaseAccountId') IS NULL
 ALTER TABLE dbo.CutClubRewardCommand ADD PurchaseAccountId UNIQUEIDENTIFIER NULL;
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.CutClubRewardCommand')
  AND name=N'IX_CutClubRewardCommand_AccountInventory')
 CREATE INDEX IX_CutClubRewardCommand_AccountInventory
  ON dbo.CutClubRewardCommand(TenantId,PurchaseAccountId,InventoryId,CustomerId)
  WHERE PurchaseAccountId IS NOT NULL;
GO
