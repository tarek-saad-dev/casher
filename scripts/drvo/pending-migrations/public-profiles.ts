import path from 'node:path';
import type { ConnectionPool } from 'mssql';
import { checksumFile } from '../checksum';
import type { DrvoMigrationControlMetadata, DrvoMigrationVerifyResult } from '../types';

/** Review candidate only: intentionally no migration ID, apply function or manifest registration. */
export const PUBLIC_PROFILES_CANDIDATE = {
  migrationKey: 'public-profiles',
  name: 'Tenant-scoped approved public branch and barber profiles',
  dependencies: ['platform-core', 'master-data-tenancy', 'booking-prerequisites'],
  checksum: checksumFile(path.join(__dirname, '..', '..', '..', 'db', 'pending-drvo-migrations', 'public-profiles', 'schema.sql')),
  control: {
    kind: 'schema', risk: 'MEDIUM', requiresBackup: true, lockProfile: 'short',
    rollbackStrategy: 'Disable all three public profile flags and restore prior application release. Preserve profile and audit tables; never drop or rewrite stored profiles as part of rollback.',
  } satisfies DrvoMigrationControlMetadata,
};

const common = [
  ['TenantId','uniqueidentifier',16,false,false],
  ['BranchId','int',4,false,false],
  ['ProfileJson','nvarchar',8000,false,false],
  ['Published','bit',1,false,false],
  ['Revision','int',4,false,false],
  ['UpdatedAtUtc','datetime2',7,false,false],
  ['UpdatedByUserId','int',4,false,false],
] as const;
const expectedColumns = {
  BranchPublicProfile: common,
  BarberPublicProfile: [...common,['EmpId','int',4,false,false] as const],
  PublicProfileRevisionAudit: [
    ['AuditId','bigint',8,false,true], ['TenantId','uniqueidentifier',16,false,false],
    ['BranchId','int',4,false,false], ['EmpId','int',4,true,false], ['Revision','int',4,false,false],
    ['ActorUserId','int',4,false,false], ['Action','nvarchar',24,false,false], ['OccurredAtUtc','datetime2',7,false,false],
  ],
} as const;
const indexes = [
  ['BranchPublicProfile','PK_BranchPublicProfile','TenantId,BranchId',true],
  ['BarberPublicProfile','PK_BarberPublicProfile','TenantId,BranchId,EmpId',true],
  ['PublicProfileRevisionAudit','PK_PublicProfileRevisionAudit','AuditId',true],
  ['PublicProfileRevisionAudit','UX_PublicProfileRevisionAudit_Revision','TenantId,BranchId,EmpId,Revision',false],
] as const;
const foreignKeys = [
  ['BranchPublicProfile','FK_BranchPublicProfile_Location','Location','TenantId,BranchId','TenantId,LegacyBranchId'],
  ['BarberPublicProfile','FK_BarberPublicProfile_Location','Location','TenantId,BranchId','TenantId,LegacyBranchId'],
  ['BarberPublicProfile','FK_BarberPublicProfile_Employee','TblEmp','TenantId,EmpId','TenantId,EmpID'],
] as const;
const checks = [
  ['BranchPublicProfile','Json'],['BranchPublicProfile','Revision'],['BranchPublicProfile','Actor'],
  ['BarberPublicProfile','Json'],['BarberPublicProfile','Revision'],['BarberPublicProfile','Actor'],
  ['PublicProfileRevisionAudit','Action'],['PublicProfileRevisionAudit','Ids'],
] as const;
const tableList = "N'BranchPublicProfile',N'BarberPublicProfile',N'PublicProfileRevisionAudit'";

/** Reads system catalogs only. Reject missing, partial or incompatible schema.
 * Never interprets existence alone as migration admission or verifies business data. */
