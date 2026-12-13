/** Signed-session API rehearsal against real disposable SQL and loopback OTP. */
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import sql,{type ConnectionPool} from 'mssql';
import {createOwnerEnrollmentHandler,ownerEnrollmentQaEnabled} from '../../src/lib/auth/staffOwnerEnrollmentApi';
import {encodeSessionPayload} from '../../src/lib/session';
import {hashPassword} from '../../src/lib/auth/passwordHash';
import {recordProvisionedOwnerInTransaction} from '../../src/lib/auth/staffOwnerIdentity';
import {advanceStaffEpochInTransaction} from '../../src/lib/auth/staffEpochRepository';
import {createOwnerOtpQaClient} from '../../src/lib/auth/staffOwnerOtpQaClient';
import type {SessionPayload} from '../../src/lib/session-types';
import type {startOwnerOtpHttpFixture} from './ownerOtpHttpFixture';

export async function rehearseOwnerEnrollmentApi(pool:ConnectionPool,provider:Awaited<ReturnType<typeof startOwnerOtpHttpFixture>>){
  if(process.env.GITHUB_ACTIONS!=='true'||process.env.CI!=='true'||process.env.STAFF_EPOCH_DISPOSABLE_SQL!=='1')
    throw new Error('OWNER_ENROLLMENT_FIXTURE_REFUSED');
  const env={NODE_ENV:'test',STAFF_EPOCH_STAGING_ONLY:'1',OWNER_ENROLLMENT_API_QA:'1',SESSION_SECRET:randomBytes(32).toString('hex')};
  const old=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
  Object.assign(process.env,env);
  try{
    assert.equal(ownerEnrollmentQaEnabled(),true);
    const client=createOwnerOtpQaClient(provider);
    const hash=await hashPassword('fixture-owner-api');
    const owners:SessionPayload[]=[];
    for(const userId of [45,46,47]){
      const tenantId=randomUUID(),membershipId=randomUUID();
      const tx=new sql.Transaction(pool);await tx.begin();let committed=false;
      try{
        await tx.request().input('id',userId).input('hash',hash).input('login','fixture-api-'+userId).query(
          "INSERT dbo.TblUser(UserID,Password,isDeleted,UserName,UserLevel,loginName,ShiftID) VALUES(@id,@hash,0,N'Fixture',N'admin',@login,1)");
        await tx.request().input('tenant',tenantId).input('membership',membershipId).input('id',userId).query(
          "INSERT dbo.Tenant VALUES(@tenant,N'active'); INSERT dbo.TenantMembership VALUES(@membership,@tenant,@id);");
        await recordProvisionedOwnerInTransaction(tx,{tenantId,membershipId,userId});
        await tx.commit();committed=true;
      }finally{if(!committed)await tx.rollback().catch(()=>{});}
      owners.push({UserID:userId,UserName:'Fixture',UserLevel:'admin',ActiveBranchID:1,ActiveBranchCode:'TEST',BranchSessionVersion:1,
        TenantId:tenantId,MembershipId:membershipId,CredentialEpoch:0,iat:Math.floor(Date.now()/1000)});
    }
    const [a,b,c]=owners;
    const aToken=encodeSessionPayload(a),otherSession=encodeSessionPayload({...a,iat:a.iat-1}),bToken=encodeSessionPayload(b),cToken=encodeSessionPayload(c);
    const origin='http://127.0.0.1:48123';
    // Minimal SQL fixture does not contain the commercial/branch tables.
    // Supply an explicit simulated DRVO-013 gate result; actual route exports
    // call authenticate(), covered by repository static guard and unit tests.
    const gateByToken=new Map<string,SessionPayload>([[aToken,a],[otherSession,a],[bToken,b],[cToken,c]]);
    const gateFor=(p:SessionPayload)=>({ok:true as const,userId:p.UserID,tenantId:p.TenantId!,membershipId:p.MembershipId!,activeBranchId:p.ActiveBranchID,isSuperAdmin:false});
    const deps={pool:async()=>pool,otp:()=>client,authorizeTenant:async(req:Request)=>{
      const p=gateByToken.get((req.headers.get('cookie')??'').replace(/^pos_session=/,''));
      return p?gateFor(p):new Response(null,{status:403});
    }};
    const start=createOwnerEnrollmentHandler('start',deps),verify=createOwnerEnrollmentHandler('verify',deps);
    function req(action:string,token:string|null,data:object,requestOrigin=origin){
      return new Request(origin+'/api/auth/owner-enrollment/'+action,{method:'POST',headers:{
        'content-type':'application/json',origin:requestOrigin,'sec-fetch-site':'same-origin',...(token?{cookie:'pos_session='+token}:{})
      },body:JSON.stringify(data)});
    }
    const phone='201012345681',password='fixture-owner-api',startBody={phone,password};
    const before=provider.deliveries();
    assert.equal((await start(req('start',null,startBody))).status,401);
    assert.equal((await start(req('start',aToken+'x',startBody))).status,401);
    assert.equal((await start(req('start',aToken,startBody,'https://other.invalid'))).status,403);
    assert.equal((await start(req('start',aToken,{...startBody,userId:46}))).status,400);
    assert.equal((await start(req('start',aToken,{...startBody,password:'wrong'}))).status,403);
    const admin=encodeSessionPayload({...a,UserID:44,MembershipId:'aaaaaaaa-2222-4222-8222-aaaaaaaaaaaa',TenantId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',CredentialEpoch:2147483647});
    assert.equal((await start(req('start',admin,startBody))).status,403);
    const blocked=createOwnerEnrollmentHandler('start',{...deps,authorizeTenant:async()=>new Response(null,{status:403})});
    assert.equal((await blocked(req('start',aToken,startBody))).status,403);
    const mismatched=createOwnerEnrollmentHandler('start',{...deps,authorizeTenant:async()=>gateFor(b)});
    assert.equal((await mismatched(req('start',aToken,startBody))).status,403);
    const operator=createOwnerEnrollmentHandler('start',{...deps,authorizeTenant:async()=>({...gateFor(a),isSuperAdmin:true})});
    assert.equal((await operator(req('start',aToken,startBody))).status,403);
    const disabled=createOwnerEnrollmentHandler('start',{pool:async()=>{throw new Error('DISABLED_DB_TOUCHED')},otp:()=>{throw new Error('DISABLED_PROVIDER_TOUCHED')},authorizeTenant:async()=>{throw new Error('DISABLED_GATE_TOUCHED')}});
    process.env.OWNER_ENROLLMENT_API_QA='0';
    assert.equal((await disabled(req('start',aToken,startBody))).status,404);
    process.env.OWNER_ENROLLMENT_API_QA='1';
    assert.equal(provider.deliveries(),before);
    console.log('PASS enrollment API gate: missing/tampered cookie, foreign origin, forged fields, wrong password, non-owner and disabled mode');
    const begun=await start(req('start',aToken,startBody));
    assert.equal(begun.status,200);
    assert.equal(begun.headers.get('cache-control'),'no-store');
    const pending=await begun.json();
    assert.deepEqual(Object.keys(pending).sort(),['expiresAtMs','ok']);
    assert.equal(pending.ok,true);
    assert.deepEqual(await (await start(req('start',aToken,startBody))).json(),pending);
    assert.equal(provider.deliveries(),before+1);
    assert.equal((await verify(req('verify',otherSession,{code:provider.code}))).status,403);
    assert.equal((await verify(req('verify',bToken,{code:provider.code}))).status,403);
    assert.equal((await verify(req('verify',aToken,{code:provider.code,verified:true}))).status,400);
    assert.equal((await verify(req('verify',aToken,{code:provider.code==='000000'?'000001':'000000'}))).status,400);
    const outcomes=await Promise.all([1,2].map(()=>verify(req('verify',aToken,{code:provider.code}))));
    assert.equal(outcomes.filter(x=>x.status===200).length,1);
    assert.ok(outcomes.some(x=>x.status===403||x.status===429));
    assert.deepEqual(await outcomes.find(x=>x.status===200)!.json(),{ok:true,verified:true});
    assert.equal((await verify(req('verify',aToken,{code:provider.code}))).status,403);
    assert.equal((await start(req('start',aToken,{phone:'201012345682',password}))).status,403);
    const confirmed=(await pool.request().input('tenant',a.TenantId).query(
      'SELECT PhoneNormalized AS phone,VerifiedAtUtc AS verified,SessionBinding AS binding FROM dbo.OwnerRecoveryContact WHERE TenantId=@tenant')).recordset[0];
    assert.equal(confirmed.phone,phone);assert.ok(confirmed.verified instanceof Date);assert.equal(confirmed.binding,null);
    console.log('PASS authenticated enrollment API: same-session retry, no second password, foreign/session denial, wrong code, one concurrent winner, no replacement');
    const bPhone='201012345683';
    assert.equal((await start(req('start',bToken,{phone:bPhone,password}))).status,200);
    // Deliberately advance the epoch after provider consumes OTP but before SQL commit.
    const raced=createOwnerEnrollmentHandler('verify',{...deps,otp:()=>({...client,verify:async(...args:Parameters<typeof client.verify>)=>{
      const ack=await client.verify(...args);
      const tx=new sql.Transaction(pool);await tx.begin();let committed=false;
      try{assert.equal((await advanceStaffEpochInTransaction(tx,b.UserID,0)).kind,'advanced');await tx.commit();committed=true;}
      finally{if(!committed)await tx.rollback().catch(()=>{});}
      return ack;
    }})});
    assert.equal((await raced(req('verify',bToken,{code:provider.code}))).status,403);
    assert.equal((await verify(req('verify',bToken,{code:provider.code}))).status,401);
    const bState=(await pool.request().input('tenant',b.TenantId).query('SELECT VerifiedAtUtc AS verified FROM dbo.OwnerRecoveryContact WHERE TenantId=@tenant')).recordset[0];
    assert.equal(bState.verified,null);
    const cPhone='201012345684';
    assert.equal((await start(req('start',cToken,{phone:cPhone,password}))).status,200);
    await pool.request().input('tenant',c.TenantId).query('UPDATE dbo.OwnerRecoveryContact SET ExpiresAtUtc=DATEADD(SECOND,-1,SYSUTCDATETIME()) WHERE TenantId=@tenant');
    assert.equal((await verify(req('verify',cToken,{code:provider.code}))).status,403);
    console.log('PASS authenticated enrollment API: expired local continuation and revoked epoch before commit denied');
  }finally{for(const [k,v] of Object.entries(old)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
}
