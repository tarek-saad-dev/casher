import path from 'path';
import {checksumFile} from '../checksum';
import {executeSqlFile} from '../sqlBatch';
import type {DrvoMigrationDefinition} from '../types';
const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','045-referral-program-allocation','schema.sql');
export const referralProgramAllocationMigration:DrvoMigrationDefinition={
 migrationId: 45,migrationKey:'referral-program-allocation',name:'Immutable referral allocation evidence',
 dependencies:['referral-program-lifecycle','referral-discounts'],checksum:checksumFile(SCHEMA),
 control:{kind:'schema',risk:'LOW',requiresBackup:true,lockProfile:'short',rollbackStrategy:'Keep allocation history; no production caller, wallet or checkout activation.'},
 async apply(ctx){await executeSqlFile(ctx.pool,SCHEMA);},
 async verify(ctx){
  const r=await ctx.pool.request().query(`
   SELECT CASE WHEN OBJECT_ID(N'dbo.ReferralProgramAllocation',N'U') IS NOT NULL
    AND (SELECT COUNT(*) FROM sys.foreign_keys WHERE parent_object_id=OBJECT_ID(N'dbo.ReferralProgramAllocation') AND name IN(N'FK_ReferralAllocation_Claim',N'FK_ReferralAllocation_Draft',N'FK_ReferralAllocation_Lifecycle') AND is_disabled=0 AND is_not_trusted=0)=3
    AND (SELECT COUNT(*) FROM sys.key_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.ReferralProgramAllocation') AND name IN(N'PK_ReferralProgramAllocation',N'UQ_ReferralAllocation_Invoice'))=2
    AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.ReferralProgramAllocation') AND name=N'IX_ReferralAllocation_Program' AND is_disabled=0)
    AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.ReferralProgramAllocation') AND name=N'CK_ReferralAllocation_Amount' AND is_disabled=0 AND is_not_trusted=0)
    THEN 1 ELSE 0 END AS Ready;`);
  const ok=Number(r.recordset[0]?.Ready)===1;
  return {ok,failures:ok?[]:['Referral allocation schema unavailable']};
 }
};
