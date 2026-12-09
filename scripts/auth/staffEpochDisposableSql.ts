/**
 * Disposable GitHub-hosted SQL Server only. No application DB configuration,
 * no staging secrets, no existing database allowed. Container owns retention.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import sql from 'mssql';
import { readStaffEpoch, advanceStaffEpochInTransaction } from '../../src/lib/auth/staffEpochRepository';
import { decideStaffEpoch, staffEpochForRenewal } from '../../src/lib/auth/staffSessionEpoch';
import { readStagingLoginSnapshot, staffEpochProof } from '../../src/lib/auth/staffEpochStaging';
import { recordProvisionedOwnerInTransaction, readRecordedOwner } from '../../src/lib/auth/staffOwnerIdentity';
import { recordOwnerContactChallenge, confirmOwnerContactChallenge, OWNER_CONTACT_PURPOSE } from '../../src/lib/auth/staffOwnerContact';
import { reauthenticateRecordedOwner, isIssuedOwnerProof } from '../../src/lib/auth/staffOwnerReauthentication';
import { hashPassword } from '../../src/lib/auth/passwordHash';
import { createOwnerOtpQaClient } from '../../src/lib/auth/staffOwnerOtpQaClient';
import { startOwnerOtpHttpFixture } from './ownerOtpHttpFixture';
import { rehearseOwnerEnrollmentApi } from './ownerEnrollmentApiFixture';
import { rehearseOwnerPasswordReset } from './ownerPasswordResetFixture';
import { rehearsePublicRecovery } from './ownerPublicRecoveryFixture';
import { randomUUID } from 'node:crypto';
import type { SessionPayload } from '../../src/lib/session-types';

const env = process.env;
const saPassword = env.STAFF_EPOCH_FIXTURE_SA_PASSWORD;
const agentPassword = env.STAFF_EPOCH_FIXTURE_AGENT_PASSWORD;
if (env.GITHUB_ACTIONS !== 'true' || env.CI !== 'true' ||
    env.STAFF_EPOCH_DISPOSABLE_SQL !== '1' || !saPassword || !agentPassword ||
    ['DB_SERVER','DB_PASSWORD','CLOUD_DB_SERVER','CLOUD_DB_PASSWORD','LOCAL_DB_SERVER','LOCAL_DB_PASSWORD','DRVO_STAGING_DB_PASSWORD'].some(k => !!env[k])) {
  throw new Error('STAFF_EPOCH_FIXTURE_REFUSES_UNSAFE_ENVIRONMENT');
}
for (const f of ['.env','.env.local','.env.production','.env.production.local']) {
  try { readFileSync(f); throw new Error('STAFF_EPOCH_FIXTURE_REFUSES_ENV_FILE'); }
  catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err; }
}
function config(user: string, password: string, database: string): sql.config {
  return { server:'127.0.0.1', port:1433, user, password, database,
    options:{encrypt:false,trustServerCertificate:true,enableArithAbort:true},
    connectionTimeout:2000, requestTimeout:20000, pool:{max:4,min:0,idleTimeoutMillis:5000} };
}
async function connect(cfg: sql.config) {
  for(let i=0;i<60;i++){
    const pool = new sql.ConnectionPool(cfg);
    try { return await pool.connect(); }
    catch { await pool.close().catch(()=>{}); if(i===59) throw new Error('FIXTURE_SQL_UNAVAILABLE'); await new Promise(r=>setTimeout(r,2000)); }
  }
  throw new Error('FIXTURE_SQL_UNAVAILABLE');
}
async function run() {
  const master=await connect(config('sa',saPassword!,'master'));
  try {
    // Do not connect to a previously existing DB. No DROP or cleanup of existing data.
    const existing=await master.request().query("SELECT DB_ID(N'last132_agent') AS db");
    assert.equal(existing.recordset[0]?.db,null);
    await master.request().query('CREATE DATABASE [last132_agent]');
    // Fixture credentials are fixed CI-only values, not external credentials.
    await master.request().query("CREATE LOGIN [drvo_agent] WITH PASSWORD = N'"+agentPassword!.replaceAll("'","''")+"', CHECK_POLICY=OFF");
  } finally { await master.close(); }
  const seed=await connect(config('sa',saPassword!,'last132_agent'));
  try {
    await seed.request().query(`
      CREATE USER [drvo_agent] FOR LOGIN [drvo_agent];
      ALTER ROLE db_owner ADD MEMBER [drvo_agent];
      CREATE TABLE dbo.TblUser (
        UserID int NOT NULL PRIMARY KEY, Password nvarchar(50) NOT NULL, isDeleted bit NOT NULL,
        UserName nvarchar(50) NOT NULL, UserLevel nvarchar(20) NOT NULL,
        loginName nvarchar(50) NOT NULL UNIQUE, ShiftID int NOT NULL
      );
      INSERT dbo.TblUser VALUES
        (41,N'fixture-old',0,N'Owner A',N'admin',N'fixture-owner',1),
        (42,N'fixture-other',0,N'Owner B',N'admin',N'fixture-other',1),
        (43,N'fixture-inactive',1,N'Inactive',N'user',N'fixture-inactive',1),
        (44,N'fixture-max',0,N'Max',N'admin',N'fixture-max',1);
    `);
    await seed.request().query(`
      CREATE TABLE dbo.Tenant(TenantId uniqueidentifier NOT NULL PRIMARY KEY,Status nvarchar(20) NOT NULL);
      CREATE TABLE dbo.TenantMembership(MembershipId uniqueidentifier NOT NULL PRIMARY KEY,TenantId uniqueidentifier NOT NULL,LegacyUserId int NOT NULL,UNIQUE(TenantId,LegacyUserId));
      INSERT dbo.Tenant VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',N'active'),('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',N'active');
      INSERT dbo.TenantMembership VALUES
        ('aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',41),
        ('bbbbbbbb-1111-4111-8111-bbbbbbbbbbbb','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',42),
        ('aaaaaaaa-2222-4222-8222-aaaaaaaaaaaa','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',44);
    `);
    await seed.request().query(readFileSync('docs/drvo/owner-recovery/owner-identity.proposal.sql','utf8'));
    await seed.request().query(readFileSync('docs/drvo/owner-recovery/owner-contact.proposal.sql','utf8'));
    await seed.request().query(readFileSync('docs/drvo/owner-recovery/owner-password-reset.proposal.sql','utf8'));
    await seed.request().query(readFileSync('docs/drvo/owner-recovery/owner-reset-admission.proposal.sql','utf8'));
    // Apply the exact unregistered draft schema only to this fresh container.
    await seed.request().query(readFileSync('docs/drvo/owner-recovery/staff-credential-epoch.proposal.sql','utf8'));
    await seed.request().query('INSERT dbo.StaffCredentialEpoch (UserID,CredentialEpoch) VALUES (44,2147483647)');
  } finally { await seed.close(); }
  const pool=await connect(config('drvo_agent',agentPassword!,'last132_agent'));
  let otpFixture:Awaited<ReturnType<typeof startOwnerOtpHttpFixture>>|undefined;
  try {
    const identity=await pool.request().query('SELECT DB_NAME() AS db,SUSER_SNAME() AS login');
    assert.deepEqual(identity.recordset[0],{db:'last132_agent',login:'drvo_agent'});
    console.log('PASS disposable SQL identity (loopback only)');
    const current=(id:number)=>readStaffEpoch(pool,id);
    const epoch=async(id:number,value:number)=>assert.deepEqual(await current(id),{kind:'current',userId:id,epoch:value});
    await epoch(41,0); await epoch(42,0);
    const beforeLogin = (await readStagingLoginSnapshot(pool,'fixture-owner')).recordset[0];
    assert.equal(beforeLogin.StoredPassword,'fixture-old');
    const staleProof = staffEpochProof(beforeLogin.CredentialEpoch,900);
    assert.equal(staleProof.epoch,0);
    assert.equal((await readStagingLoginSnapshot(pool,'fixture-inactive')).recordset.length,0);
    assert.deepEqual(await current(43),{kind:'account_inactive'});
    assert.deepEqual(await current(999),{kind:'account_inactive'});
    const password=async(id:number)=>(await pool.request().input('id',id).query('SELECT Password FROM dbo.TblUser WHERE UserID=@id')).recordset[0]?.Password;
    // An unscoped call must fail the SQL transaction guard.
    await assert.rejects(advanceStaffEpochInTransaction(pool as unknown as sql.Transaction,41,0));
    await epoch(41,0);
    const transaction=async(work:(tx:sql.Transaction)=>Promise<void>,commit:boolean)=>{
      const tx=new sql.Transaction(pool); await tx.begin();
      let finished=false;
      try {
        await work(tx);
        if(commit)await tx.commit();else await tx.rollback();
        finished=true;
      } finally { if(!finished)await tx.rollback().catch(()=>{}); }
    };
    const a={tenantId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',membershipId:'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',userId:41};
    const b={tenantId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',membershipId:'bbbbbbbb-1111-4111-8111-bbbbbbbbbbbb',userId:42};
    const admin={tenantId:a.tenantId,membershipId:'aaaaaaaa-2222-4222-8222-aaaaaaaaaaaa',userId:44};
    assert.deepEqual(await readRecordedOwner(pool,a),{kind:'not_eligible'});
    await transaction(tx=>recordProvisionedOwnerInTransaction(tx,a),false);
    assert.deepEqual(await readRecordedOwner(pool,a),{kind:'not_eligible'});
    await transaction(tx=>recordProvisionedOwnerInTransaction(tx,a),true);
    await transaction(tx=>recordProvisionedOwnerInTransaction(tx,b),true);
    assert.deepEqual(await readRecordedOwner(pool,a),{kind:'recorded_owner',identity:a});
    assert.deepEqual(await readRecordedOwner(pool,b),{kind:'recorded_owner',identity:b});
    assert.deepEqual(await readRecordedOwner(pool,admin),{kind:'not_eligible'});
    assert.deepEqual(await readRecordedOwner(pool,{...a,tenantId:b.tenantId}),{kind:'not_eligible'});
    await assert.rejects(transaction(tx=>recordProvisionedOwnerInTransaction(tx,admin),true));
    await transaction(async tx=>{
      await tx.request().query("INSERT dbo.TenantMembership VALUES ('bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',41)");
      // Read via this transaction so the second membership is visible before rollback.
      assert.deepEqual(await readRecordedOwner(tx as unknown as sql.ConnectionPool,a),{kind:'not_eligible'});
    },false);
    assert.deepEqual(await readRecordedOwner(pool,a),{kind:'recorded_owner',identity:a});
    console.log('PASS real SQL owner provenance: rollback, tenant isolation, admin denial and ambiguous membership denial');
    const contactPhone='201012345678';
    // Actual scrypt + SQL password reauthentication against fabricated verified
    // session claims. Route-level signature verification and real OTP still separate.
    const hashA=await hashPassword('fixture-old');
    const hashB=await hashPassword('fixture-other');
    for(const [id,hash] of [[41,hashA],[42,hashB]] as const){
      await pool.request().input('id',id).input('hash',hash).query('UPDATE dbo.TblUser SET Password=@hash WHERE UserID=@id');
    }
    const session=(owner:typeof a,epoch=0):SessionPayload=>({
      UserID:owner.userId,UserName:'Fixture',UserLevel:'admin',ActiveBranchID:1,
      ActiveBranchCode:'TEST',BranchSessionVersion:1,TenantId:owner.tenantId,
      MembershipId:owner.membershipId,CredentialEpoch:epoch,iat:Math.floor(Date.now()/1000)
    });
    assert.deepEqual(await reauthenticateRecordedOwner(pool,session(a),'wrong'),{kind:'denied'});
    assert.deepEqual(await reauthenticateRecordedOwner(pool,session(a,1),'fixture-old'),{kind:'denied'});
    assert.deepEqual(await reauthenticateRecordedOwner(pool,session(admin),'fixture-max'),{kind:'denied'});
    const issued=await reauthenticateRecordedOwner(pool,session(a),'fixture-old');
    if(issued.kind!=='authenticated')throw new Error('FIXTURE_OWNER_REAUTH_FAILED');
    const proof=issued.proof;
    assert.equal(isIssuedOwnerProof(proof),true);
    assert.equal(isIssuedOwnerProof({...proof}),false);
    console.log('PASS real SQL and scrypt owner reauthentication: wrong password, stale epoch, non-owner and forged proof denied');
    otpFixture=await startOwnerOtpHttpFixture();
    const client=createOwnerOtpQaClient(otpFixture);
    assert.throws(()=>createOwnerOtpQaClient({...otpFixture!,baseUrl:'https://example.invalid'}),/OWNER_OTP_UNAVAILABLE/);
    const requestId=randomUUID();
    otpFixture.fault('unknown');await assert.rejects(client.send(contactPhone,requestId),/OWNER_OTP_UNAVAILABLE/);
    otpFixture.fault('rate');await assert.rejects(client.send(contactPhone,requestId),/OWNER_OTP_RATE_LIMITED/);
    otpFixture.fault('wrong_purpose');await assert.rejects(client.send(contactPhone,requestId),/OWNER_OTP_UNAVAILABLE/);
    assert.equal(otpFixture.deliveries(),0);
    const sent=await client.send(contactPhone,requestId);
    const challengeId=sent.challengeId;
    assert.deepEqual(await client.send(contactPhone,requestId),sent);
    assert.equal(otpFixture.deliveries(),1);
    await assert.rejects(client.verify(contactPhone,challengeId,otpFixture.code==='000000'?'000001':'000000'),/OWNER_OTP_INVALID/);
    await assert.rejects(client.verify('201112345678',challengeId,otpFixture.code),/OWNER_OTP_INVALID/);
    const expired=await client.send('201112345678',randomUUID());
    otpFixture.expire(expired.challengeId);
    await assert.rejects(client.verify('201112345678',expired.challengeId,otpFixture.code),/OWNER_OTP_INVALID/);
    await transaction(async tx=>{
      assert.deepEqual(await recordOwnerContactChallenge(tx,proof,contactPhone,{...sent,purpose:'SIGNUP'}),{kind:'denied'});
      assert.deepEqual(await recordOwnerContactChallenge(tx,{...proof,...admin},contactPhone,sent),{kind:'denied'});
      assert.deepEqual(await recordOwnerContactChallenge(tx,{...proof},contactPhone,sent),{kind:'denied'});
      assert.deepEqual(await recordOwnerContactChallenge(tx,proof,contactPhone,sent),{kind:'recorded'});
    },true);
    const verified=await client.verify(contactPhone,challengeId,otpFixture.code);
    await assert.rejects(client.verify(contactPhone,challengeId,otpFixture.code),/OWNER_OTP_INVALID/);
    console.log('PASS loopback owner OTP HTTP: scoped response, idempotent retry, wrong code/phone, expiry, replay and uncertain delivery');
    await transaction(async tx=>{
      assert.deepEqual(await advanceStaffEpochInTransaction(tx,41,0),{kind:'advanced',epoch:1});
      assert.deepEqual(await confirmOwnerContactChallenge(tx,proof,contactPhone,challengeId,verified),{kind:'denied'});
    },false);
    console.log('PASS owner contact proof denied after concurrent epoch advance');
    await transaction(async tx=>{
      assert.deepEqual(await confirmOwnerContactChallenge(tx,{...proof,...b},contactPhone,challengeId,verified),{kind:'denied'});
      assert.deepEqual(await confirmOwnerContactChallenge(tx,{...proof,epoch:1},contactPhone,challengeId,verified),{kind:'denied'});
      assert.deepEqual(await confirmOwnerContactChallenge(tx,proof,contactPhone,challengeId,{...verified,purpose:'SIGNUP'}),{kind:'denied'});
      assert.deepEqual(await confirmOwnerContactChallenge(tx,proof,contactPhone,challengeId,verified),{kind:'verified'});
    },false);
    await transaction(async tx=>{
      assert.deepEqual(await confirmOwnerContactChallenge(tx,proof,contactPhone,challengeId,verified),{kind:'verified'});
    },true);
    await transaction(async tx=>{
      assert.deepEqual(await confirmOwnerContactChallenge(tx,proof,contactPhone,challengeId,verified),{kind:'denied'});
      assert.deepEqual(await recordOwnerContactChallenge(tx,proof,'201112345678',{...sent,phoneNormalized:'201112345678',challengeId:'dddddddd-1111-4111-8111-dddddddddddd'}),{kind:'denied'});
    },true);
    const issuedB=await reauthenticateRecordedOwner(pool,session(b),'fixture-other');
    if(issuedB.kind!=='authenticated')throw new Error('FIXTURE_OWNER_B_REAUTH_FAILED');
    const bProof=issuedB.proof;
    const bChallenge='eeeeeeee-1111-4111-8111-eeeeeeeeeeee';
    await transaction(async tx=>{
      assert.deepEqual(await recordOwnerContactChallenge(tx,bProof,contactPhone,{...sent,challengeId:bChallenge}),{kind:'recorded'});
      assert.deepEqual(await confirmOwnerContactChallenge(tx,bProof,contactPhone,bChallenge,{...verified,challengeId:bChallenge}),{kind:'denied'});
    },true);
    const contact=await pool.request().input('tenantId',a.tenantId).query('SELECT PhoneNormalized,VerifiedAtUtc FROM dbo.OwnerRecoveryContact WHERE TenantId=@tenantId');
    assert.equal(contact.recordset[0]?.PhoneNormalized,contactPhone);
    assert.ok(contact.recordset[0]?.VerifiedAtUtc instanceof Date);
    console.log('PASS real SQL first-contact enrollment: owner binding, rollback, one-time consumption, unique verified phone and no silent replacement');
    console.log('PASS end-to-end disposable flow: real password proof + HTTP emulator + committed SQL contact');
    const write=async(tx:sql.Transaction,value:string)=>{
      await tx.request().input('userId',41).input('password',value).query('UPDATE dbo.TblUser SET Password=@password WHERE UserID=@userId');
    };
    await transaction(async tx=>{
      assert.deepEqual(await advanceStaffEpochInTransaction(tx,41,0),{kind:'advanced',epoch:1});
      await write(tx,'fixture-rollback');
    },false);
    await epoch(41,0); assert.equal(await password(41),hashA);
    console.log('PASS SQL transaction requirement and atomic rollback');
    // Two real concurrent transactions with the same expected epoch.
    // Both use the account-first locking primitive. Only the winner changes password.
    const outcomes:string[]=[];
    await Promise.all(['fixture-reset-a','fixture-reset-b'].map(value=>transaction(async tx=>{
      const result=await advanceStaffEpochInTransaction(tx,41,0);
      outcomes.push(result.kind);
      if(result.kind==='advanced')await write(tx,value);
      else assert.equal(result.kind,'conflict');
    },true)));
    assert.deepEqual(outcomes.sort(),['advanced','conflict']);
    await epoch(41,1); await epoch(42,0);
    assert.match(await password(41),/^fixture-reset-[ab]$/);
    assert.equal(await password(42),hashB);
    const afterLogin=(await readStagingLoginSnapshot(pool,'fixture-owner')).recordset[0];
    assert.equal(afterLogin.StoredPassword,await password(41));
    assert.equal(afterLogin.CredentialEpoch,1);
    assert.equal(decideStaffEpoch({userId:41,...staleProof},await current(41),{nowSec:1000,legacyUntilSec:0}).ok,false);
    console.log('PASS SQL login credential snapshot: stale proof cannot acquire new epoch');
    console.log('PASS concurrent SQL revocation: one winner, unrelated account unchanged');
    await transaction(async tx=>{
      assert.deepEqual(await advanceStaffEpochInTransaction(tx,43,0),{kind:'inactive'});
      assert.deepEqual(await advanceStaffEpochInTransaction(tx,44,2147483647),{kind:'exhausted'});
    },true);
    await epoch(44,2147483647);
    // The session policy consumes a real current epoch after the commit.
    const window={nowSec:1000,legacyUntilSec:2000};
    assert.equal(decideStaffEpoch({userId:41,issuedAt:900},await current(41),window).ok,false);
    assert.equal(staffEpochForRenewal({userId:41,issuedAt:900,epoch:0},await current(41),window).ok,false);
    assert.equal(decideStaffEpoch({userId:41,issuedAt:1000,epoch:1},await current(41),window).ok,true);
    assert.equal(decideStaffEpoch({userId:42,issuedAt:900,epoch:0},await current(42),window).ok,true);
    console.log('PASS revoked cookie policy, renewal denial, fresh epoch and unaffected account');
    console.log('PASS inactive and exhausted account handling; container-owned fixture cleanup');
    await rehearseOwnerEnrollmentApi(pool,otpFixture);
    await rehearseOwnerPasswordReset(pool);
    await rehearsePublicRecovery(pool);
  } finally { try{await otpFixture?.close();}finally{await pool.close();} }
}
run().catch(err=>{console.error('STAFF_EPOCH_DISPOSABLE_SQL_FAILED',err instanceof Error?err.message:'unknown');process.exitCode=1;});
