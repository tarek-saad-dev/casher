-- Optional booking labels; never modify the canonical employee name or identity.
SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF OBJECT_ID(N'dbo.TblEmp',N'U') IS NULL THROW 51060,'Missing employee master data',1;
IF COL_LENGTH(N'dbo.TblEmp',N'EmpNameEn') IS NULL
 ALTER TABLE dbo.TblEmp ADD EmpNameEn NVARCHAR(200) NULL;
IF COL_LENGTH(N'dbo.TblEmp',N'BookingDisplayNameAr') IS NULL
 ALTER TABLE dbo.TblEmp ADD BookingDisplayNameAr NVARCHAR(200) NULL;
IF (SELECT COUNT(*) FROM sys.columns WHERE object_id=OBJECT_ID(N'dbo.TblEmp')
 AND name IN(N'EmpNameEn',N'BookingDisplayNameAr') AND system_type_id=231 AND max_length=400 AND is_nullable=1 AND is_computed=0)<>2
 THROW 51061,'Unexpected employee display name schema',1;
COMMIT TRANSACTION;
