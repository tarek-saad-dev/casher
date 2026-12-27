-- Add nullable display labels only; retain every legacy category name, ID and service assignment.
IF COL_LENGTH(N'dbo.TblCat', N'CatNameAr') IS NULL
  ALTER TABLE dbo.TblCat ADD CatNameAr NVARCHAR(200) NULL;
IF COL_LENGTH(N'dbo.TblCat', N'CatNameEn') IS NULL
  ALTER TABLE dbo.TblCat ADD CatNameEn NVARCHAR(200) NULL;
