-- CUT CLUB mystery box: a box is a store item (ItemType MYSTERY_BOX, coins only) and each prize
-- is a TblMysteryBoxReward row (RewardType STORE_ITEM) that points at an ordinary reward with
-- its own counted stock. This creates the prize table only where the old economy script never
-- ran, in the same shape, and adds the index the draw reads. Additive only; re-runnable.
SET NOCOUNT ON;
GO
IF OBJECT_ID(N'dbo.TblMysteryBoxReward',N'U') IS NULL
BEGIN
 CREATE TABLE dbo.TblMysteryBoxReward(
  RewardID INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TblMysteryBoxReward PRIMARY KEY,
  BoxItemID INT NOT NULL,
  SalonID INT NULL,
  RewardType NVARCHAR(50) NOT NULL,
  RewardValue DECIMAL(18,2) NOT NULL,
  RewardItemID INT NULL,
  ProbabilityWeight INT NOT NULL CONSTRAINT DF_MysteryBoxReward_Weight DEFAULT(1),
  NameAr NVARCHAR(100) NOT NULL,
  NameEn NVARCHAR(100) NOT NULL,
  DescriptionAr NVARCHAR(300) NULL,
  DescriptionEn NVARCHAR(300) NULL,
  IsActive BIT NOT NULL CONSTRAINT DF_MysteryBoxReward_Active DEFAULT(1),
  CreatedAt DATETIME NOT NULL CONSTRAINT DF_MysteryBoxReward_Created DEFAULT(GETDATE()),
  UpdatedAt DATETIME NULL,
  CONSTRAINT FK_MysteryBoxReward_BoxItem FOREIGN KEY(BoxItemID) REFERENCES dbo.TblLoyaltyStoreItem(ItemID),
  CONSTRAINT FK_MysteryBoxReward_RewardItem FOREIGN KEY(RewardItemID) REFERENCES dbo.TblLoyaltyStoreItem(ItemID),
  CONSTRAINT CK_MysteryBoxReward_Type CHECK(RewardType IN ('COINS','STORE_ITEM','DISCOUNT','BONUS_POINTS','JACKPOT')),
  CONSTRAINT CK_MysteryBoxReward_Weight CHECK(ProbabilityWeight>0)
 );
END;
GO
-- An existing table must have every column the draw reads; otherwise stop and leave it untouched.
IF COL_LENGTH(N'dbo.TblMysteryBoxReward',N'BoxItemID') IS NULL OR COL_LENGTH(N'dbo.TblMysteryBoxReward',N'RewardItemID') IS NULL
 OR COL_LENGTH(N'dbo.TblMysteryBoxReward',N'ProbabilityWeight') IS NULL OR COL_LENGTH(N'dbo.TblMysteryBoxReward',N'RewardType') IS NULL
 OR COL_LENGTH(N'dbo.TblMysteryBoxReward',N'IsActive') IS NULL OR COL_LENGTH(N'dbo.TblMysteryBoxReward',N'SalonID') IS NULL
 OR COL_LENGTH(N'dbo.TblMysteryBoxReward',N'NameAr') IS NULL OR COL_LENGTH(N'dbo.TblMysteryBoxReward',N'RewardValue') IS NULL
 THROW 51051,N'TblMysteryBoxReward exists without the columns the mystery box needs',1;
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblMysteryBoxReward') AND name=N'IX_MysteryBoxReward_Box_Active')
 CREATE INDEX IX_MysteryBoxReward_Box_Active ON dbo.TblMysteryBoxReward(BoxItemID,IsActive) INCLUDE(RewardItemID,ProbabilityWeight,RewardType,SalonID);
GO
