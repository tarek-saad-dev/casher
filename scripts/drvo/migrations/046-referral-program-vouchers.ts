import path from 'path';
import {checksumFile} from '../checksum';
import {executeSqlFile} from '../sqlBatch';
import type {DrvoMigrationDefinition} from '../types';
const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','046-referral-program-vouchers','schema.sql');
export const referralProgramVoucherMigration:DrvoMigrationDefinition={
 migrationId: 46,migrationKey:'referral-program-vouchers',name:'Link dynamic percent vouchers to immutable allocations in existing ledger',
 dependencies:['referral-program-allocation'],checksum:checksumFile(SCHEMA),
 control:{kind:'schema',risk:'MEDIUM',requiresBackup:true,lockProfile:'short',rollbackStrategy:'Disable dynamic voucher issuance; preserve all existing vouchers and allocation evidence; do not narrow constraint or delete earned rewards.'},
 async apply(ctx){await executeSqlFile(ctx.pool,SCHEMA);},
 async verify(ctx){
  const r=await ctx.pool.request().query(`
   SELECT CASE WHEN COL_LENGTH(N'dbo.TblReferralDiscountVoucher',N'AllocationClaimID') IS NOT NULL
    AND EXISTS(SELECT 1 FROM sys.foreign_keys WHERE parent_object_id=OBJECT_ID(N'dbo.TblReferralDiscountVoucher') AND name=N'FK_ReferralVoucher_Allocation' AND is_disabled=0 AND is_not_trusted=0)
    AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.TblReferralDiscountVoucher') AND name=N'CK_ReferralDiscountVoucher_Percent' AND is_disabled=0 AND is_not_trusted=0 AND definition LIKE N'%AllocationClaimID%')
    THEN 1 ELSE 0 END AS Ready;`);
  const ok=Number(r.recordset[0]?.Ready)===1;
  return {ok,failures:ok?[]:['Dynamic voucher allocation schema unavailable']};
 }
};
