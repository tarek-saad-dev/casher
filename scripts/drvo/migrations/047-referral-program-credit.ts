import path from 'path';
import {checksumFile} from '../checksum';
import {executeSqlFile} from '../sqlBatch';
import type {DrvoMigrationDefinition} from '../types';
const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','047-referral-program-credit','schema.sql');
export const referralProgramCreditMigration:DrvoMigrationDefinition={
 migrationId: 47,migrationKey:'referral-program-credit',name:'Promotional credit spend evidence and owner index',
 dependencies:['referral-program-vouchers'],checksum:checksumFile(SCHEMA),
 control:{kind:'schema',risk:'MEDIUM',requiresBackup:true,lockProfile:'short',rollbackStrategy:'Disable credit spend path; preserve earned allocations and immutable spend evidence. Never delete balance history.'},
 async apply(ctx){await executeSqlFile(ctx.pool,SCHEMA);},
 async verify(ctx){
  const r=await ctx.pool.request().query(`
   SELECT CASE WHEN OBJECT_ID(N'dbo.ReferralProgramCreditSpend',N'U') IS NOT NULL
    AND EXISTS(SELECT 1 FROM sys.key_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.ReferralProgramCreditSpend') AND name=N'PK_ReferralProgramCreditSpend' AND type=N'PK')
    AND EXISTS(SELECT 1 FROM sys.foreign_keys WHERE parent_object_id=OBJECT_ID(N'dbo.ReferralProgramCreditSpend') AND name=N'FK_ReferralCreditSpend_Client' AND is_disabled=0 AND is_not_trusted=0)
    AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.ReferralProgramCreditSpend') AND name=N'CK_ReferralCreditSpend_Amount' AND is_disabled=0 AND is_not_trusted=0)
    AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.ReferralProgramCreditSpend') AND name=N'IX_ReferralCreditSpend_Client' AND is_disabled=0)
    AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.ReferralProgramAllocation') AND name=N'IX_ReferralAllocation_CreditOwner' AND is_disabled=0 AND has_filter=1)
    THEN 1 ELSE 0 END AS Ready;`);
  const ok=Number(r.recordset[0]?.Ready)===1;
  return {ok,failures:ok?[]:['Referral promotional credit schema unavailable']};
 }
};
