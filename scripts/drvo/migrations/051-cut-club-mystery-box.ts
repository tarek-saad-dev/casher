import path from 'path';
import {checksumFile} from '../checksum';
import {executeSqlFile} from '../sqlBatch';
import type {DrvoMigrationDefinition} from '../types';
const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','051-cut-club-mystery-box','schema.sql');
export const cutClubMysteryBoxMigration:DrvoMigrationDefinition={
 migrationId:51,migrationKey:'cut-club-mystery-box',name:'CUT CLUB mystery box prize table',
 dependencies:['cut-club-reward-pricing-v2'],checksum:checksumFile(SCHEMA),
 control:{kind:'schema',risk:'LOW',requiresBackup:true,lockProfile:'short',
  rollbackStrategy:'Switch CUT_CLUB_MYSTERY_BOX_ENABLED off; the prize table and index stay unread. Keep every receipt, voucher and prize row.'},
 async apply(ctx){await executeSqlFile(ctx.pool,SCHEMA);},
 async verify(ctx){
  const r=await ctx.pool.request().query(`
   SELECT CASE WHEN OBJECT_ID(N'dbo.TblMysteryBoxReward',N'U') IS NOT NULL
    AND COL_LENGTH(N'dbo.TblMysteryBoxReward',N'RewardItemID') IS NOT NULL
    AND COL_LENGTH(N'dbo.TblMysteryBoxReward',N'ProbabilityWeight') IS NOT NULL
    AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblMysteryBoxReward') AND name=N'IX_MysteryBoxReward_Box_Active')
    THEN 1 ELSE 0 END AS Ready;`);
  const ok=Number(r.recordset[0]?.Ready)===1;
  return {ok,failures:ok?[]:['CUT CLUB mystery box schema unavailable']};
 }
};
