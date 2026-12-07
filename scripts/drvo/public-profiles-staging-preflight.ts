/**
 * Metadata-only staging diagnostic. Never applies migration, creates fixtures,
 * reads profile/business records or connects to production.
 * A passing diagnostic is not staging E2E acceptance.
 */
import sql from 'mssql';
import { DRVO_MIGRATIONS, assertDrvoMigrationManifestValid } from './migrations';
import { checksumFile, isAcceptedChecksum } from './checksum';

const prerequisites: Record<string, string[]> = {
  Tenant: ['TenantId','Status'],
  Location: ['TenantId','LegacyBranchId','Status'],
  TenantMembership: ['TenantId','LegacyUserId'],
  TblBranch: ['BranchID','BranchCode','IsActive','LifecycleStatus','PublicBookingEnabled'],
  QueueBookingSettings: ['BranchID','BookingEnabled'],
  TblEmp: ['TenantId','EmpID','EmpName','Job','isActive'],
  TblEmpBranchAssignment: ['EmpID','BranchID','IsActive','CanReceiveBookings','EffectiveFrom','EffectiveTo'],
};
const candidate: Record<string,string[]> = {
  BranchPublicProfile: ['TenantId','BranchId','ProfileJson','Published','Revision','UpdatedAtUtc','UpdatedByUserId'],
  BarberPublicProfile: ['TenantId','BranchId','EmpId','ProfileJson','Published','Revision','UpdatedAtUtc','UpdatedByUserId'],
  PublicProfileRevisionAudit: ['AuditId','TenantId','BranchId','EmpId','Revision','ActorUserId','Action','OccurredAtUtc'],
};
type Column = { tableName:string; columnName:string };
type IndexColumn = { tableName:string; indexName:string; columnName:string; ordinal:number };
function hasKey(rows: IndexColumn[], table: string, columns: string[]) {
  const indexes = new Map<string,string[]>();
  for(const row of rows) {
    if(row.tableName!==table) continue;
    const list=indexes.get(row.indexName)??[];
    list[row.ordinal-1]=row.columnName;
    indexes.set(row.indexName,list);
  }
  return [...indexes.values()].some(list=>list.length===columns.length&&columns.every((col,i)=>list[i]===col));
}

