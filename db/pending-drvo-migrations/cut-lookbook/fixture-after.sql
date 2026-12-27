SET XACT_ABORT ON;
IF EXISTS (SELECT 1 FROM dbo.CutLookbookEntry) THROW 51000,'Gallery must start empty',1;
DECLARE @a UNIQUEIDENTIFIER='00000000-0000-0000-0000-000000000001', @b UNIQUEIDENTIFIER='00000000-0000-0000-0000-000000000002', @id UNIQUEIDENTIFIER='00000000-0000-0000-0000-000000000003';
INSERT dbo.CutLookbookEntry(TenantId,EntryId,TitleAr,TitleEn,ImagePublicId,ImageUrl,CreatedByUserId,UpdatedByUserId)
VALUES(@a,@id,N'Fixture',N'Fixture',N'a/id',N'https://example.invalid/a',1,1),(@b,@id,N'Fixture',N'Fixture',N'b/id',N'https://example.invalid/b',2,2);
IF EXISTS(SELECT 1 FROM dbo.CutLookbookEntry WHERE State='published') THROW 51001,'Drafts must not be published',1;
UPDATE dbo.CutLookbookEntry SET State='published',Revision=Revision+1 WHERE TenantId=@a AND EntryId=@id AND Revision=1;
IF @@ROWCOUNT<>1 THROW 51002,'Tenant/revision update failed',1;
IF NOT EXISTS(SELECT 1 FROM dbo.CutLookbookEntry WHERE TenantId=@b AND State='draft' AND Revision=1) THROW 51003,'Wrong tenant modified',1;
UPDATE dbo.CutLookbookEntry SET State='archived',Revision=Revision+1 WHERE TenantId=@a AND EntryId=@id AND Revision=1;
IF @@ROWCOUNT<>0 THROW 51004,'Stale edit was accepted',1;
UPDATE dbo.CutLookbookEntry SET State='archived',Revision=Revision+1 WHERE TenantId=@a AND EntryId=@id AND Revision=2;
IF EXISTS(SELECT 1 FROM dbo.CutLookbookEntry WHERE State='published') THROW 51005,'Archive did not hide content',1;
SELECT 'PASS: empty, tenant isolation, publish/archive, revision' AS Result;
