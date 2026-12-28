import path from 'path';
import { checksumFile } from '../checksum';
import { executeSqlFile } from '../sqlBatch';
import type { DrvoMigrationDefinition } from '../types';
const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','062-booking-barber-display-names','schema.sql');
export const bookingBarberDisplayNamesMigration:DrvoMigrationDefinition={
 migrationId:62,migrationKey:'booking-barber-display-names',name:'Optional bilingual public booking employee display names',
 dependencies:['master-data-tenancy'],checksum:checksumFile(SCHEMA),
 control:{kind:'schema',risk:'LOW',requiresBackup:false,lockProfile:'short',
  rollbackStrategy:'Preserve optional labels and existing EmpNameEn; reverting application code returns to previous canonical Arabic fallback. No historical rewrite or drop.'},
 async apply(ctx){await executeSqlFile(ctx.pool,SCHEMA);},
 async verify(ctx){
  const r=await ctx.pool.request().query(`SELECT COUNT(*) AS count FROM sys.columns WHERE object_id=OBJECT_ID(N'dbo.TblEmp')
   AND name IN(N'EmpNameEn',N'BookingDisplayNameAr') AND system_type_id=231 AND max_length=400 AND is_nullable=1 AND is_computed=0`);
  const ok=Number(r.recordset[0]?.count)===2;return {ok,failures:ok?[]:['Unexpected employee display name schema']};
 },
};
