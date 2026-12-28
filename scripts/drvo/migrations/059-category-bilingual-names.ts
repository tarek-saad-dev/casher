import path from 'path';
import { checksumFile } from '../checksum';
import { executeSqlFile } from '../sqlBatch';
import type { DrvoMigrationDefinition } from '../types';
const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','059-category-bilingual-names','schema.sql');
export const categoryBilingualNamesMigration:DrvoMigrationDefinition={
  migrationId:59,migrationKey:'category-bilingual-names',name:'Bilingual category display names',
  dependencies:['master-data-tenancy'],checksum:checksumFile(SCHEMA),
  control:{kind:'schema',risk:'LOW',requiresBackup:false,lockProfile:'short',
    rollbackStrategy:'Additive nullable fields only. Preserve labels and canonical category identity; never drop columns or migrate records backwards.'},
  async apply(ctx){await executeSqlFile(ctx.pool,SCHEMA);},
  async verify(ctx){
    const r=await ctx.pool.request().query(`
      SELECT COUNT(*) AS count FROM sys.columns
      WHERE object_id=OBJECT_ID(N'dbo.TblCat') AND name IN (N'CatNameAr',N'CatNameEn')
        AND system_type_id=231 AND max_length=400 AND is_nullable=1
    `);
    const ok=Number(r.recordset[0]?.count)===2;
    return {ok,failures:ok?[]:['Bilingual category display fields unavailable or unexpected shape']};
  }
};
