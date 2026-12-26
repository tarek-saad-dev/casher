// Only trusted server callers construct this SQL; all parameters are bound.
export const expensePolicyMappedEmployeesSql = `
  SELECT DISTINCT m.EmpID AS employeeId
  FROM dbo.TblExpCatEmpMap m WITH (UPDLOCK,HOLDLOCK)
  INNER JOIN dbo.TblExpINCat c WITH(HOLDLOCK) ON c.ExpINID=m.ExpINID AND c.TenantId=@tenantId
  WHERE m.ExpINID=@categoryId AND c.ExpINType=N'مصروفات' AND m.TxnKind=N'advance' AND m.IsActive=1
`;

export const employeeExpensePolicyReadSql = (lock: boolean) => `
  SELECT e.EmpID AS employeeId, ISNULL(p.AllowExpenses,CAST(1 AS bit)) AS allowExpenses,
    p.UpdatedAt AS updatedAt, p.UpdatedByUserID AS updatedByUserId
  FROM dbo.TblEmp e ${lock?'WITH(UPDLOCK,HOLDLOCK)':''}
  LEFT JOIN dbo.TblEmpExpensePolicy p ${lock?'WITH(UPDLOCK,HOLDLOCK)':''}
    ON p.EmpID=e.EmpID AND p.TenantId=e.TenantId
  WHERE e.EmpID=@employeeId AND e.TenantId=@tenantId
`;

export const employeeExpensePolicyWriteSql = `
  IF EXISTS(SELECT 1 FROM dbo.TblEmpExpensePolicy WITH(UPDLOCK,HOLDLOCK)
    WHERE TenantId=@tenantId AND EmpID=@employeeId)
  BEGIN
    UPDATE dbo.TblEmpExpensePolicy
    SET AllowExpenses=@allowExpenses, UpdatedAt=SYSUTCDATETIME(), UpdatedByUserID=@actorUserId
    WHERE TenantId=@tenantId AND EmpID=@employeeId AND AllowExpenses<>@allowExpenses;
  END
  ELSE IF @allowExpenses=0
    INSERT dbo.TblEmpExpensePolicy(TenantId,EmpID,AllowExpenses,UpdatedAt,UpdatedByUserID)
    VALUES(@tenantId,@employeeId,@allowExpenses,SYSUTCDATETIME(),@actorUserId);
`;
