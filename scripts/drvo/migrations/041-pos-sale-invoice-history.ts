import path from 'path';
import {checksumFile} from '../checksum';
import {executeSqlFile} from '../sqlBatch';
import type {DrvoMigrationDefinition} from '../types';
const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','041-pos-sale-invoice-history','schema.sql');
export const posSaleInvoiceHistoryMigration:DrvoMigrationDefinition={
 migrationId: 41,migrationKey:'pos-sale-invoice-history',name:'Retain unique historical POS invoice numbering',
 dependencies:['pos-sale-idempotency'],checksum:checksumFile(SCHEMA),
 control:{kind:'schema',risk:'MEDIUM',requiresBackup:true,lockProfile:'short',rollbackStrategy:'Retain additive filtered unique index and request history; do not delete or renumber historic financial records. Investigate any duplicate preflight failure before applying.'},
 async apply(ctx){await executeSqlFile(ctx.pool,SCHEMA);},
 async verify(ctx){
  const r=await ctx.pool.request().query(`
    SELECT CASE WHEN EXISTS(
      SELECT 1 FROM sys.indexes i
      JOIN sys.index_columns ic ON ic.object_id=i.object_id AND ic.index_id=i.index_id AND ic.key_ordinal=1
      JOIN sys.columns c ON c.object_id=ic.object_id AND c.column_id=ic.column_id
      WHERE i.object_id=OBJECT_ID(N'dbo.TblPosSaleRequest') AND i.name=N'UX_TblPosSaleRequest_CommittedInvoice'
        AND i.is_unique=1 AND i.has_filter=1 AND i.is_disabled=0 AND c.name=N'InvID'
        AND REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(UPPER(i.filter_definition),'[',''),']',''),'(',''),')',''),' ','')=N'INVIDISNOTNULL'
        AND NOT EXISTS(SELECT 1 FROM sys.index_columns other WHERE other.object_id=i.object_id AND other.index_id=i.index_id AND other.key_ordinal>1)
    ) THEN 1 ELSE 0 END AS Ready;
  `);
  const ok=Number(r.recordset[0]?.Ready)===1;
  return {ok,failures:ok?[]:['Missing or invalid POS request invoice history index']};
 }
};
