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

/** This is a conservative gate while purpose-aware payroll/payout endpoints are
 * not integrated. Any product-target activity in the exact month requires an
 * explicit typed route; generic payroll paths may not infer an allocation from
 * the combined ledger balance. No money is reclassified or moved. */
export const UNTYPED_PRODUCT_OBLIGATION_GUARD_SQL = `
IF OBJECT_ID(N'dbo.ProductTargetLedgerPosting',N'U') IS NOT NULL
  EXEC sys.sp_executesql N'
    IF EXISTS(SELECT 1 FROM dbo.ProductTargetLedgerPosting p WITH(UPDLOCK,HOLDLOCK)
      WHERE p.TenantID=@tenant AND p.BranchID=@branch AND p.SellerEmpID=@employee AND p.PayrollMonth=@month)
      THROW 51463,''Explicit product purpose required'',1;',
    N'@tenant uniqueidentifier,@branch int,@employee int,@month nvarchar(7)',
    @tenant=@tenantId,@branch=@branchId,@employee=@employeeId,@month=@payrollMonth;
IF OBJECT_ID(N'dbo.ProductTargetClaimRollover',N'U') IS NOT NULL
 EXEC sys.sp_executesql N'IF EXISTS(SELECT 1 FROM dbo.ProductTargetClaimRollover m WITH(UPDLOCK,HOLDLOCK) WHERE m.TenantID=@tenant AND m.BranchID=@branch AND m.SellerEmpID=@employee AND (m.SourceMonth=@month OR m.DestinationMonth=@month) AND m.Kind=N''move'' AND NOT EXISTS(SELECT 1 FROM dbo.ProductTargetClaimRollover z WITH(HOLDLOCK) WHERE z.OriginalMoveID=m.MoveID AND z.Kind=N''reverse'')) THROW 51463,''Explicit product claim purpose required'',1;',N'@tenant uniqueidentifier,@branch int,@employee int,@month nvarchar(7)',@tenant=@tenantId,@branch=@branchId,@employee=@employeeId,@month=@payrollMonth;`;
export async function assertNoUntypedProductObligation(tx:Transaction,scope:{tenantId:string;branchId:number;employeeId:number;payrollMonth:string}){
  try {
    await new sql.Request(tx).input('tenantId',sql.UniqueIdentifier,scope.tenantId).input('branchId',sql.Int,scope.branchId)
      .input('employeeId',sql.Int,scope.employeeId).input('payrollMonth',sql.NVarChar(7),scope.payrollMonth)
      .query(UNTYPED_PRODUCT_OBLIGATION_GUARD_SQL);
  }catch(error){
    if(Number((error as {number?:number})?.number)===51463)throw Object.assign(new Error('حساب الموظف يتضمن تارجت منتجات؛ يلزم تحديد الغرض قبل صرف المستحقات أو التسوية.'),{statusCode:409});
    throw error;
  }
}

export const UNTYPED_PRODUCT_CASH_CREATION_GUARD_SQL = `
IF OBJECT_ID(N'dbo.ProductTargetLedgerPosting',N'U') IS NOT NULL
  EXEC sys.sp_executesql N'
    IF EXISTS(SELECT 1 FROM dbo.TblCashMove c WITH(UPDLOCK,HOLDLOCK)
      JOIN dbo.TblExpINCat cat ON cat.ExpINID=c.ExpINID AND cat.TenantId=@tenant
      JOIN dbo.TblExpCatEmpMap m WITH(UPDLOCK,HOLDLOCK) ON m.ExpINID=c.ExpINID AND m.IsActive=1 AND m.TxnKind=N''advance''
      JOIN dbo.TblEmp e ON e.EmpID=m.EmpID AND e.TenantId=@tenant
      JOIN dbo.ProductTargetLedgerPosting p WITH(UPDLOCK,HOLDLOCK) ON p.TenantID=@tenant AND p.BranchID=c.BranchID
       AND p.SellerEmpID=m.EmpID AND p.PayrollMonth=CONVERT(nvarchar(7),c.invDate,120)
      WHERE c.ID=@cashId AND c.invType=N''مصروفات'' AND c.inOut=N''out''
        AND EXISTS(SELECT 1 FROM dbo.Location loc WHERE loc.LegacyBranchId=c.BranchID AND loc.TenantID=@tenant))
      THROW 51463,''Explicit product withdrawal purpose required'',1;',
      N'@cashId int,@tenant uniqueidentifier',@cashId=@cashMoveId,@tenant=@tenantId;
IF OBJECT_ID(N'dbo.ProductTargetClaimRollover',N'U') IS NOT NULL
 EXEC sys.sp_executesql N'IF EXISTS(SELECT 1 FROM dbo.TblCashMove c WITH(UPDLOCK,HOLDLOCK) JOIN dbo.TblExpCatEmpMap m ON m.ExpINID=c.ExpINID AND m.IsActive=1 AND m.TxnKind=N''advance'' JOIN dbo.ProductTargetClaimRollover r WITH(UPDLOCK,HOLDLOCK) ON r.TenantID=@tenant AND r.BranchID=c.BranchID AND r.SellerEmpID=m.EmpID AND (r.SourceMonth=CONVERT(nvarchar(7),c.invDate,120) OR r.DestinationMonth=CONVERT(nvarchar(7),c.invDate,120)) WHERE c.ID=@cashId AND c.invType=N''مصروفات'' AND c.inOut=N''out'' AND r.Kind=N''move'' AND NOT EXISTS(SELECT 1 FROM dbo.ProductTargetClaimRollover z WITH(HOLDLOCK) WHERE z.OriginalMoveID=r.MoveID AND z.Kind=N''reverse'')) THROW 51463,''Explicit product withdrawal purpose required'',1;',N'@cashId int,@tenant uniqueidentifier',@cashId=@cashMoveId,@tenant=@tenantId;`;
export async function assertNoUntypedProductWithdrawal(tx:Transaction,tenantId:string,cashMoveId:number){
  try {
    await new sql.Request(tx).input('tenantId',sql.UniqueIdentifier,tenantId).input('cashMoveId',sql.Int,cashMoveId)
      .query(UNTYPED_PRODUCT_CASH_CREATION_GUARD_SQL);
  }catch(error){
    if(Number((error as {number?:number})?.number)===51463)throw Object.assign(new Error('يلزم تحديد الغرض من السحب المرتبط بتارجت المنتجات؛ لم يتم تسجيل المصروف.'),{statusCode:409});
    throw error;
  }
}