async function main() {
  if(process.env.CI !== 'true' || process.env.PUBLIC_PROFILES_STAGING_PLAN_ONLY !== '1' ||
    process.env.DRVO_STAGING_DB_SERVER !== '127.0.0.1' ||
    process.env.DRVO_STAGING_DB_PORT !== '14330' || !process.env.DRVO_STAGING_DB_PASSWORD ||
    ['DB_SERVER','DB_DATABASE','DB_NAME','CLOUD_DB_SERVER','CLOUD_DB_NAME','LOCAL_DB_NAME','LOCAL_DB_SERVER'].some(k=>Boolean(process.env[k]))) {
    throw new Error('Dedicated CI staging tunnel only; ambient DB configuration refused');
  }
  const pool = await new sql.ConnectionPool({
    server:'127.0.0.1',port:14330,database:'last132_agent',user:'drvo_agent',
    password:process.env.DRVO_STAGING_DB_PASSWORD,
    options:{encrypt:false,trustServerCertificate:true},
    connectionTimeout:10000,requestTimeout:15000,pool:{max:1,min:0},
  }).connect();
  try {
    const identity=(await pool.request().query('SELECT DB_NAME() AS db, SUSER_SNAME() AS login')).recordset[0];
    if(identity.db!=='last132_agent'||String(identity.login).toLowerCase()!=='drvo_agent')throw new Error('Wrong staging identity');
    console.log('PASS: staging identity last132_agent / drvo_agent');
    assertDrvoMigrationManifestValid();
    const blockers:string[]=[];
    const columns=(await pool.request().query(`
      SELECT t.name AS tableName,c.name AS columnName
      FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id
      JOIN sys.columns c ON c.object_id=t.object_id
      WHERE s.name=N'dbo' AND t.name IN
        (N'Tenant',N'Location',N'TenantMembership',N'TblBranch',N'QueueBookingSettings',N'TblEmp',N'TblEmpBranchAssignment',
         N'BranchPublicProfile',N'BarberPublicProfile',N'PublicProfileRevisionAudit')
    `)).recordset as Column[];
    const existing=new Set(columns.map(c=>c.tableName+'.'+c.columnName));
    for(const [table,names] of Object.entries(prerequisites))for(const name of names)if(!existing.has(table+'.'+name))blockers.push('prerequisite:'+table+'.'+name);
    const indexes=(await pool.request().query(`
      SELECT t.name AS tableName,i.name AS indexName,c.name AS columnName,ic.key_ordinal AS ordinal
      FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id
      JOIN sys.indexes i ON i.object_id=t.object_id
      JOIN sys.index_columns ic ON ic.object_id=i.object_id AND ic.index_id=i.index_id
      JOIN sys.columns c ON c.object_id=ic.object_id AND c.column_id=ic.column_id
      WHERE s.name=N'dbo' AND t.name IN (N'Location',N'TblEmp')
        AND i.is_unique=1 AND i.is_disabled=0 AND i.has_filter=0 AND ic.key_ordinal>0
    `)).recordset as IndexColumn[];
    if(!hasKey(indexes,'Location',['TenantId','LegacyBranchId']))blockers.push('missing-location-composite-key');
    if(!hasKey(indexes,'TblEmp',['TenantId','EmpID']))blockers.push('missing-employee-composite-key');
    for(const [table,names] of Object.entries(candidate))for(const name of names)if(!existing.has(table+'.'+name))blockers.push('candidate-column:'+table+'.'+name);
    const ledger=(await pool.request().query('SELECT MigrationId,MigrationKey,Checksum FROM dbo.DrvoSchemaMigration ORDER BY MigrationId')).recordset.map(r=>({id:Number(r.MigrationId),key:String(r.MigrationKey),checksum:String(r.Checksum).toLowerCase()}));
    if(!ledger.every(r=>Number.isSafeInteger(r.id)&&r.id>0&&/^[a-z0-9-]{1,64}$/.test(r.key)&&/^[a-f0-9]{64}$/.test(r.checksum)))throw new Error('Invalid ledger metadata');
    const defs=new Map(DRVO_MIGRATIONS.map(m=>[m.migrationId,m]));
    const applied=new Map(ledger.map(r=>[r.id,r]));
    if(applied.size!==ledger.length||new Set(ledger.map(r=>r.key)).size!==ledger.length)blockers.push('duplicate-applied-identity');
    for(const row of ledger){
      const def=defs.get(row.id);
      if(!def||def.migrationKey!==row.key)blockers.push('unknown-or-conflicting-applied:'+row.id);
      else if(!isAcceptedChecksum(def,row.checksum))blockers.push('checksum-mismatch:'+row.id);
    }
    for(const def of DRVO_MIGRATIONS)if(!applied.has(def.migrationId))blockers.push('not-applied:'+def.migrationId);
    const digest=checksumFile('db/pending-drvo-migrations/public-profiles/schema.sql');
    const registered=DRVO_MIGRATIONS.find(m=>m.migrationKey==='public-profiles'&&m.checksum===digest);
    if(!registered)blockers.push('candidate-not-canonically-registered');
    else if(applied.get(registered.migrationId)?.checksum!==digest)blockers.push('candidate-not-exactly-applied');
    const lastId=Math.max(0,...ledger.map(r=>r.id),...DRVO_MIGRATIONS.map(m=>m.migrationId));
    for(let id=1;id<=lastId;id++)if(!defs.has(id))blockers.push('manifest-gap:'+id);
    console.log('PUBLIC_PROFILES_PREFLIGHT '+JSON.stringify({
      mode:'read-only',candidateChecksum:digest,registeredId:registered?.migrationId??null,
      prerequisiteCompatible:!blockers.some(b=>b.startsWith('prerequisite:')||b.startsWith('missing-')),
      maxAppliedId:Math.max(0,...ledger.map(r=>r.id)),ready:false,
      blockers, note:'Diagnostic only: requires registered migration, schema verification and staging E2E before activation',
    }));
    console.log('PASS: metadata diagnostic completed; zero schema/business writes');
  }finally{await pool.close();}
}
main().catch(err=>{console.error('Public profiles preflight failed:',err instanceof Error?err.name:'unknown');process.exitCode=1;});
