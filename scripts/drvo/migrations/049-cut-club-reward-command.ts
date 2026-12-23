import path from 'path';
import {checksumFile} from '../checksum';
import {executeSqlFile} from '../sqlBatch';
import type {DrvoMigrationDefinition} from '../types';
const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','049-cut-club-reward-command','schema.sql');
export const cutClubRewardCommandMigration:DrvoMigrationDefinition={
 migrationId:49,migrationKey:'cut-club-reward-command',name:'CUT CLUB reward purchase receipts',
 dependencies:['cut-club-member-wallet-auth'],checksum:checksumFile(SCHEMA),
 control:{kind:'schema',risk:'LOW',requiresBackup:true,lockProfile:'short',
  rollbackStrategy:'Switch website reward purchase off; keep the receipt table and every purchased voucher.'},
 async apply(ctx){await executeSqlFile(ctx.pool,SCHEMA);},
 async verify(ctx){
  const r=await ctx.pool.request().query(`
   SELECT CASE WHEN OBJECT_ID(N'dbo.CutClubRewardCommand',N'U') IS NOT NULL
    AND COL_LENGTH(N'dbo.CutClubRewardCommand',N'PurchaseAccountId') IS NOT NULL
    AND EXISTS(SELECT 1 FROM sys.key_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.CutClubRewardCommand') AND name=N'PK_CutClubRewardCommand' AND type=N'PK')
    AND EXISTS(SELECT 1 FROM sys.key_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.CutClubRewardCommand') AND name=N'UQ_CutClubRewardCommand_Voucher' AND type=N'UQ')
    AND EXISTS(SELECT 1 FROM sys.foreign_keys WHERE parent_object_id=OBJECT_ID(N'dbo.CutClubRewardCommand') AND name=N'FK_CutClubRewardCommand_Inventory' AND is_disabled=0)
    AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.CutClubRewardCommand') AND name=N'IX_CutClubRewardCommand_AccountInventory')
    THEN 1 ELSE 0 END AS Ready;`);
  const ok=Number(r.recordset[0]?.Ready)===1;
  return {ok,failures:ok?[]:['CUT CLUB reward command schema unavailable']};
 }
};
