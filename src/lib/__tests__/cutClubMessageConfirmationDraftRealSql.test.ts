import {beforeAll,afterAll,describe,it,expect} from 'vitest';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import sql from 'mssql';
import {createIsolatedMessageDraftWriter} from '../cut-club/messageConfirmationDraftWriter';
import {bindVerifiedPhoneInTransaction,digestToken} from '../cut-club/memberOtp';
import type {MessagePending,PairedProviderScope,ProviderReceipt} from '../cut-club/messageConfirmationDraftPolicy';

const enabled=process.env.CUT_CLUB_EPHEMERAL_SQL==='1'&&process.env.CUT_CLUB_EPHEMERAL_HOST==='127.0.0.1'&&process.env.CI==='true';
const tenant='413d433e-f36b-1410-8820-009ec495c7e1',foreign='513d433e-f36b-1410-8820-009ec495c7e2';
const phone='201000001234',account=randomUUID(),otherAccount=randomUUID();
const scope:PairedProviderScope={businessId:randomUUID(),integrationId:randomUUID(),channelId:randomUUID(),accountKey:'synthetic-account',destinationPhone:'201000009999'};
const dig=(v:string)=>createHash('sha256').update(v).digest('hex');
const legacyToken='synthetic-old-session'; let pool:sql.ConnectionPool;
let writer:Awaited<ReturnType<typeof createIsolatedMessageDraftWriter>>;
const resolve=async()=>account;
async function sqlNow(){const r=await pool.request().query<{NowUtc:Date}>('SELECT CAST(SYSUTCDATETIME() AS DATETIME2(3)) NowUtc');return r.recordset[0].NowUtc.getTime();}
async function state(p:MessagePending){const r=await pool.request().input('digest',sql.Char(64),p.browserTokenDigest)
 .query<{Status:string;VerifyLease:string|null}>('SELECT Status,VerifyLease FROM dbo.CutClubMessagePending WHERE TokenDigest=@digest');return r.recordset[0];}
async function pending(){
 const start=await sqlNow(),p:MessagePending={tenantId:tenant,requestId:randomUUID(),challengeId:randomUUID(),phone,purpose:'LOGIN',browserTokenDigest:dig(randomUUID()),scope,
 createdAtMs:start,expiresAtMs:start+120000,status:'READY',lease:null};
 await writer.prepare({...p,message:'CUT CLUB: أؤكد تسجيل الدخول. طلب: '+'A'.repeat(32)},p);return p;
}
async function receiptFor(p:MessagePending):Promise<ProviderReceipt>{
 const current=await sqlNow();return {tenantId:p.tenantId,requestId:p.requestId,challengeId:p.challengeId,phone:p.phone,purpose:p.purpose,
   scope:p.scope,status:'CONSUMED',verified:true,inboundAtMs:current,consumedAtMs:current};
}
async function claim(p:MessagePending){
 const lease=randomUUID();expect(await writer.claim(tenant,p.browserTokenDigest,lease)).toMatchObject({challengeId:p.challengeId,status:'VERIFYING',lease});return lease;
}
async function makeOtp(){
 const pendingDigest=dig(randomUUID()),lease=randomUUID(),challengeId=randomUUID();
 await pool.request().input('tenant',sql.UniqueIdentifier,tenant).input('digest',sql.Char(64),pendingDigest).input('lease',sql.UniqueIdentifier,lease)
   .input('challenge',sql.UniqueIdentifier,challengeId).input('request',sql.UniqueIdentifier,randomUUID()).input('phone',sql.NVarChar(20),phone)
   .query(`INSERT dbo.CutClubOtpPending(TokenDigest,TenantId,PhoneNormalized,Purpose,RequestID,ChallengeID,Status,VerifyLease,ExpiresAtUtc)
       VALUES(@digest,@tenant,@phone,'LOGIN',@request,@challenge,'VERIFYING',@lease,DATEADD(SECOND,60,SYSUTCDATETIME()))`);
 return {pendingDigest,lease,receipt:{tenantId:tenant,challengeId,phone,purpose:'LOGIN' as const,verified:true as const}};
}

