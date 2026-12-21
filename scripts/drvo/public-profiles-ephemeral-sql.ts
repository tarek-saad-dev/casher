/** Hosted disposable SQL only. No production or staging credentials. */
import sql from 'mssql';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { verifyPublicProfilesCandidate } from './pending-migrations/public-profiles';
import { loadPublishedBranchRows, loadPublishedBarberRows } from '../../src/lib/publicProfiles/publicProfileReadRepository';
import { writePublicProfile, readPublicProfile } from '../../src/lib/publicProfiles/profileStorage';

async function main() {
  if (process.env.CI !== 'true' || process.env.PUBLIC_PROFILES_EPHEMERAL_SQL !== '1' ||
    process.env.DB_SERVER || process.env.CLOUD_DB_SERVER || process.env.DB_DATABASE ||
    process.env.CLOUD_DB_NAME || !process.env.PUBLIC_PROFILES_TEST_PASSWORD) throw new Error('Disposable CI only');
  const config: sql.config = {
    server: '127.0.0.1', port: 1433, database: 'master', user: 'sa',
    password: process.env.PUBLIC_PROFILES_TEST_PASSWORD,
    options: { encrypt: false, trustServerCertificate: true },
    connectionTimeout: 5000, requestTimeout: 15000, pool: { max: 4, min: 0 },
  };
  let master: sql.ConnectionPool | undefined, db: sql.ConnectionPool | undefined;
  const database = 'public_profiles_ci';
  try {
    for (let i = 0; i < 30; i++) {
      const attempt = new sql.ConnectionPool(config);
      try { master = await attempt.connect(); break; }
      catch { await attempt.close().catch(() => {}); await new Promise(resolve => setTimeout(resolve, 2000)); }
    }
    assert.ok(master);
    assert.equal((await master.request().query("SELECT DB_ID(N'public_profiles_ci') AS id")).recordset[0].id, null);
    await master.request().batch('CREATE DATABASE public_profiles_ci');
    db = await new sql.ConnectionPool({ ...config, database }).connect();
    const identity = (await db.request().query('SELECT DB_NAME() AS db, SUSER_SNAME() AS login')).recordset[0];
    assert.equal(identity.db, database);
    assert.equal(identity.login, 'sa');
    const a = '11111111-1111-4111-8111-111111111111', b = '22222222-2222-4222-8222-222222222222';
    await db.request().batch(`
      CREATE TABLE dbo.Tenant (TenantId UNIQUEIDENTIFIER PRIMARY KEY, Status NVARCHAR(20) NOT NULL);
      CREATE TABLE dbo.Location (TenantId UNIQUEIDENTIFIER NOT NULL, LegacyBranchId INT NOT NULL, Status NVARCHAR(20) NOT NULL,
        PRIMARY KEY(TenantId, LegacyBranchId));
      CREATE TABLE dbo.TenantMembership (TenantId UNIQUEIDENTIFIER, LegacyUserId INT);
      CREATE TABLE dbo.TblEmp (TenantId UNIQUEIDENTIFIER NOT NULL, EmpID INT NOT NULL, EmpName NVARCHAR(100), Job NVARCHAR(30), isActive BIT, PRIMARY KEY(TenantId, EmpID));
      CREATE TABLE dbo.TblBranch (BranchID INT PRIMARY KEY, BranchCode NVARCHAR(64), IsActive BIT, LifecycleStatus NVARCHAR(20), PublicBookingEnabled BIT);
      CREATE TABLE dbo.QueueBookingSettings (BranchID INT PRIMARY KEY, BookingEnabled BIT);
      CREATE TABLE dbo.TblEmpBranchAssignment (EmpID INT, BranchID INT, IsActive BIT, CanReceiveBookings BIT, EffectiveFrom DATE, EffectiveTo DATE NULL);
      INSERT dbo.Tenant VALUES ('${a}',N'active'),('${b}',N'active');
      INSERT dbo.Location VALUES ('${a}',1,N'active'),('${b}',2,N'active');
      INSERT dbo.TenantMembership VALUES ('${a}',10),('${b}',20);
      INSERT dbo.TblEmp VALUES ('${a}',11,N'Barber A',N'Barber',1),('${b}',22,N'Barber B',N'Barber',1);
      INSERT dbo.TblBranch VALUES (1,N'GLEEM',1,N'PUBLIC_LIVE',1),(2,N'OTHER',1,N'PUBLIC_LIVE',1);
      INSERT dbo.QueueBookingSettings VALUES (1,1),(2,1);
      INSERT dbo.TblEmpBranchAssignment VALUES (11,1,1,1,'20260101',NULL),(22,2,1,1,'20260101',NULL);
    `);
    const schema = await readFile('db/pending-drvo-migrations/public-profiles/schema.sql', 'utf8');
    assert.equal((await verifyPublicProfilesCandidate(db)).ok,false);
    await db.request().batch(schema);
    await db.request().batch(schema);
    assert.deepEqual(await verifyPublicProfilesCandidate(db),{ok:true,failures:[]});
    // Deliberately disable a constraint only in the disposable fixture.
    await db.request().batch('ALTER TABLE dbo.BranchPublicProfile NOCHECK CONSTRAINT CK_BranchPublicProfile_Json');
    assert.ok((await verifyPublicProfilesCandidate(db)).failures.includes('check:CK_BranchPublicProfile_Json'));
    await db.request().batch('ALTER TABLE dbo.BranchPublicProfile WITH CHECK CHECK CONSTRAINT CK_BranchPublicProfile_Json');
    assert.deepEqual(await verifyPublicProfilesCandidate(db),{ok:true,failures:[]});
    console.log('PASS: candidate schema verifier rejects missing and untrusted schema');
    const scope = { tenantId: a, branchId: 1 };
    const write = (revision: number, command: Parameters<typeof writePublicProfile>[4]) =>
      writePublicProfile(db!, sql, scope, { userId: 10, expectedRevision: revision }, command);
    assert.deepEqual(await write(0,{action:'draft',profile:{addressEn:'Alexandria'}}),{ok:true,revision:1,published:false});
    assert.equal((await readPublicProfile(db,sql,scope))?.published,false);
    assert.equal((await loadPublishedBranchRows(db,sql,a,[1])).length,0);
    assert.deepEqual(await write(1,{action:'publish'}),{ok:true,revision:2,published:true});
    assert.equal((await readPublicProfile(db,sql,scope))?.published,true);
    assert.equal((await loadPublishedBranchRows(db,sql,a,[1,2])).length,1);
    assert.equal((await loadPublishedBranchRows(db,sql,b,[1])).length,0);
    await db.request().batch('UPDATE dbo.QueueBookingSettings SET BookingEnabled=0 WHERE BranchID=1');
    assert.equal((await loadPublishedBranchRows(db,sql,a,[1])).length,0);
    await db.request().batch('UPDATE dbo.QueueBookingSettings SET BookingEnabled=1 WHERE BranchID=1');
    assert.deepEqual(await write(1,{action:'draft',profile:{addressEn:'stale'}}),{ok:false,code:'conflict'});
    assert.deepEqual(await writePublicProfile(db,sql,{tenantId:b,branchId:1},{userId:20,expectedRevision:0},{action:'draft',profile:{}}),{ok:false,code:'not_found'});
    assert.deepEqual(await writePublicProfile(db,sql,scope,{userId:20,expectedRevision:2},{action:'unpublish'}),{ok:false,code:'not_found'});
    assert.equal(await readPublicProfile(db,sql,{tenantId:b,branchId:1}),null);
    const concurrent = await Promise.all([write(2,{action:'draft',profile:{addressEn:'edit A'}}),write(2,{action:'draft',profile:{addressEn:'edit B'}})]);
    assert.equal(concurrent.filter(x=>x.ok).length,1);
    assert.equal(concurrent.filter(x=>!x.ok && x.code==='conflict').length,1);
    assert.equal((await readPublicProfile(db,sql,scope))?.published,false);
    assert.equal((await loadPublishedBranchRows(db,sql,a,[1])).length,0);
    const barber = {...scope,empId:11};
    assert.deepEqual(await writePublicProfile(db,sql,barber,{userId:10,expectedRevision:0},{action:'draft',profile:{specialtyServiceIds:[9]}},new Set([9])),{ok:true,revision:1,published:false});
    assert.deepEqual(await writePublicProfile(db,sql,barber,{userId:10,expectedRevision:1},{action:'publish'},new Set()),{ok:false,code:'invalid',field:'specialtyServiceIds'});
    assert.deepEqual(await writePublicProfile(db,sql,barber,{userId:10,expectedRevision:1},{action:'publish'},new Set([9])),{ok:true,revision:2,published:true});
    assert.deepEqual(await writePublicProfile(db,sql,{...scope,empId:22},{userId:10,expectedRevision:0},{action:'draft',profile:{}},new Set()),{ok:false,code:'not_found'});
    assert.equal((await loadPublishedBarberRows(db,sql,a,[11,22],'2026-12-07')).length,1);
    assert.equal((await loadPublishedBarberRows(db,sql,b,[11],'2026-12-07')).length,0);
    assert.equal((await loadPublishedBarberRows(db,sql,a,[11],'2025-12-07')).length,0);
    await db.request().batch('UPDATE dbo.TblEmpBranchAssignment SET IsActive=0 WHERE EmpID=11');
    assert.equal((await loadPublishedBarberRows(db,sql,a,[11],'2026-12-07')).length,0);
    assert.equal(await readPublicProfile(db,sql,barber),null);
    const audit = await db.request().query('SELECT COUNT(*) AS n FROM dbo.PublicProfileRevisionAudit');
    assert.equal(audit.recordset[0].n,5);
    // Force audit failure and verify the profile update is rolled back with it.
    await db.request().batch("INSERT dbo.PublicProfileRevisionAudit(TenantId,BranchId,Revision,ActorUserId,Action) VALUES ('"+a+"',1,4,10,N'draft')");
    await assert.rejects(()=>write(3,{action:'draft',profile:{addressEn:'must roll back'}}));
    assert.equal((await readPublicProfile(db,sql,scope))?.revision,3);
    // Empty draft is allowed but cannot be approved. Test on a separate branch
    // owned by the second disposable tenant, after original audit assertions.
    const blank = {tenantId:b,branchId:2};
    assert.deepEqual(await writePublicProfile(db,sql,blank,{userId:20,expectedRevision:0},{action:'draft',profile:{}}),{ok:true,revision:1,published:false});
    assert.deepEqual(await writePublicProfile(db,sql,blank,{userId:20,expectedRevision:1},{action:'publish'}),{ok:false,code:'invalid',field:'emptyProfile'});
    assert.equal((await readPublicProfile(db,sql,blank))?.revision,1);
    assert.equal((await loadPublishedBranchRows(db,sql,b,[2])).length,0);
    const blankBarber={...blank,empId:22};
    assert.deepEqual(await writePublicProfile(db,sql,blankBarber,{userId:20,expectedRevision:0},{action:'draft',profile:{}}),{ok:true,revision:1,published:false});
    assert.deepEqual(await writePublicProfile(db,sql,blankBarber,{userId:20,expectedRevision:1},{action:'publish'}),{ok:false,code:'invalid',field:'emptyProfile'});
    assert.equal((await loadPublishedBarberRows(db,sql,b,[22],'2026-12-07')).length,0);
    console.log('PASS: empty drafts cannot be published');
    console.log('PASS: additive repeatable schema, ownership, draft/publish, optimistic concurrency, stale specialty rejection, audit rollback and live public visibility');
  } finally {
    await db?.close().catch(()=>{});
    await master?.close().catch(()=>{});
    // Service container and its fixture database are destroyed by the hosted runner.
  }
}
main().catch(err=>{console.error(err);process.exitCode=1;});
