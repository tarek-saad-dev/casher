import path from 'path';
import { checksumFile } from '../checksum';
import { executeSqlFile } from '../sqlBatch';
import type { DrvoMigrationDefinition } from '../types';
const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','059-booking-recommendation-rank','schema.sql');
export const bookingRecommendationRankMigration:DrvoMigrationDefinition={
  migrationId:59,migrationKey:'booking-recommendation-rank',name:'Optional booking recommendation rank',
  dependencies:['master-data-tenancy','category-bilingual-names'],checksum:checksumFile(SCHEMA),
  control:{kind:'schema',risk:'LOW',requiresBackup:false,lockProfile:'short',
    rollbackStrategy:'Leave nullable ranks intact; reverting application code stops reading them. No dropping columns, historical writes or inferred ranks.'},
  async apply(ctx){await executeSqlFile(ctx.pool,SCHEMA);},
  async verify(ctx){
    const r=await ctx.pool.request().query(`
      SELECT CASE WHEN EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID(N'dbo.TblPro')
        AND name=N'BookingRecommendationRank' AND system_type_id=56 AND max_length=4 AND is_nullable=1 AND is_computed=0)
      AND EXISTS (SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.TblPro')
        AND name=N'CK_TblPro_BookingRecommendationRank' AND is_disabled=0 AND is_not_trusted=0
        AND UPPER(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(definition,N'[',N''),N']',N''),N'(',N''),N')',N''),N' ',N''))=N'BOOKINGRECOMMENDATIONRANKISNULLORBOOKINGRECOMMENDATIONRANK>0')
      THEN 1 ELSE 0 END AS Ready
    `);
    const ok=Number(r.recordset[0]?.Ready)===1;
    return {ok,failures:ok?[]:['Booking recommendation rank schema or constraint unavailable']};
  }
};
