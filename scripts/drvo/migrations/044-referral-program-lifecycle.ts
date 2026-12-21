import path from 'path';
import {checksumFile} from '../checksum';
import {executeSqlFile} from '../sqlBatch';
import type {DrvoMigrationDefinition} from '../types';
const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','044-referral-program-lifecycle','schema.sql');
export const referralProgramLifecycleMigration:DrvoMigrationDefinition={
 migrationId: 44,migrationKey:'referral-program-lifecycle',name:'Append-only administrative referral program lifecycle',
 dependencies:['referral-program-drafts'],checksum:checksumFile(SCHEMA),
 control:{kind:'schema',risk:'LOW',requiresBackup:true,lockProfile:'short',rollbackStrategy:'Disable administrative lifecycle flag; preserve approval history and immutable drafts. No financial writes.'},
 async apply(ctx){await executeSqlFile(ctx.pool,SCHEMA);},
 async verify(ctx){
  const r=await ctx.pool.request().query(`
   SELECT CASE WHEN OBJECT_ID(N'dbo.ReferralProgramLifecycleEvent',N'U') IS NOT NULL
   AND EXISTS(SELECT 1 FROM sys.key_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.ReferralProgramLifecycleEvent') AND name=N'PK_ReferralProgramLifecycleEvent' AND type=N'PK')
   AND EXISTS(SELECT 1 FROM sys.foreign_keys WHERE parent_object_id=OBJECT_ID(N'dbo.ReferralProgramLifecycleEvent') AND name=N'FK_ReferralLifecycle_Draft' AND is_disabled=0 AND is_not_trusted=0)
   AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.ReferralProgramLifecycleEvent') AND name=N'CK_ReferralLifecycle_ActionState' AND is_disabled=0 AND is_not_trusted=0)
   THEN 1 ELSE 0 END AS Ready;
  `);
  const ok=Number(r.recordset[0]?.Ready)===1;
  return {ok,failures:ok?[]:['Referral program lifecycle schema unavailable']};
 }
};