export async function verifyPublicProfilesCandidate(pool: ConnectionPool): Promise<DrvoMigrationVerifyResult> {
  const failures: string[]=[];
  const result=await pool.request().query(`
    SELECT t.name AS tableName,c.name AS columnName,ty.name AS typeName,c.max_length AS maxLength,
      c.is_nullable AS nullable,c.is_identity AS identityColumn,c.is_computed AS computed
    FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id
    JOIN sys.columns c ON c.object_id=t.object_id JOIN sys.types ty ON ty.user_type_id=c.user_type_id
    WHERE s.name=N'dbo' AND t.name IN (${tableList});
    SELECT t.name AS tableName,i.name AS indexName,i.is_primary_key AS primaryKey,c.name AS columnName,ic.key_ordinal AS ordinal
    FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id
    JOIN sys.indexes i ON i.object_id=t.object_id
    JOIN sys.index_columns ic ON ic.object_id=i.object_id AND ic.index_id=i.index_id
    JOIN sys.columns c ON c.object_id=ic.object_id AND c.column_id=ic.column_id
    WHERE s.name=N'dbo' AND t.name IN (${tableList}) AND i.is_unique=1
      AND i.is_disabled=0 AND i.has_filter=0 AND i.is_hypothetical=0 AND ic.key_ordinal>0;
    SELECT t.name AS tableName,f.name AS fkName,rt.name AS refTable,c.name AS columnName,rc.name AS refColumn,fk.constraint_column_id AS ordinal
    FROM sys.foreign_keys f JOIN sys.tables t ON t.object_id=f.parent_object_id
    JOIN sys.tables rt ON rt.object_id=f.referenced_object_id
    JOIN sys.foreign_key_columns fk ON fk.constraint_object_id=f.object_id
    JOIN sys.columns c ON c.object_id=t.object_id AND c.column_id=fk.parent_column_id
    JOIN sys.columns rc ON rc.object_id=rt.object_id AND rc.column_id=fk.referenced_column_id
    WHERE SCHEMA_NAME(t.schema_id)=N'dbo' AND SCHEMA_NAME(rt.schema_id)=N'dbo' AND t.name IN (${tableList})
      AND f.is_disabled=0 AND f.is_not_trusted=0 AND f.delete_referential_action=0 AND f.update_referential_action=0;
    SELECT t.name AS tableName,c.name AS checkName
    FROM sys.check_constraints c JOIN sys.tables t ON t.object_id=c.parent_object_id
    WHERE SCHEMA_NAME(t.schema_id)=N'dbo' AND t.name IN (${tableList}) AND c.is_disabled=0 AND c.is_not_trusted=0;
  `);
  const [cols,idx,fks,ck]=result.recordsets as unknown as Record<string,unknown>[][];
  for(const [table,fields] of Object.entries(expectedColumns)){
    for(const [name,type,length,nullable,identity] of fields){
      const row=cols.find(r=>r.tableName===table&&r.columnName===name);
      if(!row||row.typeName!==type||Number(row.maxLength)!==length||Boolean(row.nullable)!==nullable||
        Boolean(row.identityColumn)!==identity||Boolean(row.computed))failures.push('column:'+table+'.'+name);
    }
  }
  const ordered=(rows:Record<string,unknown>[],field:string)=>rows.slice().sort((a,b)=>Number(a.ordinal)-Number(b.ordinal)).map(r=>r[field]).join(',');
  for(const [table,name,columns,pk] of indexes){
    const rows=idx.filter(r=>r.tableName===table&&r.indexName===name&&Boolean(r.primaryKey)===pk);
    if(ordered(rows,'columnName')!==columns)failures.push('index:'+name);
  }
  for(const [table,name,ref,columns,refs] of foreignKeys){
    const rows=fks.filter(r=>r.tableName===table&&r.fkName===name&&r.refTable===ref);
    if(ordered(rows,'columnName')!==columns||ordered(rows,'refColumn')!==refs)failures.push('foreign-key:'+name);
  }
  for(const [table,suffix] of checks){
    const name='CK_'+table+'_'+suffix;
    if(!ck.some(r=>r.tableName===table&&r.checkName===name))failures.push('check:'+name);
  }
  return {ok:failures.length===0,failures};
}
