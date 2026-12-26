import fs from 'node:fs';
import { employeeExpensePolicyReadSql, employeeExpensePolicyWriteSql, expensePolicyMappedEmployeesSql } from '../../src/lib/hr/employeeExpensePolicySql';
const migration=fs.readFileSync('db/drvo-migrations/055-employee-expense-policy/schema.sql','utf8');
const read=employeeExpensePolicyReadSql(true);
console.log(`
CREATE TABLE dbo.TblEmp(EmpID int NOT NULL,TenantId uniqueidentifier NOT NULL,PRIMARY KEY(EmpID));
CREATE TABLE dbo.TblExpINCat(ExpINID int NOT NULL PRIMARY KEY,TenantId uniqueidentifier NOT NULL,ExpINType nvarchar(20));
CREATE TABLE dbo.TblExpCatEmpMap(EmpID int NOT NULL,ExpINID int NOT NULL,TxnKind nvarchar(20),IsActive bit);
${migration}
GO
${migration}
GO
DECLARE @tenantId uniqueidentifier='00000000-0000-0000-0000-000000000001',@foreign uniqueidentifier='00000000-0000-0000-0000-000000000002',
 @employeeId int=5,@categoryId int=8,@allowExpenses bit=0,@actorUserId int=9;
INSERT dbo.TblEmp VALUES(5,@tenantId),(6,@tenantId),(7,@foreign);
INSERT dbo.TblExpINCat VALUES(8,@tenantId,N'مصروفات'),(9,@tenantId,N'مصروفات'),(10,@foreign,N'مصروفات');
INSERT dbo.TblExpCatEmpMap VALUES(5,8,N'advance',1),(6,8,N'revenue',1),(7,10,N'advance',1);
DECLARE @p TABLE(employeeId int,allowExpenses bit,updatedAt datetime2,updatedByUserId int);
DECLARE @m TABLE(employeeId int);
BEGIN TRANSACTION;
INSERT @p ${read};
IF NOT EXISTS(SELECT 1 FROM @p WHERE employeeId=5 AND allowExpenses=1 AND updatedByUserId IS NULL) THROW 50000,'Default allowed missing',1;
DELETE @p;
INSERT @m ${expensePolicyMappedEmployeesSql};
IF (SELECT COUNT(*) FROM @m WHERE employeeId=5)<>1 OR (SELECT COUNT(*) FROM @m)<>1 THROW 50000,'Employee mapping mismatch',1;
DELETE @m;
SET @categoryId=9; INSERT @m ${expensePolicyMappedEmployeesSql};
IF EXISTS(SELECT 1 FROM @m) THROW 50000,'Unrelated expense mapped',1;
SET @categoryId=10; INSERT @m ${expensePolicyMappedEmployeesSql};
IF EXISTS(SELECT 1 FROM @m) THROW 50000,'Other tenant mapping returned',1;
${employeeExpensePolicyWriteSql}
INSERT @p ${read};
IF NOT EXISTS(SELECT 1 FROM @p WHERE employeeId=5 AND allowExpenses=0 AND updatedByUserId=9 AND updatedAt IS NOT NULL) THROW 50000,'Disabled policy missing',1;
DELETE @p;
SET @employeeId=6; INSERT @p ${read};
IF NOT EXISTS(SELECT 1 FROM @p WHERE employeeId=6 AND allowExpenses=1) THROW 50000,'Other employee changed',1;
DELETE @p;
SET @employeeId=7; INSERT @p ${read};
IF EXISTS(SELECT 1 FROM @p) THROW 50000,'Other tenant policy returned',1;
SET @employeeId=5; SET @allowExpenses=1; SET @actorUserId=10;
${employeeExpensePolicyWriteSql}
INSERT @p ${read};
IF NOT EXISTS(SELECT 1 FROM @p WHERE employeeId=5 AND allowExpenses=1 AND updatedByUserId=10) THROW 50000,'Re-enable failed',1;
COMMIT;
SELECT 'EMPLOYEE_EXPENSE_POLICY_SQL_PASS' AS result;
`);
