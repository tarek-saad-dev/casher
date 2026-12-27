IF (SELECT COUNT(*) FROM dbo.TblPro)<>3
 OR NOT EXISTS (SELECT 1 FROM dbo.TblPro WHERE ProID=1 AND SPrice1=300 AND DurationMinutes=40 AND CatID=10 AND BookingRecommendationRank=1)
 OR NOT EXISTS (SELECT 1 FROM dbo.TblPro WHERE ProID=2 AND SPrice1=200 AND DurationMinutes=30 AND CatID=10 AND BookingRecommendationRank IS NULL)
 OR NOT EXISTS (SELECT 1 FROM dbo.TblPro WHERE ProID=3 AND SPrice1=180 AND DurationMinutes=25 AND CatID=20 AND BookingRecommendationRank IS NULL)
 THROW 51043,'Reapplication changed service identity, facts, or existing rank',1;
DECLARE @rank INT=2,@serviceId INT=3,@tenantId UNIQUEIDENTIFIER='11111111-1111-4111-8111-111111111111';
-- Same scoped update shape as the service editor, no actual customer data.
UPDATE dbo.TblPro SET BookingRecommendationRank=@rank WHERE ProID=@serviceId AND TenantId=@tenantId;
IF @@ROWCOUNT<>0 THROW 51044,'Wrong tenant fixture mutated',1;
DECLARE @rejected BIT=0;
BEGIN TRY
 UPDATE dbo.TblPro SET BookingRecommendationRank=0 WHERE ProID=2;
END TRY
BEGIN CATCH
 IF ERROR_NUMBER()=547 SET @rejected=1;
 ELSE THROW;
END CATCH;
IF @rejected=0 THROW 51045,'Invalid rank accepted',1;
UPDATE dbo.TblPro SET BookingRecommendationRank=NULL WHERE ProID=1 AND TenantId=@tenantId;
IF @@ROWCOUNT<>1 OR EXISTS(SELECT 1 FROM dbo.TblPro WHERE BookingRecommendationRank IS NOT NULL)
 THROW 51046,'Clear operation failed',1;
SELECT 'PASS: proposed schema safe reapply; tenant predicate, rank constraint, clear and service facts verified' AS result;
