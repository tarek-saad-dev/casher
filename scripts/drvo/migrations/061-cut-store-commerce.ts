import path from 'path';
import {checksumFile} from '../checksum';
import {executeSqlFile} from '../sqlBatch';
import type {DrvoMigrationDefinition} from '../types';
const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','061-cut-store-commerce','schema.sql');
const TABLES=['TblCommerceProduct','TblCommerceVariant','TblCommerceProductMedia','TblCommerceStockHold',
 'TblCommerceOrder','TblCommerceOrderLine','TblCommerceReservation','TblCommerceOrderEvent'];
export const cutStoreCommerceMigration:DrvoMigrationDefinition={
 migrationId:61,migrationKey:'cut-store-commerce',name:'CUT STORE: store listings, stock holds, reservations and online orders',
 dependencies:['master-data-tenancy'],checksum:checksumFile(SCHEMA),
 control:{kind:'schema',risk:'LOW',requiresBackup:true,lockProfile:'short',
  rollbackStrategy:'Switch CUT_STORE_ENABLED off; the eight new tables stay unread and the cashier, POS stock and booking work as before. Keep every row: orders are customer records.'},
 async apply(ctx){await executeSqlFile(ctx.pool,SCHEMA);},
 async verify(ctx){
  const list=TABLES.map(t=>`OBJECT_ID(N'dbo.${t}',N'U') IS NOT NULL`).join(' AND ');
  const r=await ctx.pool.request().query(`
   SELECT CASE WHEN ${list}
    AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblCommerceReservation') AND name=N'IX_TblCommerceReservation_Active')
    AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.TblCommerceOrder') AND name=N'CK_TblCommerceOrder_Money' AND is_disabled=0)
    AND EXISTS(SELECT 1 FROM sys.key_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.TblCommerceVariant') AND name=N'UQ_TblCommerceVariant_Pro')
    THEN 1 ELSE 0 END AS Ready;`);
  const ok=Number(r.recordset[0]?.Ready)===1;
  return {ok,failures:ok?[]:['CUT STORE commerce schema unavailable']};
 }
};
