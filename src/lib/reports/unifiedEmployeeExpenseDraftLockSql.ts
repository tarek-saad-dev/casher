/**
 * Draft SQL contract. The future adapter must bind all parameters from the
 * signed, authorized operation and execute this in the SAME SQL transaction.
 * New write operational-day/shift checks happen after matching replay lookup.
 * For multiple scopes use sorted product locks then sorted employee locks;
 * never call this single-scope form repeatedly in an inconsistent lock order.
 */
export const singleUnifiedExpenseScopeLockSql = `
IF @@TRANCOUNT=0 OR XACT_STATE()<>1 THROW 51480,'Employee expense requires an existing transaction',1;
IF @tenant IS NULL OR @emp<=0 OR @branch<=0 OR @request IS NULL
  OR LEN(@month)<>7 OR @month<N'2026-12' OR TRY_CONVERT(date,@month+N'-01') IS NULL
  THROW 51481,'Invalid expense allocation scope',1;
DECLARE @result int,@resource nvarchar(255);
-- Tenant-wide immutable request identity; cross-branch retries cannot bypass.
SET @resource=N'EmployeeExpenseRequest:'+LOWER(CONVERT(nvarchar(36),@tenant))+N':'+LOWER(CONVERT(nvarchar(36),@request));
EXEC @result=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
IF @result<0 THROW 51482,'Expense request lock unavailable',1;
-- Respect existing product writer lock before employee-source scope locks.
SET @resource=N'ProductTargetLedger:'+LOWER(CONVERT(nvarchar(36),@tenant))+N':'+CONVERT(nvarchar(20),@branch);
EXEC @result=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
IF @result<0 THROW 51483,'Expense product scope lock unavailable',1;
SET @resource=N'EmployeeExpenseAllocation:'+LOWER(CONVERT(nvarchar(36),@tenant))+N':'+CONVERT(nvarchar(20),@branch)+N':'+CONVERT(nvarchar(20),@emp)+N':'+@month;
EXEC @result=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
IF @result<0 THROW 51484,'Employee source scope lock unavailable',1;
-- Branch mapping and employee tenant ownership are necessary but not operator permission.
IF (SELECT COUNT_BIG(*) FROM dbo.Location WITH(UPDLOCK,HOLDLOCK) WHERE LegacyBranchId=@branch)<>1
  OR NOT EXISTS(SELECT 1 FROM dbo.Location WITH(UPDLOCK,HOLDLOCK) WHERE LegacyBranchId=@branch AND TenantId=@tenant)
  OR NOT EXISTS(SELECT 1 FROM dbo.TblBranch WITH(UPDLOCK,HOLDLOCK) WHERE BranchID=@branch AND IsActive=1)
  OR NOT EXISTS(SELECT 1 FROM dbo.TblEmp WITH(UPDLOCK,HOLDLOCK) WHERE EmpID=@emp AND TenantId=@tenant)
  THROW 51485,'Branch or employee outside tenant scope',1;
`;
/** Lock all ledger entry identities (including voided history) in exact period.
 * The caller still runs the existing approved month/branch balance reader and
 * reconciles to immutable source slices; this does not infer source allocation. */
export const lockUnifiedExpenseEmployeeLedgerSql = `
SELECT l.ID,l.EntryDirection,l.EntryReason,l.Amount,l.PayrollMonth,l.EntryDate,l.CashMoveID,l.RefType,l.RefID,l.IsVoided
FROM dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK)
JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=l.EmpID AND e.TenantId=@tenant
WHERE l.BranchID=@branch AND l.EmpID=@emp
  AND (l.PayrollMonth=@month OR (l.PayrollMonth IS NULL
    AND l.EntryDate>=CONVERT(date,@month+N'-01')
    AND l.EntryDate<DATEADD(month,1,CONVERT(date,@month+N'-01'))))
ORDER BY l.ID;
`;
