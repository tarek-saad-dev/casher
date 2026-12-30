import path from 'path';
import {checksumFile} from '../checksum';
import {executeSqlFile} from '../sqlBatch';
import type {DrvoMigrationDefinition} from '../types';
const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','067-historical-deduction-47302-event','schema.sql');
export const historicalDeduction47302EventMigration:DrvoMigrationDefinition={
 migrationId:67,migrationKey:'historical-deduction-47302-event',name:'Immutable audit event for one historical deduction correction',
 dependencies:['casher-accounting-additive-v1'],checksum:checksumFile(SCHEMA),
 control:{kind:'schema',risk:'LOW',requiresBackup:false,lockProfile:'short',
 rollbackStrategy:'Keep the new empty audit table or retain its immutable evidence; correction remains separately gated. No existing data changed by migration.'},
 async apply(ctx){await executeSqlFile(ctx.pool,SCHEMA);},
 async verify(ctx){
   const r=await ctx.pool.request().query(`
    DECLARE @table int=OBJECT_ID(N'dbo.HistoricalDeduction47302CorrectionEvent',N'U');
    SELECT CASE WHEN @table IS NOT NULL
      AND (SELECT COUNT(*) FROM sys.columns WHERE object_id=@table AND is_nullable=0)=24
      AND (SELECT COUNT(*) FROM sys.columns WHERE object_id=@table)=24
      AND EXISTS(SELECT 1 FROM sys.identity_columns WHERE object_id=@table AND name=N'EventID')
      AND (SELECT COUNT(*) FROM sys.indexes WHERE object_id=@table AND is_unique=1 AND is_disabled=0
        AND (is_primary_key=1 OR name IN(N'UQ_HistoricalDeduction47302_Source',N'UQ_HistoricalDeduction47302_Request')))=3
      AND (SELECT COUNT(*) FROM sys.check_constraints WHERE parent_object_id=@table AND is_disabled=0 AND is_not_trusted=0
        AND name IN(N'CK_HistoricalDeduction47302_ExactSource',N'CK_HistoricalDeduction47302_ApprovalWindow',N'CK_HistoricalDeduction47302_Balance',N'CK_HistoricalDeduction47302_LedgerIds'))=4
      AND (SELECT COUNT(*) FROM sys.foreign_keys WHERE parent_object_id=@table AND is_disabled=0 AND is_not_trusted=0
        AND name IN(N'FK_HistoricalDeduction47302_Source',N'FK_HistoricalDeduction47302_Offset',N'FK_HistoricalDeduction47302_Deduction',N'FK_HistoricalDeduction47302_Advance',N'FK_HistoricalDeduction47302_Replacement'))=5
      AND EXISTS(SELECT 1 FROM sys.triggers WHERE parent_id=@table AND name=N'TR_HistoricalDeduction47302_Immutable'
        AND is_disabled=0 AND OBJECT_DEFINITION(object_id) LIKE N'%THROW 51083%')
      THEN 1 ELSE 0 END AS Ready;`);
   const ok=Number(r.recordset[0]?.Ready)===1;
   return {ok,failures:ok?[]:['Historical correction audit schema does not match the reviewed contract']};
 }
};
