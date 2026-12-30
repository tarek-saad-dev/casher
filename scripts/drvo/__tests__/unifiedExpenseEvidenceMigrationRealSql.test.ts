import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import mssql from 'mssql';
vi.mock('server-only',()=>({}));
import {ensureDrvoMigrationRegistryTable,recordDrvoMigration} from '../registry';
import {unifiedExpenseEvidenceMigration as migration,UNIFIED_EXPENSE_EVIDENCE_TABLES as tables,readUnifiedExpenseEvidenceCatalog,UNIFIED_EVIDENCE_CATALOG_SHA256 as pinned} from '../migrations/070-unified-employee-expense-evidence';
const enabled=process.env.CASHER_070_FIXTURE==='1';
const database='CasherUnifiedEvidenceMigrationSmoke',password=process.env.CASHER_070_FIXTURE_PASSWORD;
let pool:mssql.ConnectionPool;
const schema=fs.readFileSync('db/drvo-migrations/070-unified-employee-expense-evidence/schema.sql','utf8');
describe.skipIf(!enabled)('070 exact registered immutable additive migration / isolated SQL',()=>{
  beforeAll(async()=>{
    if(process.env.CI!=='true'||process.env.CASHER_070_NETWORK_NONE!=='1'||!password?.startsWith('QaA!')||password.length!==52)throw Error('Disposable fixture only');
    if(execFileSync('ip',['-o','link','show'],{encoding:'utf8'}).trim().split('\n').map(x=>x.split(': ')[1]).join(',')!=='lo')throw Error('Network namespace not isolated');
    for(const key of ['DB_SERVER','DB_PASSWORD','CLOUD_DB_SERVER','CLOUD_DB_PASSWORD','LOCAL_DB_SERVER','LOCAL_DB_PASSWORD','DRVO_STAGING_DB_PASSWORD'])if(process.env[key]!==undefined)throw Error('Ambient database credentials unavailable');
    pool=await new mssql.ConnectionPool({server:'127.0.0.1',port:1433,user:'sa',password,database,options:{encrypt:false,trustServerCertificate:true},requestTimeout:30000}).connect();
    const marker=await pool.request().query('SELECT DB_NAME() AS db,ID FROM dbo.CasherFixtureMarker');
    expect(marker.recordset).toEqual([{db:database,ID:70}]);
    await ensureDrvoMigrationRegistryTable(pool);
    await pool.request().batch("CREATE TABLE dbo.TblEmpLedgerEntry(ID int PRIMARY KEY,Amount decimal(12,2) NOT NULL,EntryReason nvarchar(40) NOT NULL); INSERT dbo.TblEmpLedgerEntry VALUES(1,125.55,N'legacy fixture'); CREATE TABLE dbo.TblCashMove(ID int PRIMARY KEY,GrandTolal decimal(12,2) NOT NULL); INSERT dbo.TblCashMove VALUES(5,125.55);");
  },60000);
  afterAll(async()=>{if(pool)await pool.close()});
  const snapshot=async()=> (await pool.request().query(`
    SELECT * FROM dbo.TblEmpLedgerEntry ORDER BY ID; SELECT * FROM dbo.TblCashMove ORDER BY ID;
    SELECT OBJECT_NAME(c.object_id) AS TableName,c.column_id,c.name,c.system_type_id,c.max_length,c.precision,c.scale,c.is_nullable
    FROM sys.columns c WHERE c.object_id IN(OBJECT_ID(N'dbo.TblEmpLedgerEntry'),OBJECT_ID(N'dbo.TblCashMove')) ORDER BY TableName,c.column_id;
  `)).recordsets;
  async function counts(executor:mssql.ConnectionPool|mssql.Transaction){
    const r=await (executor instanceof mssql.Transaction ? new mssql.Request(executor) : executor.request()).query(tables.map(n=>'SELECT COUNT_BIG(*) AS [RowCount] FROM dbo.['+n+'];').join('\n'));
    return (r.recordsets as unknown as Array<Array<{RowCount:unknown}>>).map(rows=>Number(rows[0].RowCount));
  }
  it('pins exact catalog, rejects collisions, rolls back a late structural failure, applies then records/replays exact migration',async()=>{
    const before=await snapshot(),ctx={pool,database,appCommitSha:null};
    // First reviewed fixture pass deliberately prints the actual exact catalog
    // digest. A missing pin must fail CI; no migration can commit unpinned.
    const diagnostics:Awaited<ReturnType<typeof readUnifiedExpenseEvidenceCatalog>>[]=[];
    for(let attempt=0;attempt<2;attempt++){
      const diagnostic=new mssql.Transaction(pool);await diagnostic.begin(mssql.ISOLATION_LEVEL.SERIALIZABLE);
      try{
        await new mssql.Request(diagnostic).batch(schema);
        expect(await counts(diagnostic)).toEqual(Array(9).fill(0));
        const actual=await readUnifiedExpenseEvidenceCatalog(diagnostic);
        expect(actual.tableCount).toBe(9);diagnostics.push(actual);
        console.log('UNIFIED_070_CATALOG_PIN',actual.digest,JSON.stringify(actual.sectionDigests));

      }finally{await diagnostic.rollback();}
    }
    expect(diagnostics[0].catalog).toEqual(diagnostics[1].catalog);
    expect(diagnostics[0].digest).toBe(pinned);
    expect(await snapshot()).toEqual(before);
    expect((await readUnifiedExpenseEvidenceCatalog(pool)).tableCount).toBe(0);
    // Late nested compile error after exact DDL; driver rollback prevents partial installation.
    const late=new mssql.Transaction(pool);await late.begin();
    try{
      await expect(new mssql.Request(late).batch(schema+"\nEXEC(N'SELECT NonexistentColumn FROM dbo.EmployeeExpenseAllocationEvent');")).rejects.toThrow();
    }finally{await late.rollback().catch(()=>undefined);}
    expect((await readUnifiedExpenseEvidenceCatalog(pool)).tableCount).toBe(0);
    expect(await snapshot()).toEqual(before);
    // Independently exercise a schema-scoped trigger collision and constraint
    // collision on unrelated tables, before any new evidence table is created.
    await pool.request().batch("CREATE TABLE dbo.FixtureCollision(ID int); EXEC(N'CREATE TRIGGER dbo.EmployeeExpenseAllocationEvent_Immutable ON dbo.FixtureCollision AFTER INSERT AS BEGIN SET NOCOUNT ON; END');");
    const triggerBefore=(await pool.request().query("SELECT OBJECT_DEFINITION(OBJECT_ID(N'dbo.EmployeeExpenseAllocationEvent_Immutable')) AS Definition")).recordset;
    await expect(migration.apply(ctx)).rejects.toThrow('partially collide');
    expect((await pool.request().query("SELECT OBJECT_DEFINITION(OBJECT_ID(N'dbo.EmployeeExpenseAllocationEvent_Immutable')) AS Definition")).recordset).toEqual(triggerBefore);
    expect((await readUnifiedExpenseEvidenceCatalog(pool)).tableCount).toBe(0);
    await pool.request().batch("DROP TRIGGER dbo.EmployeeExpenseAllocationEvent_Immutable; ALTER TABLE dbo.FixtureCollision ADD CONSTRAINT CK_EmployeeExpenseAllocationEvent_IDs CHECK(ID>0);");
    const constraintBefore=(await pool.request().query("SELECT definition,is_disabled,is_not_trusted FROM sys.check_constraints WHERE name=N'CK_EmployeeExpenseAllocationEvent_IDs'")).recordset;
    await expect(migration.apply(ctx)).rejects.toThrow('partially collide');
    expect((await pool.request().query("SELECT definition,is_disabled,is_not_trusted FROM sys.check_constraints WHERE name=N'CK_EmployeeExpenseAllocationEvent_IDs'")).recordset).toEqual(constraintBefore);
    expect((await readUnifiedExpenseEvidenceCatalog(pool)).tableCount).toBe(0);
    expect(await snapshot()).toEqual(before);
    await pool.request().batch("DROP TABLE dbo.FixtureCollision;");
    // Every declared schema-scoped name is explicitly guarded.
    const guard=schema.slice(0,schema.indexOf('CREATE TABLE dbo.EmployeeExpenseAllocationEvent'));
    const declared=[...schema.matchAll(/CREATE TABLE dbo\.(\w+)\s*\(/g),...schema.matchAll(/CONSTRAINT\s+(\w+)\s+(?:PRIMARY KEY|UNIQUE|CHECK|FOREIGN KEY|DEFAULT)/gi),...schema.matchAll(/CREATE OR ALTER TRIGGER dbo\.(\w+)/g)].map(m=>m[1]);
    for(const name of declared)expect(guard).toContain("N'"+name+"'");
    await pool.request().batch("CREATE TABLE dbo.EmployeeExpenseAllocationEvent(ID int);");
    await expect(migration.apply(ctx)).rejects.toThrow('HOLD');
    expect((await readUnifiedExpenseEvidenceCatalog(pool)).tableCount).toBe(1);
    expect(await snapshot()).toEqual(before);
    await pool.request().batch("DROP TABLE dbo.EmployeeExpenseAllocationEvent;");
    await pool.request().batch("INSERT dbo.DrvoSchemaMigration(MigrationId,MigrationKey,Name,Checksum) VALUES(70,N'unified-employee-expense-evidence',N'wrong fixture',REPLICATE(N'0',64));");
    await expect(migration.apply(ctx)).rejects.toThrow('registry identity/checksum conflict');
    expect((await readUnifiedExpenseEvidenceCatalog(pool)).tableCount).toBe(0);
    await pool.request().batch("DELETE dbo.DrvoSchemaMigration WHERE MigrationId=70;");
    await migration.apply(ctx);
    expect(await migration.verify(ctx)).toEqual({ok:true,failures:[]});
    expect(await counts(pool)).toEqual(Array(9).fill(0));
    expect(await snapshot()).toEqual(before);
    // Unregistered-but-complete objects must not silently baseline.
    await expect(migration.apply(ctx)).rejects.toThrow('HOLD');
    await recordDrvoMigration(pool,{migrationId:70,migrationKey:migration.migrationKey,name:migration.name,checksum:migration.checksum,appCommitSha:null,executionMs:1,approvalRef:'disposable-070',backupRef:null});
    await migration.apply(ctx);
    expect(await counts(pool)).toEqual(Array(9).fill(0));
    expect(await snapshot()).toEqual(before);
    const registry=await pool.request().query("SELECT MigrationId,MigrationKey,Checksum,BackupRef FROM dbo.DrvoSchemaMigration WHERE MigrationId=70");
    expect(registry.recordset).toEqual([{MigrationId:70,MigrationKey:migration.migrationKey,Checksum:migration.checksum,BackupRef:null}]);
    // A registered object altered later fails exact contract before any repeat write.
    await pool.request().batch("ALTER TABLE dbo.EmployeeExpenseAllocationEvent ADD FixtureDrift int NULL;");
    expect((await migration.verify(ctx)).ok).toBe(false);
    await expect(migration.apply(ctx)).rejects.toThrow('exact catalog contract');
    expect(await snapshot()).toEqual(before);
    console.log('UNIFIED_070_REGISTERED_PASS',JSON.stringify({checksum:migration.checksum,catalogDigest:pinned,tables:tables.length,legacyUnchanged:true,backup:false}));
  },60000);
});
