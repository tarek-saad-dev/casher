import path from 'path';
import {checksumFile} from '../checksum';
import {executeSqlFile} from '../sqlBatch';
import type {DrvoMigrationDefinition} from '../types';
const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','048-referral-credit-restoration','schema.sql');
export const referralCreditRestorationMigration:DrvoMigrationDefinition={
 migrationId: 48,migrationKey:'referral-credit-restoration',name:'Append-only promotional credit full refund restoration',
 dependencies:['referral-program-credit'],checksum:checksumFile(SCHEMA),
 control:{kind:'schema',risk:'LOW',requiresBackup:true,lockProfile:'short',rollbackStrategy:'Disable credit spending and restoration consumers; preserve spend and restoration history.'},
 async apply(ctx){await executeSqlFile(ctx.pool,SCHEMA);},
 async verify(ctx){
  const r=await ctx.pool.request().query(`
   SELECT CASE WHEN OBJECT_ID(N'dbo.ReferralProgramCreditRestoration',N'U') IS NOT NULL
    AND EXISTS(SELECT 1 FROM sys.key_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.ReferralProgramCreditRestoration') AND name=N'PK_ReferralProgramCreditRestoration' AND type=N'PK')
    AND EXISTS(SELECT 1 FROM sys.foreign_keys WHERE parent_object_id=OBJECT_ID(N'dbo.ReferralProgramCreditRestoration') AND name=N'FK_ReferralCreditRestoration_Spend' AND is_disabled=0 AND is_not_trusted=0)
    AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.ReferralProgramCreditRestoration') AND name=N'CK_ReferralCreditRestoration_Actor' AND is_disabled=0 AND is_not_trusted=0)
    THEN 1 ELSE 0 END AS Ready;`);
  const ok=Number(r.recordset[0]?.Ready)===1;
  return {ok,failures:ok?[]:['Credit restoration schema unavailable']};
 }
};
