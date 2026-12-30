import path from 'path';
import {checksumFile} from '../checksum';
import {executeSqlFile} from '../sqlBatch';
import type {DrvoMigrationDefinition} from '../types';
const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','068-partner-management-fee','schema.sql');
export const partnerManagementFeeMigration:DrvoMigrationDefinition={
  migrationId:68,migrationKey:'partner-management-fee',name:'Register existing effective-dated partner management fee schema',
  dependencies:['master-data-tenancy'],checksum:checksumFile(SCHEMA),
  control:{kind:'schema',risk:'LOW',requiresBackup:false,lockProfile:'short',
    rollbackStrategy:'Retain the additive schema; no rows are seeded and no existing numbers or tables change. Any distinct fee decision remains separately authorized and audited.'},
  async apply(ctx){await executeSqlFile(ctx.pool,SCHEMA);},
  async verify(ctx){
    const r=await ctx.pool.request().query(`
      DECLARE @table int=OBJECT_ID(N'dbo.TblBranchPartnerManagementFee',N'U');
      SELECT CASE WHEN @table IS NOT NULL
        AND (SELECT COUNT(*) FROM sys.columns WHERE object_id=@table)=10
        AND EXISTS(SELECT 1 FROM sys.identity_columns WHERE object_id=@table AND name=N'ManagementFeeID' AND system_type_id=56)
        AND EXISTS(SELECT 1 FROM sys.columns WHERE object_id=@table AND name=N'BranchID' AND system_type_id=56 AND is_nullable=1)
        AND EXISTS(SELECT 1 FROM sys.columns WHERE object_id=@table AND name=N'FeePercent' AND system_type_id=106 AND precision=9 AND scale=6 AND is_nullable=0)
        AND EXISTS(SELECT 1 FROM sys.columns WHERE object_id=@table AND name=N'EffectiveFrom' AND system_type_id=40 AND is_nullable=0)
        AND EXISTS(SELECT 1 FROM sys.columns WHERE object_id=@table AND name=N'EffectiveTo' AND system_type_id=40 AND is_nullable=1)
        AND EXISTS(SELECT 1 FROM sys.columns WHERE object_id=@table AND name=N'Notes' AND system_type_id=231 AND max_length=500 AND is_nullable=1)
        AND (SELECT COUNT(*) FROM sys.columns WHERE object_id=@table AND name IN(N'CreatedByUserID',N'UpdatedByUserID') AND system_type_id=56 AND is_nullable=1)=2
        AND (SELECT COUNT(*) FROM sys.columns WHERE object_id=@table AND name IN(N'CreatedAt',N'UpdatedAt') AND system_type_id=42 AND is_nullable=0)=2
        AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=@table AND is_primary_key=1 AND is_disabled=0)
        AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=@table AND name=N'IX_TblBranchPartnerManagementFee_Lookup' AND is_disabled=0)
        AND (SELECT COUNT(*) FROM sys.check_constraints WHERE parent_object_id=@table AND is_disabled=0 AND is_not_trusted=0 AND name IN(N'CK_TblBranchPartnerManagementFee_Percent',N'CK_TblBranchPartnerManagementFee_Dates'))=2
        THEN 1 ELSE 0 END AS Ready;`);
    const ok=Number(r.recordset[0]?.Ready)===1;
    return {ok,failures:ok?[]:['Partner management fee schema does not match the reviewed contract']};
  }
};
