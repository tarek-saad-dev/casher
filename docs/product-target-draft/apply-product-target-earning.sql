-- Manually reviewed next-stage migration; intentionally outside automated migrations.
-- No live application or history backfill. Recorded amounts are integer piasters.
SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF OBJECT_ID(N'dbo.ProductTargetEarning', N'U') IS NULL
BEGIN
 CREATE TABLE dbo.ProductTargetEarning (
   TenantID uniqueidentifier NOT NULL,
   BranchID int NOT NULL,
   InvType nvarchar(20) NOT NULL,
   InvID int NOT NULL,
   SellerEmpID int NOT NULL,
   OperatorUserID int NOT NULL,
   BusinessDate date NOT NULL,
   NetMinor bigint NOT NULL,
   EarnedMinor bigint NOT NULL,
   ProvenCogsMinor bigint NULL,
   RequestID uniqueidentifier NOT NULL,
   RecordedAt datetime2 NOT NULL CONSTRAINT DF_ProductTargetEarning_RecordedAt DEFAULT SYSUTCDATETIME(),
   CONSTRAINT PK_ProductTargetEarning PRIMARY KEY(TenantID,BranchID,InvType,InvID),
   CONSTRAINT UQ_ProductTargetEarning_Request UNIQUE(TenantID,RequestID),
   CONSTRAINT CK_ProductTargetEarning_PositiveIDs CHECK(BranchID>0 AND InvID>0 AND SellerEmpID>0 AND OperatorUserID>0),
   CONSTRAINT CK_ProductTargetEarning_Amount CHECK(NetMinor BETWEEN 0 AND 9999999999 AND EarnedMinor=(NetMinor+2)/5),
   CONSTRAINT CK_ProductTargetEarning_ProvenCogs CHECK(ProvenCogsMinor IS NULL OR ProvenCogsMinor BETWEEN 0 AND 999999999999)
 );
END;
IF COL_LENGTH(N'dbo.ProductTargetEarning',N'ProvenCogsMinor') IS NULL
  THROW 51338,'Existing product target draft schema requires reviewed upgrade',1;
-- Trigger protects the existing event. Corrections must use a future typed,
-- append-only revision/reversal, not UPDATE or DELETE of the credit.
EXEC(N'CREATE OR ALTER TRIGGER dbo.ProductTargetEarning_Immutable
ON dbo.ProductTargetEarning AFTER UPDATE, DELETE AS
BEGIN
 SET NOCOUNT ON;
 IF EXISTS (SELECT 1 FROM deleted) THROW 51330, ''Product target earnings are immutable'', 1;
END');
COMMIT TRANSACTION;
