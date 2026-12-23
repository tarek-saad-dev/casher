import path from 'path';
import {checksumFile} from '../checksum';
import {executeSqlFile} from '../sqlBatch';
import type {DrvoMigrationDefinition} from '../types';
const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','050-cut-club-reward-pricing-v2','schema.sql');
export const cutClubRewardPricingV2Migration:DrvoMigrationDefinition={
 migrationId:50,migrationKey:'cut-club-reward-pricing-v2',name:'CUT CLUB rewards priced in coins and gems',
 dependencies:['cut-club-reward-command'],checksum:checksumFile(SCHEMA),
 control:{kind:'schema',risk:'LOW',requiresBackup:true,lockProfile:'short',
  rollbackStrategy:'Switch CUT_CLUB_REWARD_PRICING_V2_ENABLED off; the new columns default to 0 and stay unread. Keep every receipt and voucher.'},
 async apply(ctx){await executeSqlFile(ctx.pool,SCHEMA);},
 async verify(ctx){
  const r=await ctx.pool.request().query(`
   SELECT CASE WHEN COL_LENGTH(N'dbo.TblLoyaltyStoreItem',N'PriceGems') IS NOT NULL
    AND COL_LENGTH(N'dbo.CutClubRewardCommand',N'GemsCharged') IS NOT NULL
    AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.TblLoyaltyStoreItem') AND name=N'CK_StoreItem_PriceGems' AND is_disabled=0)
    AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.CutClubRewardCommand') AND name=N'CK_CutClubRewardCommand_Charged' AND is_disabled=0)
    AND NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.CutClubRewardCommand') AND name=N'CK_CutClubRewardCommand_Amounts')
    THEN 1 ELSE 0 END AS Ready;`);
  const ok=Number(r.recordset[0]?.Ready)===1;
  return {ok,failures:ok?[]:['CUT CLUB reward pricing v2 schema unavailable']};
 }
};
