import 'server-only';
import type { Transaction } from 'mssql';
import { sql } from '@/lib/db';

/** Strict ID-only protection, NOT an allocation inference. Run in the existing
 * authorized cash mutation transaction. Locks serialize against the typed
 * allocator (which locks the same ledger and allocation rows); a deadlock
 * rolls the entire mutation back. History FK prevents physical deletion even
 * after release, so make that restriction explicit. */
export const PRODUCT_PAYOUT_CASH_MUTATION_GUARD_SQL = `
  IF OBJECT_ID(N'dbo.ProductTargetPayoutAllocation',N'U') IS NULL
  BEGIN
    IF @schemaRequired=1 THROW 51460,'Product payout allocation schema unavailable',1;
  END
  ELSE
  BEGIN
    IF @@TRANCOUNT=0 OR XACT_STATE()<>1 THROW 51460,'Product payout guard requires transaction',1;
    EXEC sys.sp_executesql N'
      IF EXISTS (
        SELECT 1 FROM dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK)
        INNER JOIN dbo.ProductTargetPayoutAllocation a WITH(UPDLOCK,HOLDLOCK) ON a.PayoutLedgerEntryID=l.ID
        WHERE (l.CashMoveID=@id OR (l.RefType=N''TblCashMove'' AND l.RefID=@id))
          AND a.Kind=N''allocate''
          AND (@hard=1 OR NOT EXISTS(
            SELECT 1 FROM dbo.ProductTargetPayoutAllocation rev WITH(UPDLOCK,HOLDLOCK)
            WHERE rev.OriginalAllocationID=a.AllocationID AND rev.Kind=N''reverse''
          ))
      ) THROW 51461,''Product payout allocation protects withdrawal'',1;',
      N'@id int,@hard bit',@id=@cashMoveId,@hard=@hardDelete;
  END;`;

export async function assertProductPayoutCashCanMutate(tx:Transaction,cashMoveId:number,hardDelete=false){
  const schemaRequired=process.env.PRODUCT_TARGET_LEDGER_ENABLED==='true'||process.env.PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED==='true';
  try{
    await new sql.Request(tx).input('cashMoveId',sql.Int,cashMoveId)
      .input('hardDelete',sql.Int,hardDelete?1:0).input('schemaRequired',sql.Int,schemaRequired?1:0)
      .query(PRODUCT_PAYOUT_CASH_MUTATION_GUARD_SQL);
  }catch(error){
    const n=Number((error as {number?:number})?.number);
    if(n===51461)throw Object.assign(new Error(hardDelete?'لا يمكن حذف سحب مرتبط بسجل تخصيص تارجت المنتجات نهائياً؛ استخدم العكس الموثق.':'يجب عكس تخصيص تارجت المنتجات كاملاً قبل تعديل أو عكس السحب.'),{statusCode:409});
    if(n===51460)throw Object.assign(new Error('ربط تارجت المنتجات غير متاح؛ لم يتم تعديل السحب.'),{statusCode:409});
    throw error;
  }
}
