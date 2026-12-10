-- MANUAL STAGING ONLY. Never run on last132, never part of deployment.
-- Review the exact current definition and provide its SHA-256, reserved method
-- ID, approved branch(es) and approval reference. Defaults deliberately abort.
-- Requires an independently provisioned tenant-owned method; no data creation.
SET NOCOUNT ON;
SET XACT_ABORT ON;
DECLARE @approvedTriggerHash VARCHAR(64)=NULL;
DECLARE @method INT=NULL;
DECLARE @branchA INT=NULL;
DECLARE @branchB INT=NULL;
DECLARE @approval NVARCHAR(200)=NULL;
DECLARE @tenant UNIQUEIDENTIFIER='413d433e-f36b-1410-8820-009ec495c7e1';
IF DB_NAME()<>N'last132_agent' OR SUSER_SNAME()<>N'drvo_agent'
 THROW 51960,'CUT_CLUB_STAGING_ONLY',1;
IF LEN(ISNULL(@approvedTriggerHash,''))<>64 OR @approvedTriggerHash LIKE '%[^0-9A-Fa-f]%'
 OR @method IS NULL OR @method<=0 OR @branchA IS NULL OR @branchA<=0 OR @branchA=2
 OR (@branchB IS NOT NULL AND (@branchB<=0 OR @branchB=2 OR @branchB=@branchA))
 OR NULLIF(LTRIM(RTRIM(@approval)),N'') IS NULL
 THROW 51961,'CUT_CLUB_REVIEW_APPROVAL_REQUIRED',1;
BEGIN TRY
 BEGIN TRANSACTION;
 IF NOT EXISTS(SELECT 1 FROM dbo.TblPaymentMethods WITH(UPDLOCK,HOLDLOCK)
   WHERE TenantId=@tenant AND PaymentID=@method AND PaymentMethod=N'بدون تحصيل - CUT CLUB')
 OR (SELECT COUNT(*) FROM dbo.TblPaymentMethods WHERE TenantId=@tenant AND PaymentMethod=N'بدون تحصيل - CUT CLUB')<>1
  THROW 51962,'CUT_CLUB_ZERO_METHOD_REQUIRED',1;
 IF NOT EXISTS(SELECT 1 FROM dbo.Location WHERE LegacyBranchId=@branchA AND TenantId=@tenant AND Status=N'active')
 OR (@branchB IS NOT NULL AND NOT EXISTS(SELECT 1 FROM dbo.Location WHERE LegacyBranchId=@branchB AND TenantId=@tenant AND Status=N'active'))
  THROW 51963,'CUT_CLUB_BRANCH_REQUIRED',1;
 DECLARE @def NVARCHAR(MAX)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.InsCashMoveSales'));
 IF @def IS NULL OR CONVERT(VARCHAR(64),HASHBYTES('SHA2_256',@def),2)<>UPPER(@approvedTriggerHash)
 OR NOT EXISTS(SELECT 1 FROM sys.triggers WHERE object_id=OBJECT_ID(N'dbo.InsCashMoveSales') AND parent_id=OBJECT_ID(N'dbo.TblinvServHead') AND is_disabled=0)
  THROW 51964,'CUT_CLUB_TRIGGER_HASH_MISMATCH',1;
 SET @def=REPLACE(@def,NCHAR(13),N'');
 DECLARE @needle NVARCHAR(200)=N'WHERE i.invType = N''مبيعات'''+NCHAR(10);
 IF @def NOT LIKE N'%TreasuryMovementRegistry%' OR @def NOT LIKE N'%i.BranchID IS NOT NULL%'
 OR @def LIKE N'%CUT_CLUB_ZERO_PAYMENT_STAGING_GUARD%'
 OR (LEN(@def)-LEN(REPLACE(@def,@needle,N'')))/LEN(@needle)<>1
  THROW 51965,'CUT_CLUB_TRIGGER_REVIEW_REQUIRED',1;
 DECLARE @branches NVARCHAR(40)=CONVERT(NVARCHAR(12),@branchA)+CASE WHEN @branchB IS NULL THEN N'' ELSE N','+CONVERT(NVARCHAR(12),@branchB) END;
 DECLARE @patch NVARCHAR(MAX)=REPLACE(@needle,NCHAR(10),N'')+N'
    -- CUT_CLUB_ZERO_PAYMENT_STAGING_GUARD
    AND NOT (i.GrandTotal=0 AND i.Payment=0 AND i.PayDue=0 AND i.PayCash=0 AND i.PayVisa=0
      AND i.PaymentMethodID='+CONVERT(NVARCHAR(12),@method)+N' AND i.BranchID IN ('+@branches+N')
      AND EXISTS(SELECT 1 FROM dbo.TblPaymentMethods pm WHERE pm.PaymentID=i.PaymentMethodID
        AND pm.TenantId=CONVERT(uniqueidentifier,N'''+CONVERT(NVARCHAR(36),@tenant)+N''')
        AND pm.PaymentMethod=N''بدون تحصيل - CUT CLUB'')
      AND EXISTS(SELECT 1 FROM dbo.Location loc WHERE loc.LegacyBranchId=i.BranchID
        AND loc.TenantId=CONVERT(uniqueidentifier,N'''+CONVERT(NVARCHAR(36),@tenant)+N''') AND loc.Status=N''active''))'+NCHAR(10);
 SET @def=REPLACE(@def,@needle,@patch);
 IF CHARINDEX(N'CREATE OR ALTER TRIGGER',@def)>0
  SET @def=STUFF(@def,CHARINDEX(N'CREATE OR ALTER TRIGGER',@def),LEN(N'CREATE OR ALTER TRIGGER'),N'ALTER TRIGGER');
 ELSE IF CHARINDEX(N'CREATE TRIGGER',@def)>0
  SET @def=STUFF(@def,CHARINDEX(N'CREATE TRIGGER',@def),LEN(N'CREATE TRIGGER'),N'ALTER TRIGGER');
 ELSE IF CHARINDEX(N'ALTER TRIGGER',@def)=0 THROW 51966,'CUT_CLUB_TRIGGER_REVIEW_REQUIRED',1;
 EXEC sys.sp_executesql @def;
 DECLARE @after NVARCHAR(MAX)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.InsCashMoveSales'));
 IF @after IS NULL OR @after NOT LIKE N'%CUT_CLUB_ZERO_PAYMENT_STAGING_GUARD%'
  THROW 51967,'CUT_CLUB_TRIGGER_VERIFICATION_FAILED',1;
 COMMIT;
 SELECT @method AS PaymentMethodId,CONVERT(VARCHAR(64),HASHBYTES('SHA2_256',@after),2) AS TriggerHash;
END TRY
BEGIN CATCH
 IF XACT_STATE()<>0 ROLLBACK;
 THROW;
END CATCH;
