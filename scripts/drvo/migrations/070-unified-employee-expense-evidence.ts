import path from 'path';
import fs from 'fs';
import {createHash} from 'node:crypto';
import {Request,Transaction,ISOLATION_LEVEL,type ConnectionPool} from 'mssql';
import {checksumFile} from '../checksum';
import type {DrvoMigrationDefinition} from '../types';

export const UNIFIED_EXPENSE_EVIDENCE_TABLES=["EmployeeExpenseAllocationEvent","EmployeeExpenseAllocationSource","EmployeeExpenseAllocationLine","EmployeeExpensePayrollDeductionRevision","EmployeeExpensePayrollDeductionLine","EmployeeExpenseOrdinaryCreditRevision","EmployeeExpenseOrdinaryCreditRevisionLine","EmployeeExpenseAttendanceNotice","EmployeeExpenseManualTargetRequest"] as const;
const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','070-unified-employee-expense-evidence','schema.sql');
const KEY='unified-employee-expense-evidence';
const ID=70;

// Must be pinned from the exact disposable SQL fixture before review/apply.
// An absent pin blocks the migration rather than accepting a merely similar schema.
export const UNIFIED_EVIDENCE_CATALOG_SHA256='126f0d15fe04274448d69e730a1f4959fec078e9a6aa2cc9d818f29c945d4c59';
const CHECKSUM=checksumFile(SCHEMA);
const quoted=UNIFIED_EXPENSE_EVIDENCE_TABLES.map(n=>"N'"+n+"'").join(',');
const tableScope="s.name=N'dbo' AND t.name IN("+quoted+")";
type Exec=ConnectionPool|Transaction;
const request=(executor:Exec)=>(executor instanceof Transaction ? new Request(executor) : executor.request());
function canonical(value:unknown):unknown{
 if(typeof value==='string')return value.replace(/\r\n/g,'\n').split('\n').map(line=>line.trimEnd()).join('\n').trim();
 if(Array.isArray(value))return value.map(canonical);
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value as Record<string,unknown>).map(([key,v])=>[key,canonical(v)]));
 return value;
}
/** Read-only digest of exact catalog contract, no business data or environment IDs. */
export async function readUnifiedExpenseEvidenceCatalog(executor:Exec){
 const r=await request(executor).query(`
 SELECT t.name AS TableName FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id WHERE ${tableScope} ORDER BY t.name;
 SELECT t.name AS TableName,c.column_id AS Ordinal,c.name AS ColumnName,ty.name AS TypeName,c.system_type_id AS SystemType,
   c.max_length AS MaxLength,c.precision AS PrecisionValue,c.scale AS ScaleValue,c.is_nullable AS Nullable,c.is_identity AS IdentityColumn,c.is_computed AS Computed,
   CONVERT(nvarchar(100),ic.seed_value) AS IdentitySeed,CONVERT(nvarchar(100),ic.increment_value) AS IdentityIncrement,
   dc.name AS DefaultName,dc.definition AS DefaultDefinition
 FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id JOIN sys.columns c ON c.object_id=t.object_id
 JOIN sys.types ty ON ty.user_type_id=c.user_type_id LEFT JOIN sys.identity_columns ic ON ic.object_id=c.object_id AND ic.column_id=c.column_id
 LEFT JOIN sys.default_constraints dc ON dc.object_id=c.default_object_id WHERE ${tableScope} ORDER BY t.name,c.column_id;
 SELECT t.name AS TableName,ck.name AS ConstraintName,ck.definition AS Definition,ck.is_disabled AS Disabled,ck.is_not_trusted AS NotTrusted
 FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id JOIN sys.check_constraints ck ON ck.parent_object_id=t.object_id
 WHERE ${tableScope} ORDER BY t.name,ck.name;
 SELECT t.name AS TableName,
   CASE WHEN i.is_primary_key=1 AND EXISTS(SELECT 1 FROM sys.key_constraints kc WHERE kc.parent_object_id=i.object_id AND kc.unique_index_id=i.index_id AND kc.is_system_named=1) THEN N'<system-primary-key>' ELSE i.name END AS IndexName,
   i.type_desc AS IndexType,i.is_unique AS UniqueIndex,i.is_primary_key AS PrimaryKey,i.is_unique_constraint AS UniqueConstraint,
   i.is_disabled AS Disabled,i.has_filter AS HasFilter,i.filter_definition AS FilterDefinition,i.ignore_dup_key AS IgnoreDuplicate,
   ic.key_ordinal AS KeyOrdinal,ic.index_column_id AS IndexOrdinal,c.name AS ColumnName,ic.is_descending_key AS Descending,ic.is_included_column AS Included
 FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id JOIN sys.indexes i ON i.object_id=t.object_id AND i.name IS NOT NULL
 JOIN sys.index_columns ic ON ic.object_id=i.object_id AND ic.index_id=i.index_id
 JOIN sys.columns c ON c.object_id=ic.object_id AND c.column_id=ic.column_id WHERE ${tableScope} ORDER BY t.name,i.name,ic.index_column_id;
 SELECT t.name AS TableName,f.name AS ForeignKeyName,f.is_disabled AS Disabled,f.is_not_trusted AS NotTrusted,
   f.delete_referential_action_desc AS DeleteAction,f.update_referential_action_desc AS UpdateAction,fc.constraint_column_id AS Ordinal,
   pc.name AS ParentColumn,rs.name AS ReferenceSchema,rt.name AS ReferenceTable,rc.name AS ReferenceColumn
 FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id JOIN sys.foreign_keys f ON f.parent_object_id=t.object_id
 JOIN sys.foreign_key_columns fc ON fc.constraint_object_id=f.object_id
 JOIN sys.columns pc ON pc.object_id=fc.parent_object_id AND pc.column_id=fc.parent_column_id
 JOIN sys.tables rt ON rt.object_id=fc.referenced_object_id JOIN sys.schemas rs ON rs.schema_id=rt.schema_id
 JOIN sys.columns rc ON rc.object_id=fc.referenced_object_id AND rc.column_id=fc.referenced_column_id
 WHERE ${tableScope} ORDER BY t.name,f.name,fc.constraint_column_id;
 SELECT t.name AS TableName,tr.name AS TriggerName,tr.is_disabled AS Disabled,tr.is_instead_of_trigger AS InsteadOf,OBJECT_DEFINITION(tr.object_id) AS Definition
 FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id JOIN sys.triggers tr ON tr.parent_id=t.object_id
 WHERE ${tableScope} ORDER BY t.name,tr.name;`);
 const sets=r.recordsets as unknown[][];
 const tableCount=sets[0]?.length??0;
 const catalog=canonical(sets) as unknown[][];
 const sectionDigests=catalog.map(rows=>createHash('sha256').update(JSON.stringify(rows),'utf8').digest('hex'));
 const digest=createHash('sha256').update(JSON.stringify(catalog),'utf8').digest('hex');
 return {tableCount,digest,sectionDigests,catalog};
}
async function verifyExecutor(executor:Exec){
 const actual=await readUnifiedExpenseEvidenceCatalog(executor);
 const ok=actual.tableCount===UNIFIED_EXPENSE_EVIDENCE_TABLES.length&&/^[0-9a-f]{64}$/.test(UNIFIED_EVIDENCE_CATALOG_SHA256)&&actual.digest===UNIFIED_EVIDENCE_CATALOG_SHA256;
 return {ok,failures:ok?[]:['Unified expense evidence exact catalog contract unverified: tableCount='+actual.tableCount+' digest='+actual.digest]};
}
export const unifiedExpenseEvidenceMigration:DrvoMigrationDefinition={
 migrationId:ID,migrationKey:KEY,name:'Immutable employee expense source evidence (no backfill or activation)',
 dependencies:['treasury-movement-registry','casher-accounting-additive-v1','employee-expense-policy'],
 checksum:CHECKSUM,
 control:{kind:'schema',risk:'LOW',requiresBackup:false,lockProfile:'short',
  rollbackStrategy:'Retain all nine empty additive tables; do not drop evidence or mutate existing accounting rows. Keep the feature hard OFF until distinct scoped readiness and approval. Partial/unregistered collisions HOLD; no baseline and no backfill.'},
 async apply(ctx){
  const tx=new Transaction(ctx.pool);await tx.begin(ISOLATION_LEVEL.SERIALIZABLE);
  try{
   const existing=await request(tx).input('id',ID).input('key',KEY).query('SELECT MigrationId,MigrationKey,Checksum FROM dbo.DrvoSchemaMigration WITH(UPDLOCK,HOLDLOCK) WHERE MigrationId=@id OR MigrationKey=@key;');
   if(existing.recordset.length){
    const row=existing.recordset[0];
    if(existing.recordset.length!==1||row.MigrationId!==ID||row.MigrationKey!==KEY||row.Checksum!==CHECKSUM)throw Error('070 registry identity/checksum conflict');
    const exact=await verifyExecutor(tx);if(!exact.ok)throw Error(exact.failures.join('; '));
    await tx.commit();return;
   }
   const prior=await readUnifiedExpenseEvidenceCatalog(tx);
   if(prior.tableCount!==0)throw Error('070 evidence schema exists without exact registry record; HOLD, no baseline');
   await request(tx).batch(fs.readFileSync(SCHEMA,'utf8'));
   const exact=await verifyExecutor(tx);if(!exact.ok)throw Error(exact.failures.join('; '));
   const counts=await request(tx).query(UNIFIED_EXPENSE_EVIDENCE_TABLES.map(n=>'SELECT COUNT_BIG(*) AS [RowCount] FROM dbo.['+n+'];').join('\n'));
   if((counts.recordsets as Array<Array<{RowCount:unknown}>>).some(rows=>rows.length!==1||Number(rows[0].RowCount)!==0))throw Error('070 newly created evidence tables unexpectedly populated');
   await tx.commit();
  }catch(error){try{await tx.rollback();}catch{/* retain original error */}throw error;}
 },
 async verify(ctx){return verifyExecutor(ctx.pool);},
};
