import path from 'path';
import {checksumFile} from '../checksum';
import {executeSqlFile} from '../sqlBatch';
import type {DrvoMigrationDefinition} from '../types';
const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','059-cut-club-schools','schema.sql');
export const cutClubSchoolsMigration:DrvoMigrationDefinition={
 migrationId:59,migrationKey:'cut-club-schools',name:'CUT CLUB schools and universities with cashier card checks and school discounts',
 dependencies:['cut-club-member-wallet-auth'],checksum:checksumFile(SCHEMA),
 control:{kind:'schema',risk:'LOW',requiresBackup:false,lockProfile:'short',
  rollbackStrategy:'Switch CUT_CLUB_SCHOOLS_ENABLED off; the six new tables stay unread. Keep every school, member and discount row: they are the record of what was given.'},
 async apply(ctx){await executeSqlFile(ctx.pool,SCHEMA);},
 async verify(ctx){
  const r=await ctx.pool.request().query(`
   SELECT CASE WHEN OBJECT_ID(N'dbo.CutClubSchool',N'U') IS NOT NULL
    AND OBJECT_ID(N'dbo.CutClubSchoolMember',N'U') IS NOT NULL
    AND OBJECT_ID(N'dbo.CutClubSchoolDiscountUse',N'U') IS NOT NULL
    AND OBJECT_ID(N'dbo.CutClubSchoolSettings',N'U') IS NOT NULL
    AND OBJECT_ID(N'dbo.CutClubSchoolGemAward',N'U') IS NOT NULL
    AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.CutClubSchool') AND name=N'UX_CutClubSchool_Name')
    AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.CutClubSchoolMember') AND name=N'UX_CutClubSchoolMember_Client')
    AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.CutClubSchoolMember') AND name=N'UX_CutClubSchoolMember_Card')
    AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.CutClubSchoolDiscountUse') AND name=N'UX_CutClubSchoolDiscountUse_Day')
    AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.CutClubSchoolGemAward') AND name=N'UX_CutClubSchoolGemAward_Level')
    AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.CutClubSchoolMember') AND name=N'CK_CutClubSchoolMember_Verified' AND is_disabled=0)
    THEN 1 ELSE 0 END AS Ready;`);
  const ok=Number(r.recordset[0]?.Ready)===1;
  return {ok,failures:ok?[]:['CUT CLUB schools schema unavailable']};
 }
};
