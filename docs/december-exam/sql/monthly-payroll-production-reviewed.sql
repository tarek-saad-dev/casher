-- Manual, review-only by default. Supply the reviewed payroll SHA-256 to run.
-- Run first with @apply=0. No durable writes in that mode.
SET NOCOUNT ON;
SET XACT_ABORT ON;
DECLARE @approvedHash varchar(64)=NULL;
DECLARE @apply bit=0;
IF DB_NAME()<>N'last132' OR LEN(ISNULL(@approvedHash,''))<>64
 THROW 51420,'PAYROLL_REVIEW_REQUIRED',1;
BEGIN TRY
 BEGIN TRAN;
 DECLARE @def nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.sp_GetMonthlyPayroll'));
 IF @def IS NULL OR CONVERT(varchar(64),HASHBYTES('SHA2_256',@def),2)<>UPPER(@approvedHash)
  THROW 51421,'PAYROLL_HASH_MISMATCH',1;
 DECLARE @sum nvarchar(200)=N'SUM(ISNULL(d.SValue, 0)) AS MonthlyWorkTotal';
 DECLARE @where nvarchar(200)=N'WHERE h.invDate >= @FromDate';
 DECLARE @basis nvarchar(200)=N'ISNULL(s.MonthlyWorkTotal, 0)';
 IF (LEN(@def)-LEN(REPLACE(@def,@sum,N'')))/LEN(@sum)<>1
 OR (LEN(@def)-LEN(REPLACE(@def,@where,N'')))/LEN(@where)<>1
 OR (LEN(@def)-LEN(REPLACE(@def,@basis,N'')))/LEN(@basis)<>5
 OR @def LIKE N'%DECEMBER_COMMISSION_BASIS%'
  THROW 51422,'PAYROLL_DEFINITION_REVIEW_REQUIRED',1;
 -- Retain original work value and service count; derive a separate commission base.
 SET @def=REPLACE(@def,@sum,@sum+N',
            SUM(CASE WHEN december.IsOffer=1 THEN 0 ELSE ISNULL(d.SValue,0) END) AS CommissionEligibleWorkTotal');
 SET @def=REPLACE(@def,@where,N'OUTER APPLY (
            SELECT TOP(1) 1 AS IsOffer
            FROM dbo.CutOfferRedemption r
            JOIN dbo.CutOfferCampaign campaign ON campaign.TenantId=r.TenantId AND campaign.CampaignId=r.CampaignId
            JOIN dbo.Location loc ON loc.TenantId=r.TenantId AND loc.LegacyBranchId=h.BranchID
            WHERE h.invType=N''مبيعات'' AND r.InvoiceId=h.invID AND r.ClientId=h.ClientID
              AND campaign.Code=''DECEMBER_EXAM_2026''
        ) december
        -- DECEMBER_COMMISSION_BASIS
        '+@where);
 -- Only the two threshold checks and the two amount expressions change.
 SET @def=REPLACE(@def,@basis+N' >=',N'ISNULL(s.CommissionEligibleWorkTotal, 0) >=');
 SET @def=REPLACE(@def,N'THEN '+@basis,N'THEN ISNULL(s.CommissionEligibleWorkTotal, 0)');
 IF (LEN(@def)-LEN(REPLACE(@def,@basis,N'')))/LEN(@basis)<>1
  THROW 51423,'PAYROLL_COMMISSION_REPLACEMENT_FAILED',1;
 IF CHARINDEX(N'CREATE   PROCEDURE',@def)>0
  SET @def=STUFF(@def,CHARINDEX(N'CREATE   PROCEDURE',@def),LEN(N'CREATE   PROCEDURE'),N'ALTER PROCEDURE');
 ELSE THROW 51424,'PAYROLL_HEADER_REVIEW_REQUIRED',1;
 EXEC sys.sp_executesql @def;
 IF OBJECT_DEFINITION(OBJECT_ID(N'dbo.sp_GetMonthlyPayroll')) NOT LIKE N'%DECEMBER_COMMISSION_BASIS%'
  THROW 51425,'PAYROLL_PATCH_VERIFICATION_FAILED',1;
 -- Verify runtime compilation without exposing any employee salary values.
 DECLARE @emptyDate date='19000101';
 -- The procedure returns employees even for an empty date range; do not print payroll rows.
 EXEC sys.sp_describe_first_result_set @tsql=N'EXEC dbo.sp_GetMonthlyPayroll @FromDate=''19000101'', @ToDate=''19000101''';
 IF @apply=1 BEGIN
  COMMIT;
  SELECT 'PAYROLL_PATCH_APPLIED' AS Result;
 END ELSE BEGIN
  ROLLBACK;
  SELECT 'PAYROLL_PATCH_DRY_RUN_ROLLBACK' AS Result;
 END
END TRY
BEGIN CATCH
 IF XACT_STATE()<>0 ROLLBACK;
 THROW;
END CATCH;
