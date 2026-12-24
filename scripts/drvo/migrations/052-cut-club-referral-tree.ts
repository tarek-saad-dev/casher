import path from 'path';
import {checksumFile} from '../checksum';
import {executeSqlFile} from '../sqlBatch';
import type {DrvoMigrationDefinition} from '../types';
const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','052-cut-club-referral-tree','schema.sql');
export const cutClubReferralTreeMigration:DrvoMigrationDefinition={
 migrationId:52,migrationKey:'cut-club-referral-tree',name:'CUT CLUB referral tree settings and rewards',
 dependencies:['referral-discounts'],checksum:checksumFile(SCHEMA),
 control:{kind:'schema',risk:'LOW',requiresBackup:true,lockProfile:'short',
  rollbackStrategy:'Switch CUT_CLUB_REFERRAL_TREE_ENABLED and CUT_CLUB_REFERRAL_TREE_ADMIN_ENABLED off; the new tables stay unread. Keep every award row and ledger movement.'},
 async apply(ctx){await executeSqlFile(ctx.pool,SCHEMA);},
 async verify(ctx){
  const r=await ctx.pool.request().query(`
   SELECT CASE WHEN OBJECT_ID(N'dbo.CutClubReferralTreeSettings',N'U') IS NOT NULL
    AND OBJECT_ID(N'dbo.CutClubReferralTreeAward',N'U') IS NOT NULL
    AND EXISTS(SELECT 1 FROM sys.key_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.CutClubReferralTreeAward') AND name=N'UQ_RefTreeAward_Key' AND type=N'UQ')
    AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.CutClubReferralTreeAward') AND name=N'CK_RefTreeAward_Kind' AND is_disabled=0)
    AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.CutClubReferralTreeAward') AND name=N'CK_RefTreeAward_Status' AND is_disabled=0)
    AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.CutClubReferralTreeAward') AND name=N'IX_RefTreeAward_Beneficiary')
    AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.CutClubReferralTreeAward') AND name=N'IX_RefTreeAward_SourceInv')
    THEN 1 ELSE 0 END AS Ready;`);
  const ok=Number(r.recordset[0]?.Ready)===1;
  return {ok,failures:ok?[]:['CUT CLUB referral tree schema unavailable']};
 }
};
