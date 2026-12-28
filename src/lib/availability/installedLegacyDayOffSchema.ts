/**
 * Explicit installed legacy day-off storage variant, not an error fallback.
 * A missing object is accepted only with owner-grade catalog proof: dbo, or
 * database metadata and security visibility with no metadata-related DENY on
 * any current token principal. Schema VIEW DEFINITION alone is insufficient;
 * a present incomplete or non-table object, or unknown visibility, is denied.
 * Canonical attendance, overrides and daily adjustments are always read separately.
 */
import 'server-only';
import type { Transaction } from 'mssql';
export async function readInstalledLegacyDayOffSchema(tx:Pick<Transaction,'request'>):Promise<'present'|'absent'>{
  const r=await tx.request().query<{State:number}>(`
    SELECT CASE
      WHEN OBJECT_ID(N'dbo.TblEmpDayOff',N'U') IS NOT NULL
       AND 3=(SELECT COUNT(*) FROM sys.columns c JOIN sys.types t ON t.user_type_id=c.user_type_id
         WHERE c.object_id=OBJECT_ID(N'dbo.TblEmpDayOff',N'U')
         AND ((c.name=N'EmpID' AND t.name=N'int' AND c.max_length=4)
           OR (c.name=N'OffDate' AND t.name=N'date')
           OR (c.name=N'IsDeleted' AND t.name=N'bit' AND c.max_length=1)))
      THEN 1
      WHEN OBJECT_ID(N'dbo.TblEmpDayOff') IS NULL
       AND (USER_NAME()=N'dbo' OR (
         HAS_PERMS_BY_NAME(DB_NAME(),N'DATABASE',N'VIEW DEFINITION')=1
         AND HAS_PERMS_BY_NAME(DB_NAME(),N'DATABASE',N'VIEW SECURITY DEFINITION')=1
         AND NOT EXISTS(SELECT 1 FROM sys.database_permissions p
           INNER JOIN sys.user_token tok ON tok.principal_id=p.grantee_principal_id
           WHERE p.state=N'D' AND p.permission_name IN(N'VIEW DEFINITION',N'VIEW SECURITY DEFINITION',N'CONTROL',N'VIEW ANY DEFINITION'))
       ))
      THEN 0 ELSE -1 END AS State
  `);
  if(r.recordset.length!==1)throw Error('SCHEDULE_SCHEMA_UNPROVEN');
  if(r.recordset[0].State===1)return 'present';
  if(r.recordset[0].State===0)return 'absent';
  throw Error('SCHEDULE_SCHEMA_UNPROVEN');
}
