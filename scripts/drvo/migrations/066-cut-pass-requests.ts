import path from 'path';
import {checksumFile} from '../checksum';
import {executeSqlFile} from '../sqlBatch';
import type {DrvoMigrationDefinition} from '../types';
const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','066-cut-pass-requests','schema.sql');
export const cutPassRequestsMigration:DrvoMigrationDefinition={
 migrationId:66,migrationKey:'cut-pass-requests',name:'CUT PASS cards a member asks for in CUT CLUB and pays for at the branch',
 dependencies:['cut-pass'],checksum:checksumFile(SCHEMA),
 control:{kind:'schema',risk:'LOW',requiresBackup:true,lockProfile:'short',
  rollbackStrategy:'Hide CUT PASS in CUT CLUB (CUT_PASS_CLUB_ENABLED off on the website); the new table stays unread. Keep the rows: they say who asked for which card.'},
 async apply(ctx){await executeSqlFile(ctx.pool,SCHEMA);},
 async verify(ctx){
  const r=await ctx.pool.request().query(`
   SELECT CASE WHEN OBJECT_ID(N'dbo.TblClientPassRequest',N'U') IS NOT NULL
    AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblClientPassRequest') AND name=N'UX_TblClientPassRequest_Open')
    AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.TblClientPassRequest') AND name=N'CK_TblClientPassRequest_Fulfilled' AND is_disabled=0)
    THEN 1 ELSE 0 END AS Ready;`);
  const ok=Number(r.recordset[0]?.Ready)===1;
  return {ok,failures:ok?[]:['CUT PASS request schema unavailable']};
 }
};
