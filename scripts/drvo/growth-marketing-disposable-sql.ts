/** Synthetic records only, in an ephemeral hosted CI service. Never business SQL. */
import Module from 'node:module';
import sql from 'mssql';
import assert from 'node:assert/strict';

async function main(){
 if(process.env.CI!=='true'||process.env.GROWTH_MARKETING_DISPOSABLE_SQL!=='1'||
    !process.env.GROWTH_MARKETING_TEST_PASSWORD||
    ['DB_SERVER','CLOUD_DB_SERVER','DB_DATABASE','DB_NAME','CLOUD_DB_NAME','LOCAL_DB_NAME','LOCAL_DB_SERVER'].some(k=>Boolean(process.env[k])))throw Error('Disposable CI only');
 const config:sql.config={server:'127.0.0.1',port:1433,database:'master',user:'sa',
  password:process.env.GROWTH_MARKETING_TEST_PASSWORD,options:{encrypt:false,trustServerCertificate:true},
  connectionTimeout:5000,requestTimeout:15000,pool:{max:1,min:0}};
 const name='growth_marketing_ci';
 let master:sql.ConnectionPool|undefined,db:sql.ConnectionPool|undefined;
 // Existing public status mapper uses the Next server-only marker.
 const loader=Module as unknown as {_load:(name:string,parent:unknown,isMain:boolean)=>unknown};
 const original=loader._load;
 loader._load=function(n,p,m){return n==='server-only'?{}:original.call(loader,n,p,m);};
 try{
  const {MONTHLY_MARKETING_SQL,summarizeMonthlyMarketing}=await import('../../src/lib/growth/monthlyMarketingGrowth');
  const {BOOKING_GROWTH_SQL}=await import('../../src/lib/growth/bookingGrowthSql');
  const {isBookingMarketingSchemaReady}=await import('../../src/lib/booking/bookingMarketingSchema');
  const {bookingMarketingAttributionMigration:migration}=await import('./migrations/039-booking-marketing-attribution');
  for(let i=0;i<30;i++){
   const pool=new sql.ConnectionPool(config);
   try{master=await pool.connect();break;}catch{await pool.close().catch(()=>{});await new Promise(r=>setTimeout(r,2000));}
  }
  assert.ok(master);
  assert.equal((await master.request().query("SELECT DB_ID(N'growth_marketing_ci') AS id")).recordset[0].id,null);
  await master.request().batch('CREATE DATABASE growth_marketing_ci');
  db=await new sql.ConnectionPool({...config,database:name}).connect();
  const identity=(await db.request().query('SELECT DB_NAME() AS db,SUSER_SNAME() AS login')).recordset[0];
  assert.equal(identity.db,name);assert.equal(identity.login,'sa');
  await db.request().batch(`
   CREATE TABLE dbo.Location(TenantId UNIQUEIDENTIFIER NOT NULL,LegacyBranchId INT NOT NULL,Status NVARCHAR(20) NOT NULL DEFAULT N'active', UNIQUE(TenantId,LegacyBranchId));
   CREATE TABLE dbo.Bookings(BranchID INT NOT NULL,BookingDate DATE NOT NULL,Source NVARCHAR(40),Status NVARCHAR(40),ConvertedInvID INT,ConvertedInvType NVARCHAR(20));
  `);
  const ctx={pool:db,database:name,appCommitSha:null};
  assert.equal(await isBookingMarketingSchemaReady(db),false);
  assert.equal((await migration.verify(ctx)).ok,false);
  await migration.apply(ctx);
  assert.equal(await isBookingMarketingSchemaReady(db),true);
  assert.equal((await migration.verify(ctx)).ok,true);
  const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222';
  await db.request().batch(`
   INSERT dbo.Location (TenantId,LegacyBranchId) VALUES ('${a}',1),('${b}',2);
   INSERT dbo.Bookings VALUES
    (1,'20261101','online','confirmed',NULL,NULL,N'{"version":1,"lastTouch":{"source":"google","medium":"organic","campaign":"gbp_gleem"}}'),
    (1,'20261130','online','canceled',NULL,NULL,N'{"version":1,"lastTouch":{"source":"google","medium":"organic","campaign":"gbp_gleem"}}'),
    (1,'20261103','online','done',10,'cash',N'{"version":1,"lastTouch":{"source":"direct","medium":"none"}}'),
    (1,'20261105','online','pending',NULL,NULL,N'{bad'),
    (1,'20261106','online','pending',NULL,NULL,N'{"version":1,"lastTouch":{"source":"private-id","medium":"organic","campaign":"private-id"}}'),
    (1,'20261107','admin','confirmed',NULL,NULL,N'{"version":1,"lastTouch":{"source":"google","medium":"organic"}}'),
    (1,'20261201','online','confirmed',NULL,NULL,N'{"version":1,"lastTouch":{"source":"google","medium":"organic"}}'),
    (1,'20261031','online','confirmed',NULL,NULL,NULL),
    (2,'20261103','online','confirmed',NULL,NULL,N'{"version":1,"lastTouch":{"source":"google","medium":"organic","campaign":"gbp_camp_caesar"}}');
  `);
  const report=async(tenant:string,branch:number)=>summarizeMonthlyMarketing((await db!.request()
    .input('tenant',sql.UniqueIdentifier,tenant).input('branch',sql.Int,branch)
    .input('from',sql.Date,new Date('2026-11-01T00:00:00Z')).input('end',sql.Date,new Date('2026-12-01T00:00:00Z'))
    .query(MONTHLY_MARKETING_SQL)).recordset);
  const own=await report(a,1);
  assert.deepEqual(own.totals,{bookings:6,confirmed:2,cancelled:1,completed:1,invoiceLinked:1});
  assert.equal(own.attributed,3);assert.equal(own.unattributed,3);
  assert.equal(own.groups.find(g=>g.campaign==='gbp_gleem')?.bookings,2);
  assert.equal(own.groups.find(g=>g.source==='direct')?.bookings,1);
  assert.ok(!JSON.stringify(own).includes('private-id'));
  await assert.rejects(()=>report(a,2),/Growth branch ownership unavailable/);
  await assert.rejects(()=>report(b,1),/Growth branch ownership unavailable/);
  assert.equal((await report(b,2)).totals.bookings,1);
  console.log('PASS: actual monthly aggregate SQL; schema absent/present, date boundaries, malformed JSON, direct/unattributed and tenant isolation');
  const operational=async(tenant:string,branch:number)=>(await db!.request()
    .input('tenant',sql.UniqueIdentifier,tenant).input('branch',sql.Int,branch)
    .input('from',sql.Date,new Date('2026-11-01T00:00:00Z')).input('end',sql.Date,new Date('2026-12-01T00:00:00Z'))
    .query(BOOKING_GROWTH_SQL)).recordset;
  assert.equal((await operational(a,1)).reduce((n,row)=>n+Number(row.count),0),6);
  await assert.rejects(()=>operational(b,1),/Growth branch ownership unavailable/);
  await assert.rejects(()=>operational(a,2),/Growth branch ownership unavailable/);
  // The legacy Location schema permits duplicate branch IDs across tenants.
  // Synthetic collision only: both aggregate queries must refuse both owners.
  await db.request().input('tenant',sql.UniqueIdentifier,b).query('INSERT dbo.Location (TenantId,LegacyBranchId) VALUES (@tenant,1)');
  for(const tenant of [a,b]){
    await assert.rejects(()=>report(tenant,1),/Ambiguous growth branch ownership/);
    await assert.rejects(()=>operational(tenant,1),/Ambiguous growth branch ownership/);
  }
  assert.equal((await report(b,2)).totals.bookings,1);
  assert.equal((await operational(b,2)).reduce((n,row)=>n+Number(row.count),0),1);
  console.log('PASS: both real aggregate SQL statements refuse ambiguous shared legacy branch mappings; unaffected branch remains available');
  // Synthetic suspended mappings remain evidence of historical ambiguity.
  await db.request().input('tenant',sql.UniqueIdentifier,b)
    .query("UPDATE dbo.Location SET Status=N'suspended' WHERE TenantId=@tenant AND LegacyBranchId=1");
  for(const tenant of [a,b]){
    await assert.rejects(()=>report(tenant,1),/Ambiguous growth branch ownership/);
    await assert.rejects(()=>operational(tenant,1),/Ambiguous growth branch ownership/);
  }
  await db.request().input('tenant',sql.UniqueIdentifier,b)
    .query("UPDATE dbo.Location SET Status=N'suspended' WHERE TenantId=@tenant AND LegacyBranchId=2");
  await assert.rejects(()=>report(b,2),/Growth branch ownership unavailable/);
  await assert.rejects(()=>operational(b,2),/Growth branch ownership unavailable/);
  await db.request().input('tenant',sql.UniqueIdentifier,b)
    .query("UPDATE dbo.Location SET Status=N'active' WHERE TenantId=@tenant AND LegacyBranchId=2");
  assert.equal((await report(b,2)).totals.bookings,1);
  assert.equal((await operational(b,2)).reduce((n,row)=>n+Number(row.count),0),1);
  console.log('PASS: suspended shared and uniquely owned branch mappings denied by both reports; reactivation of exclusive branch restores access');
  const unknown='33333333-3333-4333-8333-333333333333';
  await assert.rejects(()=>report(unknown,2),/Growth branch ownership unavailable/);
  await assert.rejects(()=>operational(unknown,2),/Growth branch ownership unavailable/);
  console.log('PASS: missing/foreign ownership is unavailable, never misleading empty counts');
 }finally{
  loader._load=original;
  await db?.close().catch(()=>{});await master?.close().catch(()=>{});
  // Hosted service and fixture DB are destroyed with the job.
 }
}
main().catch(e=>{console.error(e instanceof Error?e.message:'SQL proof failed');process.exitCode=1;});
