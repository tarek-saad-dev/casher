import path from 'path';
import {checksumFile} from '../checksum';
import {executeSqlFile} from '../sqlBatch';
import type {DrvoMigrationDefinition} from '../types';
const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','059-cut-pass','schema.sql');
export const cutPassMigration:DrvoMigrationDefinition={
 migrationId:59,migrationKey:'cut-pass',name:'CUT PASS prepaid visit cards, the cards customers bought and each visit on them',
 dependencies:['booking-prerequisites'],checksum:checksumFile(SCHEMA),
 control:{kind:'schema',risk:'LOW',requiresBackup:true,lockProfile:'short',
  rollbackStrategy:'Switch CUT_PASS_ENABLED off; the four new tables stay unread. Keep every card and visit row: they are money customers paid.'},
 async apply(ctx){await executeSqlFile(ctx.pool,SCHEMA);},
 async verify(ctx){
  const r=await ctx.pool.request().query(`
   SELECT CASE WHEN OBJECT_ID(N'dbo.TblPassProduct',N'U') IS NOT NULL
    AND OBJECT_ID(N'dbo.TblPassProductItem',N'U') IS NOT NULL
    AND OBJECT_ID(N'dbo.TblClientPass',N'U') IS NOT NULL
    AND OBJECT_ID(N'dbo.TblClientPassUnit',N'U') IS NOT NULL
    AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblClientPass') AND name=N'UX_TblClientPass_SaleLine')
    AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblClientPassUnit') AND name=N'UX_TblClientPassUnit_Detail')
    AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.TblClientPassUnit') AND name=N'CK_TblClientPassUnit_Used' AND is_disabled=0)
    THEN 1 ELSE 0 END AS Ready;`);
  const ok=Number(r.recordset[0]?.Ready)===1;
  return {ok,failures:ok?[]:['CUT PASS schema unavailable']};
 }
};
