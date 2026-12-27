import path from 'path';
import {checksumFile} from '../checksum';
import {executeSqlFile} from '../sqlBatch';
import type {DrvoMigrationDefinition} from '../types';
const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','058-appointment-change-log','schema.sql');
export const appointmentChangeLogMigration:DrvoMigrationDefinition={
 migrationId:58,migrationKey:'appointment-change-log',name:'One record of every appointments screen change',
 dependencies:['booking-prerequisites'],checksum:checksumFile(SCHEMA),
 control:{kind:'schema',risk:'LOW',requiresBackup:false,lockProfile:'short',
  rollbackStrategy:'Switch APPOINTMENTS_PANEL_ENABLED off; the new table stays unwritten. Keep every row: it is the record of who changed what.'},
 async apply(ctx){await executeSqlFile(ctx.pool,SCHEMA);},
 async verify(ctx){
  const r=await ctx.pool.request().query(`
   SELECT CASE WHEN OBJECT_ID(N'dbo.TblAppointmentChangeLog',N'U') IS NOT NULL
    AND COL_LENGTH(N'dbo.TblAppointmentChangeLog',N'RefTable') IS NOT NULL
    AND COL_LENGTH(N'dbo.TblAppointmentChangeLog',N'UndoneAt') IS NOT NULL
    AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblAppointmentChangeLog') AND name=N'IX_TblApptChangeLog_BranchDate')
    THEN 1 ELSE 0 END AS Ready;`);
  const ok=Number(r.recordset[0]?.Ready)===1;
  return {ok,failures:ok?[]:['Appointment change log schema unavailable']};
 }
};
