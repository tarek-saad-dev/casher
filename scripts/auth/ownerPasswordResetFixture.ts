/** Disposable SQL proof only, synthetic provider acknowledgements. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {ConnectionPool} from 'mssql';
import {lookupResetOwner,recordOwnerResetChallenge,completeOwnerPasswordReset,OWNER_RESET_PURPOSE} from '../../src/lib/auth/staffOwnerPasswordReset';
import {readStaffEpoch} from '../../src/lib/auth/staffEpochRepository';
import {verifyPassword} from '../../src/lib/auth/passwordHash';
import {encodeSessionPayload,verifyStaffSessionToken} from '../../src/lib/session';

export async function rehearseOwnerPasswordReset(pool:ConnectionPool){
  if(process.env.GITHUB_ACTIONS!=='true'||process.env.STAFF_EPOCH_DISPOSABLE_SQL!=='1')throw new Error('OWNER_RESET_FIXTURE_REFUSED');
  const env={NODE_ENV:'test',STAFF_EPOCH_STAGING_ONLY:'1',OWNER_PASSWORD_RESET_QA:'1'};
  const old=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));Object.assign(process.env,env);
  try{
    const phone='201012345681';
    const owner=await lookupResetOwner(pool,'fixture-api-45',phone);
    assert.ok(owner);assert.equal(owner.userId,45);assert.equal(owner.epoch,0);
    assert.equal(await lookupResetOwner(pool,'fixture-api-46','201012345683'),null); // pending, unverified
    assert.equal(await lookupResetOwner(pool,'fixture-api-45','201012345682'),null);
    assert.equal(await lookupResetOwner(pool,'fixture-api-46',phone),null);
    const session={UserID:45,UserName:'Fixture',UserLevel:'admin' as const,ActiveBranchID:1,ActiveBranchCode:'TEST',BranchSessionVersion:1 as const,
      TenantId:owner.tenantId,MembershipId:owner.membershipId,CredentialEpoch:0,iat:Math.floor(Date.now()/1000)};
    const token=encodeSessionPayload(session);
    assert.equal((await verifyStaffSessionToken(token,id=>readStaffEpoch(pool,id))).ok,true);
    const sent={purpose:OWNER_RESET_PURPOSE,status:'SENT',phoneNormalized:phone,challengeId:randomUUID(),expiresAtMs:Date.now()+240000};
    const ack={purpose:OWNER_RESET_PURPOSE,verified:true,phoneNormalized:phone,challengeId:sent.challengeId};
    assert.equal(await recordOwnerResetChallenge(pool,owner,{...sent,purpose:'OWNER_CONTACT_ENROLLMENT'}),null);
    const pending=await recordOwnerResetChallenge(pool,owner,sent);assert.ok(pending);
    assert.equal(await recordOwnerResetChallenge(pool,owner,{...sent,challengeId:randomUUID()}),null);
    const reset=(password='fixture-new-owner-password')=>completeOwnerPasswordReset(pool,owner,pending.resetId,sent.challengeId,ack,password);
    assert.deepEqual(await completeOwnerPasswordReset(pool,owner,pending.resetId,sent.challengeId,{...ack,purpose:'SIGNUP'},'fixture-new-owner-password'),{kind:'denied'});
    assert.deepEqual(await completeOwnerPasswordReset(pool,{...owner,membershipId:randomUUID()},pending.resetId,sent.challengeId,ack,'fixture-new-owner-password'),{kind:'denied'});
    const getPassword=async(userId:number)=>(await pool.request().input('id',userId).query('SELECT Password FROM dbo.TblUser WHERE UserID=@id')).recordset[0].Password;
    const before=await getPassword(45),unrelated=await getPassword(46);
    // Force failure after challenge consumption and epoch advance, using only
    // a temporary trigger on this disposable fixture. Prove full rollback.
    await pool.request().query("CREATE TRIGGER dbo.OwnerResetFixtureFail ON dbo.TblUser AFTER UPDATE AS BEGIN IF UPDATE(Password) AND EXISTS(SELECT 1 FROM inserted WHERE UserID=45) THROW 51064,'FIXTURE_RESET_WRITE_FAILURE',1; END;");
    try{await assert.rejects(reset());}
    finally{await pool.request().query('DROP TRIGGER dbo.OwnerResetFixtureFail');}
    assert.equal(await getPassword(45),before);
    assert.deepEqual(await readStaffEpoch(pool,45),{kind:'current',userId:45,epoch:0});
    const state=async()=>(await pool.request().input('id',pending.resetId).query('SELECT ConsumedAtUtc AS consumed FROM dbo.OwnerPasswordReset WHERE ResetId=@id')).recordset[0];
    assert.equal((await state()).consumed,null);
    console.log('PASS owner reset atomic SQL rollback: challenge, credential epoch and password unchanged');
    const outcomes=await Promise.all([reset(),reset()]);
    assert.equal(outcomes.filter(x=>x.kind==='reset').length,1);
    assert.equal(outcomes.filter(x=>x.kind==='denied').length,1);
    assert.ok((await state()).consumed instanceof Date);
    assert.equal((await verifyPassword('fixture-new-owner-password',await getPassword(45))).ok,true);
    assert.equal((await verifyPassword('fixture-owner-api',await getPassword(45))).ok,false);
    assert.equal(await getPassword(46),unrelated);
    assert.equal((await verifyStaffSessionToken(token,id=>readStaffEpoch(pool,id))).ok,false);
    assert.deepEqual(await reset(),{kind:'denied'});
    const current=await lookupResetOwner(pool,'fixture-api-45',phone);assert.ok(current);assert.equal(current.epoch,1);
    const nextSent={...sent,challengeId:randomUUID()};
    const next=await recordOwnerResetChallenge(pool,current,nextSent);assert.ok(next);
    await pool.request().input('id',next.resetId).query('UPDATE dbo.OwnerPasswordReset SET ExpiresAtUtc=DATEADD(SECOND,-1,SYSUTCDATETIME()) WHERE ResetId=@id');
    assert.deepEqual(await completeOwnerPasswordReset(pool,current,next.resetId,nextSent.challengeId,{...ack,challengeId:nextSent.challengeId},'fixture-another-password'),{kind:'denied'});
    console.log('PASS owner reset SQL: verified-contact lookup, one concurrent winner, replay/expiry/foreign purpose denial, signed old cookie revoked and unrelated account unchanged');
  }finally{for(const [k,v] of Object.entries(old)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
}
