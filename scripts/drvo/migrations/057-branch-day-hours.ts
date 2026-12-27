import path from 'path';
import {checksumFile} from '../checksum';
import {executeSqlFile} from '../sqlBatch';
import type {DrvoMigrationDefinition} from '../types';
const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','057-branch-day-hours','schema.sql');
export const branchDayHoursMigration:DrvoMigrationDefinition={
 migrationId:57,migrationKey:'branch-day-hours',name:'Branch hours for one date (closed day, late open, early close)',
 dependencies:['booking-prerequisites'],checksum:checksumFile(SCHEMA),
 control:{kind:'schema',risk:'MEDIUM',requiresBackup:true,requiresManualApproval:true,lockProfile:'potentially-blocking',
  rollbackStrategy:'Keep BRANCH_DAY_HOURS_ENABLED off; restore only from reviewed recovery evidence if required. Do not reinstate the obsolete uniqueness after multiple cancelled rows are recorded. Keep every historical row.'},
 async apply(ctx){await executeSqlFile(ctx.pool,SCHEMA);},
 async verify(ctx){
  const r=await ctx.pool.request().query(`
   SELECT CASE WHEN OBJECT_ID(N'dbo.TblBranchExceptionalHours',N'U') IS NOT NULL
    AND COL_LENGTH(N'dbo.TblBranchExceptionalHours',N'IsClosed') IS NOT NULL
    AND COL_LENGTH(N'dbo.TblBranchExceptionalHours',N'CancelledAt') IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM sys.key_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.TblBranchExceptionalHours') AND name=N'UQ_TblBranchExHours')
    AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblBranchExceptionalHours') AND name=N'UX_TblBranchExHours_ActiveDay' AND is_unique=1 AND has_filter=1)
    THEN 1 ELSE 0 END AS Ready;`);
  const ok=Number(r.recordset[0]?.Ready)===1;
  return {ok,failures:ok?[]:['Branch day hours schema unavailable']};
 }
};
