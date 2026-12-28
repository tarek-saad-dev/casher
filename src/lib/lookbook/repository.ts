import 'server-only';
import { getPool, sql } from '@/lib/db';
import { LOOKBOOK_MAX_ENTRIES, type LookbookCopy, type LookbookEntry } from './contract';

const fields = 'EntryId,TitleAr,TitleEn,DescriptionAr,DescriptionEn,StyleTag,LengthTag,SortOrder,State,Revision,ImageUrl';
function map(row: Record<string, unknown>): LookbookEntry {
  return { id: String(row.EntryId), titleAr: String(row.TitleAr), titleEn: String(row.TitleEn),
    descriptionAr: String(row.DescriptionAr), descriptionEn: String(row.DescriptionEn),
    styleTag: String(row.StyleTag), lengthTag: String(row.LengthTag), sortOrder: Number(row.SortOrder),
    state: row.State as LookbookEntry['state'], revision: Number(row.Revision), imageUrl: String(row.ImageUrl) };
}
export async function listLookbook(tenantId: string, publishedOnly = false): Promise<LookbookEntry[]> {
  const pool = await getPool();
  const result = await pool.request().input('tenant',sql.UniqueIdentifier,tenantId).input('publishedOnly',sql.Bit,publishedOnly)
    .query(`SELECT TOP (${LOOKBOOK_MAX_ENTRIES}) ${fields} FROM dbo.CutLookbookEntry
      WHERE TenantId=@tenant AND (@publishedOnly=0 OR State='published') ORDER BY SortOrder,EntryId;`);
  return result.recordset.map(map);
}
function bind(request: ReturnType<Awaited<ReturnType<typeof getPool>>['request']>, copy: LookbookCopy) {
  return request.input('titleAr',sql.NVarChar(128),copy.titleAr).input('titleEn',sql.NVarChar(128),copy.titleEn)
    .input('descriptionAr',sql.NVarChar(600),copy.descriptionAr).input('descriptionEn',sql.NVarChar(600),copy.descriptionEn)
    .input('styleTag',sql.NVarChar(64),copy.styleTag).input('lengthTag',sql.NVarChar(32),copy.lengthTag)
    .input('sortOrder',sql.Int,copy.sortOrder).input('state',sql.VarChar(12),copy.state);
}
export class LookbookConflict extends Error {}
/** Only call with an already verified, newly uploaded tenant-scoped image. */
export async function insertLookbook(tenantId: string, actor: number, id: string, copy: LookbookCopy,
  image: { url: string; publicId: string }): Promise<LookbookEntry> {
  const pool = await getPool();
  const r = await bind(pool.request(), {...copy,state:'draft'})
    .input('tenant',sql.UniqueIdentifier,tenantId).input('id',sql.UniqueIdentifier,id).input('actor',sql.Int,actor)
    .input('url',sql.NVarChar(1024),image.url).input('publicId',sql.NVarChar(256),image.publicId).query(`
    SET XACT_ABORT ON;
    BEGIN TRANSACTION;
    IF (SELECT COUNT_BIG(*) FROM dbo.CutLookbookEntry WITH(UPDLOCK,HOLDLOCK) WHERE TenantId=@tenant) >= ${LOOKBOOK_MAX_ENTRIES}
    BEGIN
      ROLLBACK TRANSACTION;
      THROW 51000,'Lookbook limit reached',1;
    END;
    INSERT dbo.CutLookbookEntry(TenantId,EntryId,TitleAr,TitleEn,DescriptionAr,DescriptionEn,StyleTag,LengthTag,SortOrder,State,ImageUrl,ImagePublicId,CreatedByUserId,UpdatedByUserId)
    VALUES(@tenant,@id,@titleAr,@titleEn,@descriptionAr,@descriptionEn,@styleTag,@lengthTag,@sortOrder,'draft',@url,@publicId,@actor,@actor);
    COMMIT TRANSACTION;
    SELECT ${fields} FROM dbo.CutLookbookEntry WHERE TenantId=@tenant AND EntryId=@id;`);
  return map(r.recordset[0]);
}
export async function updateLookbook(tenantId: string, actor: number, id: string, expectedRevision: number, copy: LookbookCopy): Promise<LookbookEntry> {
  const pool = await getPool();
  const r = await bind(pool.request(),copy).input('tenant',sql.UniqueIdentifier,tenantId)
    .input('id',sql.UniqueIdentifier,id).input('actor',sql.Int,actor).input('revision',sql.Int,expectedRevision)
    .query(`UPDATE dbo.CutLookbookEntry SET TitleAr=@titleAr,TitleEn=@titleEn,DescriptionAr=@descriptionAr,
      DescriptionEn=@descriptionEn,StyleTag=@styleTag,LengthTag=@lengthTag,SortOrder=@sortOrder,State=@state,
      Revision=Revision+1,UpdatedByUserId=@actor,UpdatedAt=SYSUTCDATETIME()
      OUTPUT ${fields.split(',').map(f=>'INSERTED.'+f).join(',')}
      WHERE TenantId=@tenant AND EntryId=@id AND Revision=@revision;`);
  if (!r.recordset[0]) throw new LookbookConflict('Entry missing or changed; refresh');
  return map(r.recordset[0]);
}
