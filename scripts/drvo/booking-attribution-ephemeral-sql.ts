/** Dedicated disposable SQL Server fixture. Never run against staging or production. */
import Module from 'node:module';
import sql from 'mssql';
import assert from 'node:assert/strict';
import { DISPOSABLE_GROWTH_LOCATION_SQL } from './fixtures/disposable-growth-location';
import { bookingMarketingAttributionMigration as migration } from './migrations/039-booking-marketing-attribution';
import { isBookingMarketingSchemaReady } from '../../src/lib/booking/bookingMarketingSchema';
import { insertBookingHead } from '../../src/lib/booking/insertBookingHead';
import { prepareBookingMarketingJson } from '../../src/lib/booking/prepareBookingMarketingJson';

const dbName = 'booking_attribution_ci';
async function main() {
  if (process.env.CI !== 'true' || process.env.BOOKING_ATTRIBUTION_EPHEMERAL_SQL !== '1' ||
      process.env.DB_SERVER || process.env.CLOUD_DB_SERVER || process.env.DB_DATABASE ||
      process.env.CLOUD_DB_NAME || !process.env.BOOKING_ATTRIBUTION_TEST_PASSWORD) {
    throw new Error('Disposable CI SQL fixture only; configured business database refused');
  }
  const config: sql.config = {
    server:'127.0.0.1', port:1433, database:'master', user:'sa',
    password:process.env.BOOKING_ATTRIBUTION_TEST_PASSWORD,
    options:{encrypt:false,trustServerCertificate:true},
    connectionTimeout:5000, requestTimeout:10000, pool:{max:2,min:0},
  };
  let master: sql.ConnectionPool | undefined;
  let db: sql.ConnectionPool | undefined;
  try {
    for (let i=0;i<30;i++) {
      const attempt = new sql.ConnectionPool(config);
      try { master = await attempt.connect(); break; }
      catch { await attempt.close().catch(()=>{}); await new Promise(resolve=>setTimeout(resolve,2000)); }
    }
    if (!master) throw new Error('Disposable SQL server did not start');
    // A preexisting database is a blocker, not a cleanup target.
    const existing = await master.request().query("SELECT DB_ID(N'booking_attribution_ci') AS id");
    assert.equal(existing.recordset[0].id,null);
    await master.request().batch('CREATE DATABASE booking_attribution_ci');
    db = await new sql.ConnectionPool({...config,database:dbName}).connect();
    const identity = await db.request().query('SELECT DB_NAME() AS name, SUSER_SNAME() AS login');
    assert.equal(identity.recordset[0].name,dbName);
    assert.equal(identity.recordset[0].login,'sa');
    await db.request().batch(`
      CREATE TABLE dbo.Bookings (
        BookingID INT IDENTITY(1,1) PRIMARY KEY,
        ClientID INT NOT NULL, AssignedEmpID INT NOT NULL,
        BookingDate DATE NOT NULL, StartTime VARCHAR(8) NOT NULL, EndTime VARCHAR(8) NOT NULL,
        Status NVARCHAR(20) NOT NULL, Source NVARCHAR(20) NOT NULL, Notes NVARCHAR(500) NULL,
        BookingCode NVARCHAR(64) NOT NULL UNIQUE, CreatedByUserID INT NOT NULL, BranchID INT NOT NULL,
        PublicWorkDate DATE NOT NULL, PublicDayOffset TINYINT NOT NULL,
        AbsoluteStartUtc DATETIME2 NOT NULL, AbsoluteEndUtc DATETIME2 NOT NULL,
        PlanFingerprint NVARCHAR(128) NULL, IdempotencyRequestID BIGINT NULL,
        ConvertedInvID INT NULL, ConvertedInvType NVARCHAR(20) NULL
      );
      ${DISPOSABLE_GROWTH_LOCATION_SQL}
      INSERT dbo.Location (TenantId,LegacyBranchId) VALUES ('11111111-1111-4111-8111-111111111111',1),('22222222-2222-4222-8222-222222222222',2);
    `);
    const write = async (tx: sql.Transaction, code:string, value:string|null) => {
      const start = new Date('2026-12-07T11:00:00Z');
      const end = new Date('2026-12-07T11:30:00Z');
      const request = new sql.Request(tx)
        .input('clientId',sql.Int,1).input('empId',sql.Int,1)
        .input('bDate',sql.Date,start).input('sTime',sql.VarChar,'13:00:00').input('eTime',sql.VarChar,'13:30:00')
        .input('source',sql.NVarChar,'online').input('notes',sql.NVarChar,null)
        .input('code',sql.NVarChar,code).input('branchId',sql.Int,1)
        .input('workDate',sql.Date,start).input('dayOffset',sql.TinyInt,0)
        .input('absStart',sql.DateTime2,start).input('absEnd',sql.DateTime2,end)
        .input('planFp',sql.NVarChar(128),null).input('idemReqId',sql.BigInt,null)
        .input('createdBy',sql.Int,0);
      return Number((await insertBookingHead(request,value)).recordset[0].BookingID);
    };
    const first = new sql.Transaction(db);
    await first.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try { await write(first,'LEGACY',null); await first.commit(); }
    catch(err) { await first.rollback().catch(()=>{}); throw err; }
    console.log('PASS: legacy INSERT succeeds before additive migration');
    const ctx = {pool:db,database:dbName,appCommitSha:null};
    const now = Date.UTC(2026,11,7,10);
    const touch = {source:'google',medium:'organic',campaign:'gbp_gleem',content:'booking_button',landingPath:'/branches/gleem',capturedAt:now};
    const value = {version:1,firstTouch:touch,lastTouch:touch};
    const pool = db;
    const schemaReady = () => isBookingMarketingSchemaReady(pool);
    assert.equal(await schemaReady(),false);
    assert.equal((await migration.verify(ctx)).ok,false);
    assert.equal(await prepareBookingMarketingJson({enabled:true,value,now,schemaReady}),null);
    console.log('PASS: shared runtime and migration verifier refuse pre-migration schema');
    await migration.apply(ctx);
    await migration.apply(ctx);
    assert.equal(await schemaReady(),true);
    assert.equal((await migration.verify(ctx)).ok,true);
    const column = await db.request().query("SELECT max_length,is_nullable FROM sys.columns WHERE object_id=OBJECT_ID(N'dbo.Bookings') AND name=N'MarketingAttributionJson'");
    assert.equal(column.recordset.length,1);
    assert.equal(column.recordset[0].max_length,2048);
    assert.equal(column.recordset[0].is_nullable,true);
    assert.equal((await db.request().query("SELECT MarketingAttributionJson FROM dbo.Bookings WHERE BookingCode=N'LEGACY'")).recordset[0].MarketingAttributionJson,null);
    console.log('PASS: additive migration is repeatable, old row unchanged');
    const json = await prepareBookingMarketingJson({enabled:true,value,now,schemaReady});
    assert.ok(json);
    const saved = new sql.Transaction(db);
    await saved.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    let id: number;
    try { id = await write(saved,'ATTRIBUTED',json); await saved.commit(); }
    catch(err) { await saved.rollback().catch(()=>{}); throw err; }
    const stored = await db.request().input('id',sql.Int,id).query('SELECT MarketingAttributionJson,Source FROM dbo.Bookings WHERE BookingID=@id');
    assert.deepEqual(JSON.parse(stored.recordset[0].MarketingAttributionJson),value);
    assert.equal(stored.recordset[0].Source,'online');
    console.log('PASS: same booking INSERT persists normalized JSON; operational Source unchanged');
    const rollback = new sql.Transaction(db);
    await rollback.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try { await write(rollback,'ROLLBACK',json); }
    finally { await rollback.rollback(); }
    assert.equal((await db.request().query("SELECT COUNT(*) AS n FROM dbo.Bookings WHERE BookingCode=N'ROLLBACK'")).recordset[0].n,0);
    console.log('PASS: rollback removes booking and attribution atomically');
    const duplicate = new sql.Transaction(db);
    await duplicate.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try { await assert.rejects(()=>write(duplicate,'ATTRIBUTED',null)); }
    finally { await duplicate.rollback().catch(()=>{}); }
    const unchanged = await db.request().input('id',sql.Int,id).query('SELECT MarketingAttributionJson FROM dbo.Bookings WHERE BookingID=@id');
    assert.equal(unchanged.recordset[0].MarketingAttributionJson,json);
    assert.equal((await db.request().query('SELECT COUNT(*) AS n FROM dbo.Bookings')).recordset[0].n,2);
    console.log('PASS: duplicate booking code cannot overwrite original attribution');
    // Read the actual committed rows through the exact Growth SQL and reducer.
    // Reuse this fixture: no extra service, schema migration, or business DB.
    const loader=Module as unknown as {_load:(name:string,parent:unknown,isMain:boolean)=>unknown};
    const original=loader._load;
    loader._load=function(n,p,m){return n==='server-only'?{}:original.call(loader,n,p,m);};
    try {
      const { MONTHLY_MARKETING_SQL, summarizeMonthlyMarketing } = await import('../../src/lib/growth/monthlyMarketingGrowth');
      const { BOOKING_GROWTH_SQL } = await import('../../src/lib/growth/bookingGrowthSql');
      const { summarizeBookingGrowth } = await import('../../src/lib/growth/bookingGrowth');
      const owner='11111111-1111-4111-8111-111111111111';
      const foreign='22222222-2222-4222-8222-222222222222';
      const scoped=async(statement:string,tenant:string,branch:number,from='2026-12-01',end='2027-01-01')=>
        (await pool.request().input('tenant',sql.UniqueIdentifier,tenant).input('branch',sql.Int,branch)
          .input('from',sql.Date,new Date(from+'T00:00:00Z')).input('end',sql.Date,new Date(end+'T00:00:00Z')).query(statement)).recordset;
      const monthly=async(tenant:string,branch:number,from?:string,end?:string)=>
        summarizeMonthlyMarketing(await scoped(MONTHLY_MARKETING_SQL,tenant,branch,from,end));
      const actual=await monthly(owner,1);
      assert.deepEqual(actual.totals,{bookings:2,confirmed:2,cancelled:0,completed:0,invoiceLinked:0});
      assert.equal(actual.attributed,1);assert.equal(actual.unattributed,1);
      assert.equal(actual.groups.find(g=>g.campaign==='gbp_gleem'&&g.source==='google'&&g.medium==='organic')?.bookings,1);
      assert.equal(actual.groups.find(g=>g.source==='unattributed')?.bookings,1);
      assert.equal(summarizeBookingGrowth(await scoped(BOOKING_GROWTH_SQL,owner,1)).totals.bookings,actual.totals.bookings);
      // The report now refuses missing or inactive ownership rather than
      // returning a misleading empty count. Keep the fixture in sync.
      await assert.rejects(()=>monthly(foreign,1),/Growth branch ownership unavailable/);
      await assert.rejects(()=>monthly(owner,2),/Growth branch ownership unavailable/);
      await assert.rejects(()=>scoped(BOOKING_GROWTH_SQL,foreign,1),/Growth branch ownership unavailable/);
      await assert.rejects(()=>scoped(BOOKING_GROWTH_SQL,owner,2),/Growth branch ownership unavailable/);
      assert.equal((await monthly(foreign,2)).totals.bookings,0);
      assert.equal(summarizeBookingGrowth(await scoped(BOOKING_GROWTH_SQL,foreign,2)).totals.bookings,0);
      assert.equal((await monthly(owner,1,'2026-11-01','2026-12-01')).totals.bookings,0);
      assert.doesNotMatch(JSON.stringify(actual),/landingPath|capturedAt|firstTouch|lastTouch|ClientID|BookingCode|ATTRIBUTED|LEGACY/);
      console.log('PASS: actual committed booking writer to monthly and operational Growth reports; rollback/duplicate excluded, legacy unattributed, branch/month isolation, no row-level payload');
    } finally { loader._load=original; }
    console.log('PASS: disposable SQL persistence acceptance (not full booking E2E)');
  } finally {
    await db?.close();
    await master?.close();
    // GitHub-hosted ephemeral service/container is destroyed by Actions. No DROP
    // DATABASE or cleanup of business data is performed by this script.
  }
}
main().catch(err=>{ console.error('Disposable SQL acceptance failed:',err instanceof Error ? err.message : 'unknown error'); process.exitCode=1; });