describe.skipIf(!enabled)('OFF-only CUT CLUB verification writer, real disposable local SQL (no remote DB)',()=>{
 beforeAll(async()=>{
  const password=process.env.CUT_CLUB_EPHEMERAL_AGENT_PASSWORD;
  if(!password||process.env.CLOUD_DB_SERVER||process.env.DB_SERVER)throw Error('ISOLATED_PASSWORD_OR_HOST_INVALID');
  pool=await new sql.ConnectionPool({server:'127.0.0.1',port:1433,database:'last132_agent',user:'drvo_agent',password,options:{encrypt:false,trustServerCertificate:true}}).connect();
  writer=await createIsolatedMessageDraftWriter(pool);
  await pool.request().input('tenant',sql.UniqueIdentifier,tenant).input('foreign',sql.UniqueIdentifier,foreign)
    .input('account',sql.UniqueIdentifier,account).input('otherAccount',sql.UniqueIdentifier,otherAccount)
    .input('digest',sql.Char(64),dig(legacyToken)).input('phone',sql.NVarChar(20),phone).query(`
      INSERT dbo.TblClient(ClientID,TenantId,Mobile,Name) VALUES(922,@tenant,'01000001234',N'Synthetic test only');
      INSERT dbo.CutClubMemberAccount(AccountID,TenantId,PhoneNormalized,LinkStatus,LegacyClientID,LinkApprovedBy,LinkProofType,LinkApprovedAtUtc)
        VALUES(@account,@tenant,@phone,'ACTIVE',922,1,'IN_PERSON_ID',SYSUTCDATETIME());
      INSERT dbo.CutClubMemberAccount(AccountID,TenantId,PhoneNormalized,LinkStatus)
        VALUES(@otherAccount,@foreign,@phone,'UNLINKED');
      INSERT dbo.CutClubCustomerSession(TokenDigest,TenantId,AccountID,ExpiresAtUtc)
        VALUES(@digest,@tenant,@account,DATEADD(DAY,1,SYSUTCDATETIME()));`);
  await pool.request().batch(readFileSync('docs/cut-club-message-confirmation-draft-v2/schema.UNREGISTERED.sql','utf8'));
 },60_000);
 afterAll(async()=>{await pool?.close();});
 it('leaves legacy and older writers unknown, even while OTP is paused',async()=>{
  const old2='synthetic-after-migration-session';
  await pool.request().input('tenant',sql.UniqueIdentifier,tenant).input('account',sql.UniqueIdentifier,account).input('digest',sql.Char(64),dig(old2))
   .query(`INSERT dbo.CutClubCustomerSession(TokenDigest,TenantId,AccountID,ExpiresAtUtc) VALUES(@digest,@tenant,@account,DATEADD(DAY,1,SYSUTCDATETIME()))`);
  const rows=await pool.request().query('SELECT AuthProofMethod,AuthVerifiedAtUtc,OtpVerifiedAtUtc,AuthProofChallengeID FROM dbo.CutClubCustomerSession');
  expect(rows.recordset.every(r=>r.AuthProofMethod===null&&r.AuthVerifiedAtUtc===null&&r.OtpVerifiedAtUtc===null&&r.AuthProofChallengeID===null)).toBe(true);
  const old=process.env.CUT_CLUB_OTP_DISABLED;
  process.env.CUT_CLUB_OTP_DISABLED='true';
  try{expect(await writer.maySpend(tenant,legacyToken,60_000)).toBe(false);expect(await writer.maySpend(tenant,old2,60_000)).toBe(false);}
  finally{if(old===undefined)delete process.env.CUT_CLUB_OTP_DISABLED;else process.env.CUT_CLUB_OTP_DISABLED=old;}
 });
 it('rejects forged start response before insertion and enforces one provider challenge per local enrollment',async()=>{
  const p=await pending();
  const another={...p,browserTokenDigest:dig(randomUUID()),requestId:randomUUID()};
  const started={...another,message:'CUT CLUB: أؤكد تسجيل الدخول. طلب: '+'A'.repeat(32)};
  await expect(writer.prepare({...started,scope:{...scope,accountKey:'wrong'}},another)).rejects.toThrow('INVALID_PENDING');
  expect(await state(another)).toBeUndefined();
  await expect(writer.prepare(started,another)).rejects.toThrow();
  expect(await state(another)).toBeUndefined();
 });
 it('only one parallel verified WhatsApp message consumption issues a session; never fresh spend',async()=>{
  const p=await pending(),leaseA=randomUUID(),leaseB=randomUUID();
  const claims=await Promise.all([writer.claim(tenant,p.browserTokenDigest,leaseA),writer.claim(tenant,p.browserTokenDigest,leaseB)]);
  expect(claims.filter(Boolean)).toHaveLength(1);
  const actual=claims[0]?leaseA:leaseB,r=await receiptFor(p);
  const outcomes=await Promise.allSettled([writer.consume(tenant,p.browserTokenDigest,actual,r,scope,resolve),writer.consume(tenant,p.browserTokenDigest,actual,r,scope,resolve)]);
  expect(outcomes.filter(o=>o.status==='fulfilled')).toHaveLength(1);
  expect(outcomes.filter(o=>o.status==='rejected')).toHaveLength(1);
  const token=(outcomes.find(o=>o.status==='fulfilled') as PromiseFulfilledResult<string>).value;
  expect(await state(p)).toMatchObject({Status:'CONSUMED',VerifyLease:null});
  expect(await writer.maySpend(tenant,token,60_000)).toBe(false);
  const row=await pool.request().input('digest',sql.Char(64),dig(token))
    .query('SELECT AuthProofMethod,OtpVerifiedAtUtc,AuthProofChallengeID FROM dbo.CutClubCustomerSession WHERE TokenDigest=@digest');
  expect(row.recordset[0]?.AuthProofMethod).toBe('WHATSAPP_MESSAGE');expect(row.recordset[0]?.OtpVerifiedAtUtc).toBeNull();
  expect(String(row.recordset[0]?.AuthProofChallengeID).toLowerCase()).toBe(p.challengeId);
  await expect(writer.consume(tenant,p.browserTokenDigest,actual,r,scope,resolve)).rejects.toThrow('MESSAGE_PROOF_DENIED');
 });
 it('rejects mismatched sender, tenant, browser session, purpose, scope, expiry evidence and wrong lease before any proof',async()=>{
  const p=await pending(),lease=await claim(p),r=await receiptFor(p);
  expect(await writer.claim(foreign,p.browserTokenDigest,randomUUID())).toBeNull();
  await expect(writer.consume(foreign,p.browserTokenDigest,lease,r,scope,resolve)).rejects.toThrow('MESSAGE_PROOF_DENIED');
  await expect(writer.consume(tenant,dig('other-browser'),lease,r,scope,resolve)).rejects.toThrow('MESSAGE_PROOF_DENIED');
  await expect(writer.consume(tenant,p.browserTokenDigest,randomUUID(),r,scope,resolve)).rejects.toThrow('MESSAGE_PROOF_DENIED');
  for(const change of [{phone:'201000001235'},{tenantId:foreign},{requestId:randomUUID()},{challengeId:randomUUID()},
   {purpose:'CUT_CLUB_SIGNUP' as const},{scope:{...scope,channelId:randomUUID()}},{inboundAtMs:p.createdAtMs-1},{consumedAtMs:p.expiresAtMs}])
   await expect(writer.consume(tenant,p.browserTokenDigest,lease,{...r,...change},scope,resolve)).rejects.toThrow('MESSAGE_PROOF_DENIED');
  expect(await state(p)).toMatchObject({Status:'VERIFYING'});
  expect(await writer.releasePending(foreign,p.browserTokenDigest,lease)).toBe(false);
  expect(await writer.releasePending(tenant,p.browserTokenDigest,randomUUID())).toBe(false);
  expect(await writer.releasePending(tenant,p.browserTokenDigest,lease)).toBe(true);
  expect(await state(p)).toMatchObject({Status:'READY',VerifyLease:null});
  const otherLease=await claim(p);
  await expect(writer.consume(tenant,p.browserTokenDigest,lease,r,scope,resolve)).rejects.toThrow('MESSAGE_PROOF_DENIED');
  expect(await writer.cancel(tenant,p.browserTokenDigest)).toBe(true);
  await expect(writer.consume(tenant,p.browserTokenDigest,otherLease,r,scope,resolve)).rejects.toThrow('MESSAGE_PROOF_DENIED');
 });
 it('atomic writer rolls back consumption if the account resolution is foreign or fails',async()=>{
  const p=await pending(),lease=await claim(p),r=await receiptFor(p);
  await expect(writer.consume(tenant,p.browserTokenDigest,lease,r,scope,async()=>otherAccount)).rejects.toThrow('ACCOUNT_SCOPE_DENIED');
  expect(await state(p)).toMatchObject({Status:'VERIFYING'});
  const count=await pool.request().input('challenge',sql.UniqueIdentifier,p.challengeId)
   .query<{C:number}>('SELECT COUNT(*) C FROM dbo.CutClubCustomerSession WHERE AuthProofChallengeID=@challenge');
  expect(count.recordset[0].C).toBe(0);
  await expect(writer.consume(tenant,p.browserTokenDigest,lease,r,scope,async()=>{throw Error('synthetic account writer failure');})).rejects.toThrow('synthetic account writer failure');
  expect(await state(p)).toMatchObject({Status:'VERIFYING'});
 });
 it('rejects expired pending data; cancellation never issues proof',async()=>{
  const p=await pending(),lease=await claim(p),r=await receiptFor(p);
  const old=await sqlNow()-2000;
  await pool.request().input('digest',sql.Char(64),p.browserTokenDigest).input('created',sql.DateTime2(3),new Date(old)).input('expires',sql.DateTime2(3),new Date(old+1000))
    .query('UPDATE dbo.CutClubMessagePending SET CreatedAtUtc=@created,ExpiresAtUtc=@expires WHERE TokenDigest=@digest');
  await expect(writer.consume(tenant,p.browserTokenDigest,lease,r,scope,resolve)).rejects.toThrow('MESSAGE_PROOF_DENIED');
  expect(await state(p)).toMatchObject({Status:'VERIFYING'});
 });
 it.each(['ON','OFF'] as const)('uses exact SQL OUTPUT evidence with NOCOUNT %s, never driver rowsAffected',async setting=>{
  const password=process.env.CUT_CLUB_EPHEMERAL_AGENT_PASSWORD;
  if(!password)throw Error('ISOLATED_PASSWORD_MISSING');
  // One connection keeps the session option for all actual transaction writes.
  const dedicated=await new sql.ConnectionPool({server:'127.0.0.1',port:1433,database:'last132_agent',user:'drvo_agent',password,
     options:{encrypt:false,trustServerCertificate:true},pool:{max:1,min:1,idleTimeoutMillis:30000}}).connect();
  try{
   // Factory asserts @@OPTIONS before AND after every write inside the actual
   // pinned transaction; standalone pool queries can reset the setting.
   const isolated=await createIsolatedMessageDraftWriter(dedicated,{sessionNoCount:setting});
   const start=await sqlNow(),p:MessagePending={tenantId:tenant,requestId:randomUUID(),challengeId:randomUUID(),phone,purpose:'LOGIN',
    browserTokenDigest:dig(randomUUID()),scope,createdAtMs:start,expiresAtMs:start+120000,status:'READY',lease:null};
   const issued={...p,message:'CUT CLUB: أؤكد تسجيل الدخول. طلب: '+'A'.repeat(32)};
   await isolated.prepare(issued,p);
   const lease=randomUUID();expect(await isolated.claim(tenant,p.browserTokenDigest,lease)).not.toBeNull();
   expect(await isolated.releasePending(tenant,p.browserTokenDigest,lease)).toBe(true);
   const nextLease=randomUUID();expect(await isolated.claim(tenant,p.browserTokenDigest,nextLease)).not.toBeNull();
   const token=await isolated.consume(tenant,p.browserTokenDigest,nextLease,await receiptFor(p),scope,resolve);
   expect(await isolated.maySpend(tenant,token,60_000)).toBe(false);
   const cancel={...p,requestId:randomUUID(),challengeId:randomUUID(),browserTokenDigest:dig(randomUUID())};
   await isolated.prepare({...cancel,message:issued.message},cancel);
   expect(await isolated.cancel(tenant,cancel.browserTokenDigest)).toBe(true);
   const otp=await makeOtp(),otpToken=await isolated.consumeOtp(tenant,otp.pendingDigest,otp.lease,otp.receipt,resolve);
   expect(await isolated.maySpend(tenant,otpToken,60_000)).toBe(true);
  }finally{await dedicated.close();}
 });
 it('canonical-token assembly uses existing member digest and actual binding resolver inside the consume transaction',async()=>{
  const canonical=await createIsolatedMessageDraftWriter(pool,{memberDomainDigest:true,sessionNoCount:'ON'});
  const start=await sqlNow(),p:MessagePending={tenantId:tenant,requestId:randomUUID(),challengeId:randomUUID(),phone,purpose:'LOGIN',
    browserTokenDigest:digestToken(randomUUID()),scope,createdAtMs:start,expiresAtMs:start+120000,status:'READY',lease:null};
  await canonical.prepare({...p,message:'CUT CLUB: أؤكد تسجيل الدخول. طلب: '+'A'.repeat(32)},p);
  const lease=randomUUID();expect(await canonical.claim(tenant,p.browserTokenDigest,lease)).not.toBeNull();
  const token=await canonical.consume(tenant,p.browserTokenDigest,lease,await receiptFor(p),scope,async(tx,tel,number)=>{
    const identity=await bindVerifiedPhoneInTransaction(tx,tel,number);expect(identity.linkStatus).toBe('ACTIVE');return identity.accountId;
  });
  const row=await pool.request().input('digest',sql.Char(64),digestToken(token))
    .query<{AccountID:string;AuthProofMethod:string}>('SELECT AccountID,AuthProofMethod FROM dbo.CutClubCustomerSession WHERE TokenDigest=@digest');
  expect(row.recordset[0]?.AccountID?.toLowerCase()).toBe(account);
  expect(row.recordset[0]?.AuthProofMethod).toBe('WHATSAPP_MESSAGE');
  expect(await canonical.maySpend(tenant,token,60_000)).toBe(false);
 });
 it('explicit verified ordinary OTP is fresh, atomically consumed, scoped, and replay-safe while global pause gives no bypass',async()=>{
  const o=await makeOtp(),token=await writer.consumeOtp(tenant,o.pendingDigest,o.lease,o.receipt,resolve);
  const old=process.env.CUT_CLUB_OTP_DISABLED;
  process.env.CUT_CLUB_OTP_DISABLED='true';
  try {
   expect(await writer.maySpend(tenant,token,60_000)).toBe(true);
   expect(await writer.maySpend(foreign,token,60_000)).toBe(false);
   expect(await writer.maySpend(tenant,legacyToken,60_000)).toBe(false);
   const r=await pool.request().input('digest',sql.Char(64),dig(token)).query('SELECT AuthProofMethod,AuthVerifiedAtUtc,OtpVerifiedAtUtc FROM dbo.CutClubCustomerSession WHERE TokenDigest=@digest');
   expect(r.recordset[0]?.AuthProofMethod).toBe('OTP');expect(r.recordset[0]?.AuthVerifiedAtUtc).toEqual(r.recordset[0]?.OtpVerifiedAtUtc);
   await expect(writer.consumeOtp(tenant,o.pendingDigest,o.lease,o.receipt,resolve)).rejects.toThrow('OTP_PROOF_DENIED');
   await pool.request().input('digest',sql.Char(64),dig(token)).query('UPDATE dbo.CutClubCustomerSession SET AuthVerifiedAtUtc=DATEADD(MINUTE,-10,CreatedAtUtc),OtpVerifiedAtUtc=DATEADD(MINUTE,-10,CreatedAtUtc) WHERE TokenDigest=@digest');
   expect(await writer.maySpend(tenant,token,60_000)).toBe(false);
  }finally{if(old===undefined)delete process.env.CUT_CLUB_OTP_DISABLED;else process.env.CUT_CLUB_OTP_DISABLED=old;}
 });
});
