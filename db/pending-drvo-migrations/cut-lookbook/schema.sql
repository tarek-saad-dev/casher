-- Pending candidate only. No registry identity assigned; do not apply outside approved migration control.
SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF OBJECT_ID(N'dbo.CutLookbookEntry', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.CutLookbookEntry (
    TenantId UNIQUEIDENTIFIER NOT NULL,
    EntryId UNIQUEIDENTIFIER NOT NULL,
    TitleAr NVARCHAR(128) NOT NULL,
    TitleEn NVARCHAR(128) NOT NULL,
    DescriptionAr NVARCHAR(600) NOT NULL DEFAULT N'',
    DescriptionEn NVARCHAR(600) NOT NULL DEFAULT N'',
    StyleTag NVARCHAR(64) NOT NULL DEFAULT N'',
    LengthTag NVARCHAR(32) NOT NULL DEFAULT N'',
    ImagePublicId NVARCHAR(256) NOT NULL,
    ImageUrl NVARCHAR(1024) NOT NULL,
    SortOrder INT NOT NULL DEFAULT 0,
    State VARCHAR(12) NOT NULL DEFAULT 'draft',
    Revision INT NOT NULL DEFAULT 1,
    CreatedByUserId INT NOT NULL,
    UpdatedByUserId INT NOT NULL,
    CreatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    UpdatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_CutLookbookEntry PRIMARY KEY (TenantId, EntryId),
    CONSTRAINT FK_CutLookbookEntry_Tenant FOREIGN KEY (TenantId) REFERENCES dbo.Tenant(TenantId),
    CONSTRAINT CK_CutLookbookEntry_State CHECK (State IN ('draft','published','archived')),
    CONSTRAINT CK_CutLookbookEntry_Revision CHECK (Revision > 0),
    CONSTRAINT CK_CutLookbookEntry_Sort CHECK (SortOrder BETWEEN 0 AND 100000),
    CONSTRAINT CK_CutLookbookEntry_Titles CHECK (LEN(TitleAr) > 0 AND LEN(TitleEn) > 0)
  );
END;
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.CutLookbookEntry') AND name = N'IX_CutLookbookEntry_Display')
  CREATE INDEX IX_CutLookbookEntry_Display ON dbo.CutLookbookEntry (TenantId, State, SortOrder, EntryId);
COMMIT TRANSACTION;
