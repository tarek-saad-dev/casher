import path from 'path';
import {checksumFile} from '../checksum';
import {executeSqlFile} from '../sqlBatch';
import type {DrvoMigrationDefinition} from '../types';

const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','043-referral-program-drafts','schema.sql');
export const referralProgramDraftsMigration:DrvoMigrationDefinition={
  migrationId: 43,migrationKey:'referral-program-drafts',name:'Immutable tenant-scoped referral program draft revisions',
  dependencies:['referral-discounts'],checksum:checksumFile(SCHEMA),
  control:{kind:'schema',risk:'LOW',requiresBackup:true,lockProfile:'short',rollbackStrategy:'Disable draft administration; retain version history. No financial writes or data deletion.'},
  async apply(ctx){await executeSqlFile(ctx.pool,SCHEMA);},
  async verify(ctx){
    const r=await ctx.pool.request().query(`
      SELECT CASE WHEN OBJECT_ID(N'dbo.ReferralProgramDraftVersion',N'U') IS NOT NULL
        AND EXISTS(SELECT 1 FROM sys.key_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.ReferralProgramDraftVersion') AND name=N'PK_ReferralProgramDraftVersion' AND type=N'PK')
        AND EXISTS(SELECT 1 FROM sys.foreign_keys WHERE parent_object_id=OBJECT_ID(N'dbo.ReferralProgramDraftVersion') AND name=N'FK_ReferralProgramDraft_Tenant' AND is_disabled=0 AND is_not_trusted=0)
        AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.ReferralProgramDraftVersion') AND name=N'CK_ReferralProgramDraft_Rules' AND is_disabled=0 AND is_not_trusted=0)
        AND COL_LENGTH(N'dbo.ReferralProgramDraftVersion',N'CreatedByUserId') IS NOT NULL
        THEN 1 ELSE 0 END AS Ready;
    `);
    const ok=Number(r.recordset[0]?.Ready)===1;
    return {ok,failures:ok?[]:['Referral draft version schema unavailable']};
  },
};
