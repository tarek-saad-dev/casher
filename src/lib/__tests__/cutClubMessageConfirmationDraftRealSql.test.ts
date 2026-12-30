import {beforeAll,afterAll,describe,it,expect,vi} from 'vitest';
import {NextRequest} from 'next/server';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import sql from 'mssql';
import {createIsolatedMessageDraftWriter} from '../cut-club/messageConfirmationDraftWriter';
import {bindVerifiedPhoneInTransaction,digestToken,getCutClubSession,cutClubSessionMaySpend,signInCutClubWithoutOtp} from '../cut-club/memberOtp';
import {POST as canonicalStart} from '@/app/api/public/cut-club/auth/message-confirmation/start/route';
import {POST as ordinaryOtpStart} from '@/app/api/public/cut-club/auth/start/route';
import {POST as ordinaryOtpVerify} from '@/app/api/public/cut-club/auth/verify/route';
import {POST as canonicalPoll} from '@/app/api/public/cut-club/auth/message-confirmation/poll/route';
import {GET as canonicalMode} from '@/app/api/public/cut-club/auth/mode/route';
import type {MessagePending,PairedProviderScope,ProviderReceipt} from '../cut-club/messageConfirmationDraftPolicy';

// Deliberate test-only dependency injection; these routes are hard OFF in actual builds.
const runtimeFixture=vi.hoisted(()=>({release:false,config:vi.fn()}));
vi.mock('@/lib/cut-club/messageConfirmationRuntimeGate',()=>({isCutClubDualRuntimeReleased:()=>runtimeFixture.release}));
vi.mock('@/lib/db',async()=>({sql:(await import('mssql')).default,getPool:async()=>pool,getLocalPool:async()=>pool}));
vi.mock('@/lib/integrations/drvowaConfig',()=>({getDrvowaIntegrationConfig:runtimeFixture.config}));
const enabled=process.env.CUT_CLUB_EPHEMERAL_SQL==='1'&&process.env.CUT_CLUB_EPHEMERAL_HOST==='127.0.0.1'&&process.env.CI==='true';
const tenant='413d433e-f36b-1410-8820-009ec495c7e1',foreign='513d433e-f36b-1410-8820-009ec495c7e2';
const phone='201000001234',account=randomUUID(),otherAccount=randomUUID();
const mappingEvidenceId=randomUUID();
const providerOrigin='https://provider.synthetic.invalid';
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
  await pool.request().batch(readFileSync('docs/cut-club-message-confirmation-draft-v2/receiver-pair.UNREGISTERED.sql','utf8'));
  await pool.request().input('tenant',sql.UniqueIdentifier,tenant).input('business',sql.UniqueIdentifier,scope.businessId)
   .input('integration',sql.UniqueIdentifier,scope.integrationId).input('channel',sql.UniqueIdentifier,scope.channelId)
   .input('account',sql.NVarChar(256),scope.accountKey).input('destination',sql.NVarChar(20),scope.destinationPhone)
   .input('origin',sql.NVarChar(512),providerOrigin).input('proof',sql.UniqueIdentifier,mappingEvidenceId)
   .query(`INSERT dbo.CutClubMessageReceiverPair(TenantId,ProviderBusinessID,ProviderIntegrationID,ProviderChannelID,ProviderAccountKey,DestinationPhone,ProviderOrigin,MappingEvidenceID,VerifiedAtUtc,State)
    VALUES(@tenant,@business,@integration,@channel,@account,@destination,@origin,@proof,SYSUTCDATETIME(),'VERIFIED')`);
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
 it('synthetic real-SQL future runtime BFF uses signed provider capability/start/pending/verified and blocks revoked receiver mid-consume',async()=>{
  const key='synthetic-runtime-bff-key-1234567890',apiKey='synthetic-provider-integration-only';
  const req=(body:unknown,method='POST')=>new NextRequest('https://casher.synthetic.invalid/api/public/cut-club/auth/message-confirmation',
    {method,headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},...(method==='POST'?{body:JSON.stringify(body)}:{})});
  const challenges=new Map<string,{tenantId:string;requestId:string;challengeId:string;phone:string;purpose:'LOGIN';scope:PairedProviderScope;createdAtMs:number;expiresAtMs:number;message:string}>();
  const pendingSeen=new Set<string>();let revokeOnConsume=false;let otpChallenge:string|null=null;
  runtimeFixture.release=true;
  runtimeFixture.config.mockResolvedValue({status:'ACTIVE',drvowaBaseUrl:providerOrigin,drvowaIntegrationId:scope.integrationId,inboundApiKey:apiKey});
  vi.stubEnv('CUT_CLUB_MEMBER_WALLET_ENABLED','true');vi.stubEnv('CUT_CLUB_AUTH_TENANT_ID',tenant);vi.stubEnv('CUT_CLUB_AUTH_TENANT_CODE','CUT_SALON_TEST');
  vi.stubEnv('CUT_CLUB_BFF_SHARED_KEY',key);vi.stubEnv('CUT_CLUB_OTP_DISABLED','false');
  const fakeFetch=vi.fn(async(url:string,init:RequestInit)=>{
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer '+apiKey);
    const body=JSON.parse(String(init.body));
    if(url===providerOrigin+'/api/external/v1/otp/send'){
      expect(body.phone).toBe(phone);expect(body.purpose).toBe('LOGIN');
      otpChallenge=randomUUID();
      return Response.json({challengeId:otpChallenge,status:'SENT',expiresAtUtc:new Date(await sqlNow()+240000).toISOString(),resendAfterSec:60,idempotentReplay:false});
    }
    if(url===providerOrigin+'/api/external/v1/otp/verify'){
      expect(body.phone).toBe(phone);expect(body.purpose).toBe('LOGIN');expect(body.challengeId).toBe(otpChallenge);expect(body.code).toBe('123456');
      return Response.json({verified:true,phoneNormalized:phone,purpose:'LOGIN'});
    }
    expect(url.startsWith(providerOrigin+'/api/external/v2/otp/message-confirmation/')).toBe(true);
    expect(init.redirect).toBe('error');expect(body.tenantId).toBe(tenant);
    if(url.endsWith('/capability'))return Response.json({available:true,tenantId:tenant,scope});
    if(url.endsWith('/start')){
      expect(Object.keys(body).sort()).toEqual(['phone','purpose','requestId','tenantId']);
      const createdAtMs=await sqlNow(),challengeId=randomUUID();
      const started={tenantId:tenant,requestId:String(body.requestId),challengeId,phone:String(body.phone),purpose:'LOGIN' as const,scope,
        createdAtMs,expiresAtMs:createdAtMs+120000,message:'CUT CLUB: أؤكد تسجيل الدخول. طلب: '+'A'.repeat(32)};
      challenges.set(challengeId,started);return Response.json(started);
    }
    const c=challenges.get(body.challengeId);expect(c).toBeDefined();if(!c)return Response.json({code:'INVALID'}, {status:410});
    expect(Object.keys(body).sort()).toEqual(['challengeId','phone','purpose','requestId','tenantId']);
    expect(body.requestId).toBe(c.requestId);expect(body.phone).toBe(c.phone);expect(body.purpose).toBe(c.purpose);
    if(!pendingSeen.has(c.challengeId)){pendingSeen.add(c.challengeId);return Response.json({status:'PENDING',verified:false});}
    if(revokeOnConsume)await pool.request().input('tenant',sql.UniqueIdentifier,tenant)
      .query("UPDATE dbo.CutClubMessageReceiverPair SET State='REVOKED',RevokedAtUtc=SYSUTCDATETIME() WHERE TenantId=@tenant");
    const stamp=await sqlNow();return Response.json({tenantId:c.tenantId,requestId:c.requestId,challengeId:c.challengeId,phone:c.phone,purpose:c.purpose,scope:c.scope,
      status:'CONSUMED',verified:true,inboundAtMs:stamp,consumedAtMs:stamp});
  });
  vi.stubGlobal('fetch',fakeFetch);
  const begin=async()=>{const response=await canonicalStart(req({phone,purpose:'LOGIN'}));
    expect(response.status).toBe(200);return await response.json() as {pendingToken:string;destinationPhone:string};};
  try{
   expect(await (await canonicalMode(req(null,'GET'))).json()).toEqual({ok:true,otpRequired:true,messageConfirmationAvailable:true,messageConfirmationDestination:scope.destinationPhone});
   const first=await begin();expect(first.destinationPhone).toBe(scope.destinationPhone);
   expect(await (await canonicalPoll(req({pendingToken:first.pendingToken}))).json()).toEqual({ok:true,status:'PENDING'});
   const verified=await canonicalPoll(req({pendingToken:first.pendingToken}));expect(verified.status).toBe(200);
   const result=await verified.json() as {status:string;sessionToken:string;linkStatus:string};expect(result.status).toBe('VERIFIED');expect(result.linkStatus).toBe('ACTIVE');
   expect((await getCutClubSession(result.sessionToken))?.accountId.toLowerCase()).toBe(account);
   expect(await cutClubSessionMaySpend(result.sessionToken)).toBe(false);
   expect((await canonicalPoll(req({pendingToken:first.pendingToken}))).status).toBe(410);
   // Same active OTP route when the future strict release is test-enabled;
   // provider V1 transport is mocked, actual verified proof/session writer is SQL.
   const otpStart=await ordinaryOtpStart(req({phone,purpose:'LOGIN'}));expect(otpStart.status).toBe(200);
   const otpPending=await otpStart.json() as {pendingToken:string};
   const otpVerified=await ordinaryOtpVerify(req({pendingToken:otpPending.pendingToken,code:'123456'}));expect(otpVerified.status).toBe(200);
   const otpSession=await otpVerified.json() as {sessionToken:string};
   expect((await getCutClubSession(otpSession.sessionToken))?.accountId.toLowerCase()).toBe(account);
   expect(await cutClubSessionMaySpend(otpSession.sessionToken)).toBe(true);
   const proof=await pool.request().input('digest',sql.Char(64),digestToken(otpSession.sessionToken))
      .query('SELECT AuthProofMethod,OtpVerifiedAtUtc FROM dbo.CutClubCustomerSession WHERE TokenDigest=@digest');
   expect(proof.recordset[0]?.AuthProofMethod).toBe('OTP');expect(proof.recordset[0]?.OtpVerifiedAtUtc).not.toBeNull();
   vi.stubEnv('CUT_CLUB_OTP_DISABLED','true');
   expect(await cutClubSessionMaySpend(result.sessionToken)).toBe(false);
   expect(await cutClubSessionMaySpend(otpSession.sessionToken)).toBe(true);
   await expect(signInCutClubWithoutOtp(phone,'LOGIN')).rejects.toThrow('OTP_REQUIRED');
   vi.stubEnv('CUT_CLUB_OTP_DISABLED','false');
   const second=await begin();expect(await (await canonicalPoll(req({pendingToken:second.pendingToken}))).json()).toEqual({ok:true,status:'PENDING'});
   revokeOnConsume=true;
   const denied=await canonicalPoll(req({pendingToken:second.pendingToken}));expect(denied.status).toBe(503);
   const stored=await pool.request().input('digest',sql.Char(64),digestToken(second.pendingToken))
      .query<{Status:string;ChallengeID:string}>('SELECT Status,ChallengeID FROM dbo.CutClubMessagePending WHERE TokenDigest=@digest');
   expect(stored.recordset[0].Status).toBe('VERIFYING');
   const issued=await pool.request().input('challenge',sql.UniqueIdentifier,stored.recordset[0].ChallengeID)
      .query<{C:number}>('SELECT COUNT(*) C FROM dbo.CutClubCustomerSession WHERE AuthProofChallengeID=@challenge');
   expect(issued.recordset[0].C).toBe(0);
  }finally{
    await pool.request().input('tenant',sql.UniqueIdentifier,tenant)
      .query("UPDATE dbo.CutClubMessageReceiverPair SET State='VERIFIED',RevokedAtUtc=NULL WHERE TenantId=@tenant");
    runtimeFixture.release=false;runtimeFixture.config.mockReset();vi.unstubAllEnvs();vi.unstubAllGlobals();
  }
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
