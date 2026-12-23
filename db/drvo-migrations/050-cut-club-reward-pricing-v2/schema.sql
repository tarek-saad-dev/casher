-- CUT CLUB rewards v2: a reward can cost Gems (alone or with Coins), and a
-- purchase records the Gems it spent. Additive only; re-runnable.
-- Gems available = gems earned - SUM(GemsCharged). Tiers keep counting gems earned.
SET NOCOUNT ON;
GO
IF COL_LENGTH(N'dbo.TblLoyaltyStoreItem',N'PriceGems') IS NULL
 ALTER TABLE dbo.TblLoyaltyStoreItem ADD PriceGems INT NOT NULL
  CONSTRAINT DF_StoreItem_PriceGems DEFAULT(0) WITH VALUES;
GO
IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.TblLoyaltyStoreItem') AND name=N'CK_StoreItem_PriceGems')
 ALTER TABLE dbo.TblLoyaltyStoreItem WITH CHECK ADD CONSTRAINT CK_StoreItem_PriceGems CHECK(PriceGems>=0 AND PriceGems<=1000);
GO
IF COL_LENGTH(N'dbo.CutClubRewardCommand',N'GemsCharged') IS NULL
 ALTER TABLE dbo.CutClubRewardCommand ADD GemsCharged INT NOT NULL
  CONSTRAINT DF_CutClubRewardCommand_Gems DEFAULT(0) WITH VALUES;
GO
-- 049 required CoinsCharged>0. A gems-only reward charges 0 coins, so the
-- amounts rule becomes: nothing negative, and at least one currency charged.
IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.CutClubRewardCommand') AND name=N'CK_CutClubRewardCommand_Charged')
BEGIN
 IF EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.CutClubRewardCommand') AND name=N'CK_CutClubRewardCommand_Amounts')
  ALTER TABLE dbo.CutClubRewardCommand DROP CONSTRAINT CK_CutClubRewardCommand_Amounts;
 ALTER TABLE dbo.CutClubRewardCommand WITH CHECK ADD CONSTRAINT CK_CutClubRewardCommand_Charged
  CHECK(CoinsCharged>=0 AND BalanceAfter>=0 AND GemsCharged>=0 AND GemsCharged<=1000 AND (CoinsCharged>0 OR GemsCharged>0));
END;
GO
