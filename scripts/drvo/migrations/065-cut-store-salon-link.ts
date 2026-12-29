import path from 'path';
import {checksumFile} from '../checksum';
import {executeSqlFile} from '../sqlBatch';
import type {DrvoMigrationDefinition} from '../types';
const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','065-cut-store-salon-link','schema.sql');
const TABLES=['TblCommerceVisitProduct','TblCommerceVisitTip','TblCommerceBarberPick','TblCommerceTrialRequest'];
export const cutStoreSalonLinkMigration:DrvoMigrationDefinition={
 migrationId:65,migrationKey:'cut-store-salon-link',name:'CUT STORE: products used on a visit, barber tips, barber picks and try-at-next-visit requests',
 dependencies:['cut-store-commerce'],checksum:checksumFile(SCHEMA),
 control:{kind:'schema',risk:'LOW',requiresBackup:true,lockProfile:'short',
  rollbackStrategy:'Leave the four new tables unread: the POS, stock, sales and the store work as before without them. Keep every row: they are customer visit records.'},
 async apply(ctx){await executeSqlFile(ctx.pool,SCHEMA);},
 async verify(ctx){
  const list=TABLES.map(t=>`OBJECT_ID(N'dbo.${t}',N'U') IS NOT NULL`).join(' AND ');
  const r=await ctx.pool.request().query(`
   SELECT CASE WHEN ${list}
    AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblCommerceTrialRequest') AND name=N'UX_TblCommerceTrialRequest_Open' AND is_unique=1)
    AND EXISTS(SELECT 1 FROM sys.key_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.TblCommerceVisitProduct') AND name=N'UQ_TblCommerceVisitProduct_Line')
    THEN 1 ELSE 0 END AS Ready;`);
  const ok=Number(r.recordset[0]?.Ready)===1;
  return {ok,failures:ok?[]:['CUT STORE salon link schema unavailable']};
 }
};
