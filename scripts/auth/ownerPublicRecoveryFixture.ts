/** Real disposable SQL + purpose-specific loopback OTP emulator. */
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import type {ConnectionPool} from 'mssql';
import {createPublicRecoveryQaHandler} from '../../src/lib/auth/staffOwnerPublicRecoveryQa';
import {createOwnerRecoveryOtpQaClient} from '../../src/lib/auth/staffOwnerOtpQaClient';
import {OWNER_RESET_PURPOSE,lookupResetOwner} from '../../src/lib/auth/staffOwnerPasswordReset';
import {admitOwnerReset} from '../../src/lib/auth/staffOwnerResetAdmission';
import {readStaffEpoch} from '../../src/lib/auth/staffEpochRepository';
import {verifyPassword} from '../../src/lib/auth/passwordHash';
import {encodeSessionPayload,verifyStaffSessionToken} from '../../src/lib/session';
import {startOwnerOtpHttpFixture} from './ownerOtpHttpFixture';

export async function rehearsePublicRecovery(pool:ConnectionPool){
  if(process.env.GITHUB_ACTIONS!=='true'||process.env.CI!=='true'||process.env.STAFF_EPOCH_DISPOSABLE_SQL!=='1')throw new Error('OWNER_PUBLIC_FIXTURE_REFUSED');
  const env={NODE_ENV:'test',STAFF_EPOCH_STAGING_ONLY:'1',OWNER_PASSWORD_RESET_QA:'1',OWNER_PUBLIC_RECOVERY_API_QA:'1',OWNER_RESET_QA_ADMISSION_SECRET:randomBytes(32).toString('hex')};
  const old=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));Object.assign(process.env,env);
  let provider:Awaited<ReturnType<typeof startOwnerOtpHttpFixture>>|undefined;
  try{
    provider=await startOwnerOtpHttpFixture(OWNER_RESET_PURPOSE);
    const client=createOwnerRecoveryOtpQaClient(provider);
    const deps={pool:async()=>pool,otp:()=>client};
    const start=createPublicRecoveryQaHandler('start',deps),complete=createPublicRecoveryQaHandler('complete',deps);
    const origin='http://127.0.0.1:48124';
    const req=(action:string,data:object,from=origin)=>new Request(origin+'/api/public/owner-recovery/'+action,{method:'POST',headers:{origin:from,'content-type':'application/json','sec-fetch-site':'same-origin'},body:JSON.stringify(data)});
    const valid={login:'fixture-api-45',phone:'201012345681',requestId:randomUUID()};
    const owner=await lookupResetOwner(pool,valid.login,valid.phone);assert.ok(owner);
    const token=encodeSessionPayload({UserID:45,UserName:'Fixture',UserLevel:'admin',ActiveBranchID:1,ActiveBranchCode:'TEST',BranchSessionVersion:1,
      TenantId:owner.tenantId,MembershipId:owner.membershipId,CredentialEpoch:owner.epoch,iat:Math.floor(Date.now()/1000)});
    assert.equal((await verifyStaffSessionToken(token,id=>readStaffEpoch(pool,id))).ok,true);
    const disabled=createPublicRecoveryQaHandler('start',{pool:async()=>{throw Error('UNEXPECTED_DB')},otp:()=>{throw Error('UNEXPECTED_OTP')}});
    process.env.OWNER_PUBLIC_RECOVERY_API_QA='0';assert.equal((await disabled(req('start',valid))).status,404);process.env.OWNER_PUBLIC_RECOVERY_API_QA='1';
    assert.equal((await start(req('start',valid,'https://other.invalid'))).status,403);
    assert.equal((await start(req('start',{...valid,userId:45}))).status,400);
    const unknownInput={login:'fixture-missing',phone:'201012345699',requestId:randomUUID()};
    const unknown=await start(req('start',unknownInput));
    assert.equal(unknown.status,202);const decoy=await unknown.json();
    assert.equal(provider.deliveries(),0);
    const issued=await start(req('start',valid));assert.equal(issued.status,202);assert.equal(issued.headers.get('cache-control'),'no-store');
    const real=await issued.json();
    assert.deepEqual(Object.keys(real).sort(),Object.keys(decoy).sort());assert.equal(real.accepted,true);assert.equal(decoy.accepted,true);
    assert.match(real.resetId,/^[a-f0-9-]{36}$/);assert.match(decoy.resetId,/^[a-f0-9-]{36}$/);
    assert.equal(provider.deliveries(),1);
    const duplicate=await start(req('start',valid));assert.equal(duplicate.status,202);assert.equal(provider.deliveries(),1);
    assert.deepEqual(await duplicate.json(),real);
    assert.deepEqual(await (await start(req('start',unknownInput))).json(),decoy);
    const newAttempt=await (await start(req('start',{...valid,requestId:randomUUID()}))).json();
    assert.notEqual(newAttempt.resetId,real.resetId);assert.equal(provider.deliveries(),1);
    // Force only admission-window expiry, then retry same attempt: the existing
    // SQL pending state still prevents duplicate provider send across windows.
    await pool.request().query('UPDATE dbo.OwnerResetAdmission SET WindowExpiresAtUtc=DATEADD(SECOND,-1,SYSUTCDATETIME())');
    assert.deepEqual(await (await start(req('start',valid))).json(),real);
    assert.equal(provider.deliveries(),1);
    console.log('PASS recovery continuation: same nonce survives lost response and limiter-window rollover without resending');
    const payload={resetId:real.resetId,code:provider.code,newPassword:'fixture-public-new-password'};
    const wrongCode=provider.code==='000000'?'000001':'000000';
    const bad=await complete(req('complete',{...payload,code:wrongCode}));assert.equal(bad.status,400);
    const missing=await complete(req('complete',{...payload,resetId:decoy.resetId}));
    assert.equal(missing.status,400);assert.deepEqual(await bad.json(),await missing.json());
    assert.equal((await complete(req('complete',{...payload,verified:true}))).status,400);
    const outcomes=await Promise.all([complete(req('complete',payload)),complete(req('complete',payload))]);
    assert.deepEqual(outcomes.map(x=>x.status).sort(),[200,400]);
    assert.equal((await complete(req('complete',payload))).status,400);
    assert.equal((await verifyStaffSessionToken(token,id=>readStaffEpoch(pool,id))).ok,false);
    const stored=(await pool.request().input('id',45).query('SELECT Password FROM dbo.TblUser WHERE UserID=@id')).recordset[0].Password;
    assert.equal((await verifyPassword(payload.newPassword,stored)).ok,true);
    console.log('PASS public recovery rehearsal: generic response shape, no duplicate send, wrong/decoy code, concurrent completion, replay denial and old session revoked');
    const subject=randomUUID();
    const limits=await Promise.all(Array.from({length:8},()=>admitOwnerReset(pool,'complete',subject)));
    assert.equal(limits.filter(Boolean).length,5);
    const phone='201112345697';
    const starts=await Promise.all(Array.from({length:4},()=>admitOwnerReset(pool,'start',phone)));
    assert.equal(starts.filter(Boolean).length,1);
    const rows=(await pool.request().query('SELECT BucketKey,AttemptCount FROM dbo.OwnerResetAdmission')).recordset;
    assert.ok(rows.every(row=>/^[a-f0-9]{64}$/.test(row.BucketKey)&&row.AttemptCount<=120));
    await pool.request().query('UPDATE dbo.OwnerResetAdmission SET WindowExpiresAtUtc=DATEADD(SECOND,-1,SYSUTCDATETIME())');
    assert.equal(await admitOwnerReset(pool,'complete',subject),true);
    const count=(await pool.request().query('SELECT COUNT(*) AS total FROM dbo.OwnerResetAdmission')).recordset[0].total;
    assert.equal(count,2);
    const repeated='201112345696';
    assert.equal(await admitOwnerReset(pool,'start',repeated),true);
    for(let i=0;i<29;i++)assert.equal(await admitOwnerReset(pool,'start',repeated),false);
    assert.equal(await admitOwnerReset(pool,'start','201112345695'),false);
    const capped=(await pool.request().query('SELECT COUNT(*) AS total FROM dbo.OwnerResetAdmission')).recordset[0].total;
    assert.equal(capped,4); // no bucket allocated for globally rejected subject
    console.log('PASS durable SQL recovery admission: concurrent subject caps, hashed keys, expiry reclamation and denied attempts count toward global cap');
  }finally{
    try{await provider?.close();}finally{for(const [k,v] of Object.entries(old)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
  }
}
