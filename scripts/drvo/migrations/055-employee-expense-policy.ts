import path from 'path';
import { checksumFile } from '../checksum';
import { executeSqlFile } from '../sqlBatch';
import type { DrvoMigrationDefinition } from '../types';
const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','055-employee-expense-policy','schema.sql');
export const employeeExpensePolicyMigration: DrvoMigrationDefinition={
  migrationId:55,migrationKey:'employee-expense-policy',name:'Per employee expense permission',
  dependencies:['master-data-tenancy'],checksum:checksumFile(SCHEMA),
  control:{kind:'schema',risk:'LOW',requiresBackup:false,lockProfile:'short',
    rollbackStrategy:'Additive sparse policy table. Retain all policy rows and their audit metadata. Do not deploy an older expense writer while disabled policies are present.'},
  async apply(ctx){await executeSqlFile(ctx.pool,SCHEMA);},
  async verify(ctx){
    const r=await ctx.pool.request().query(`
      SELECT CASE WHEN OBJECT_ID(N'dbo.TblEmpExpensePolicy',N'U') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblEmpExpensePolicy',N'TenantId')=16
      AND COL_LENGTH(N'dbo.TblEmpExpensePolicy',N'EmpID')=4
      AND COL_LENGTH(N'dbo.TblEmpExpensePolicy',N'AllowExpenses')=1
      AND COL_LENGTH(N'dbo.TblEmpExpensePolicy',N'UpdatedAt') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblEmpExpensePolicy',N'UpdatedByUserID')=4
      AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblEmpExpensePolicy') AND name=N'PK_TblEmpExpensePolicy' AND is_primary_key=1 AND is_disabled=0)
      THEN 1 ELSE 0 END AS ok;`);
    const ok=Number(r.recordset[0]?.ok)===1;
    return {ok,failures:ok?[]:['Employee expense policy schema unavailable']};
  }
};
