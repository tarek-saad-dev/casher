/*
 Staging-only additive account provenance for new reward commands.
 Existing legacy commands remain NULL; never infer historical ownership.
 Not in automatic migration runner. Explicit reviewed schema approval required.
*/
SET NOCOUNT ON;
SET XACT_ABORT ON;
IF DB_NAME()<>N'last132_agent' OR SUSER_SNAME()<>N'drvo_agent'
  THROW 51968,'CUT CLUB reward account provenance: staging only',1;
IF OBJECT_ID(N'dbo.CutClubRewardCommand',N'U') IS NULL
  THROW 51969,'CUT CLUB reward command foundation missing',1;
BEGIN TRY
  BEGIN TRAN;
  IF COL_LENGTH(N'dbo.CutClubRewardCommand',N'PurchaseAccountId') IS NULL
    ALTER TABLE dbo.CutClubRewardCommand ADD PurchaseAccountId UNIQUEIDENTIFIER NULL;
  IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.CutClubRewardCommand')
    AND name=N'IX_CutClubRewardCommand_AccountInventory')
    EXEC sys.sp_executesql N'CREATE INDEX IX_CutClubRewardCommand_AccountInventory
      ON dbo.CutClubRewardCommand(TenantId,PurchaseAccountId,InventoryId,CustomerId)
      WHERE PurchaseAccountId IS NOT NULL';
  COMMIT TRAN;
END TRY
BEGIN CATCH
  IF @@TRANCOUNT>0 ROLLBACK TRAN;
  THROW;
END CATCH;
