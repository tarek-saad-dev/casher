-- DRAFT ONLY: not registered, not a production migration.
-- No historical updates. A missing column is expected before reviewed rollout.
SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF OBJECT_ID(N'dbo.TblPro',N'U') IS NULL THROW 51040,'Missing service catalog',1;
IF COL_LENGTH(N'dbo.TblPro',N'BookingRecommendationRank') IS NULL
  ALTER TABLE dbo.TblPro ADD BookingRecommendationRank INT NULL;
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID(N'dbo.TblPro')
  AND name=N'BookingRecommendationRank' AND system_type_id=56 AND max_length=4 AND is_nullable=1 AND is_computed=0)
  THROW 51041,'Unexpected recommendation column',1;
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.TblPro')
  AND name=N'CK_TblPro_BookingRecommendationRank')
  EXEC(N'ALTER TABLE dbo.TblPro WITH CHECK ADD CONSTRAINT CK_TblPro_BookingRecommendationRank CHECK (BookingRecommendationRank IS NULL OR BookingRecommendationRank>0)');
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.TblPro')
  AND name=N'CK_TblPro_BookingRecommendationRank' AND is_disabled=0 AND is_not_trusted=0
  AND UPPER(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(definition,N'[',N''),N']',N''),N'(',N''),N')',N''),N' ',N''))=N'BOOKINGRECOMMENDATIONRANKISNULLORBOOKINGRECOMMENDATIONRANK>0')
  THROW 51042,'Unexpected recommendation constraint',1;
COMMIT TRANSACTION;
