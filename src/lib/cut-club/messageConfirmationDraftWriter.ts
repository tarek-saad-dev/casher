/** Isolated SQL writer draft. No production route imports this module. */
import {isCutClubDualRuntimeReleased} from './messageConfirmationRuntimeGate';
import {digestMemberSessionToken} from './memberSessionDigest';
import {createHash,randomBytes} from 'node:crypto';
import sql, {type ConnectionPool,type Transaction} from 'mssql';
import { canConsumeMessage, hasFreshVerifiedOtp, validateProviderStart,
 type AuthProof,type MessagePending,type PairedProviderScope,type ProviderReceipt,type ExpectedMessageStart,type ProviderStarted } from './messageConfirmationDraftPolicy';

type PendingRow={
 TokenDigest:string;TenantId:string;RequestID:string;ChallengeID:string;PhoneNormalized:string;Purpose:MessagePending['purpose'];
 ProviderBusinessID:string;ProviderIntegrationID:string;ProviderChannelID:string;ProviderAccountKey:string;DestinationPhone:string;
 Status:MessagePending['status'];VerifyLease:string|null;CreatedAtUtc:Date;ExpiresAtUtc:Date;
};
type AccountResolver=(tx:Transaction,tenantId:string,phone:string)=>Promise<string>;
type VerifiedOtpReceipt={tenantId:string;challengeId:string;phone:string;purpose:MessagePending['purpose'];verified:true};
const lower=(s:string)=>s.toLowerCase();
const digest=(token:string)=>createHash('sha256').update(token).digest('hex');
const fields='TokenDigest,TenantId,RequestID,ChallengeID,PhoneNormalized,Purpose,ProviderBusinessID,ProviderIntegrationID,ProviderChannelID,ProviderAccountKey,DestinationPhone,Status,VerifyLease,CreatedAtUtc,ExpiresAtUtc';
const output=fields.split(',').map(field=>'INSERTED.'+field).join(',');
function fromRow(row:PendingRow):MessagePending {
 return {tenantId:lower(row.TenantId),requestId:lower(row.RequestID),challengeId:lower(row.ChallengeID),
   phone:row.PhoneNormalized,purpose:row.Purpose,browserTokenDigest:row.TokenDigest,scope:{
     businessId:lower(row.ProviderBusinessID),integrationId:lower(row.ProviderIntegrationID),channelId:lower(row.ProviderChannelID),
     accountKey:row.ProviderAccountKey,destinationPhone:row.DestinationPhone},
   status:row.Status,lease:row.VerifyLease===null?null:lower(row.VerifyLease),
   createdAtMs:row.CreatedAtUtc.getTime(),expiresAtMs:row.ExpiresAtUtc.getTime()};
}
const req=(tx:Transaction)=>new sql.Request(tx);
async function now(tx:Transaction):Promise<Date>{
 const out=await req(tx).query<{NowUtc:Date}>('SELECT CAST(SYSUTCDATETIME() AS DATETIME2(3)) AS NowUtc');
 if(!out.recordset[0])throw Error('SQL_CLOCK_UNAVAILABLE');
 return out.recordset[0].NowUtc;
}
type TestNoCount='ON'|'OFF';
async function assertSessionOption(tx:Transaction,mode:TestNoCount){
 const r=await req(tx).query<{NoCount:number}>('SELECT @@OPTIONS & 512 AS NoCount');
 if(r.recordset[0]?.NoCount!==(mode==='ON'?512:0))throw Error('ISOLATED_NOCOUNT_FIXTURE_MISMATCH');
}
async function transaction<T>(db:ConnectionPool,op:(tx:Transaction)=>Promise<T>,testNoCount?:TestNoCount):Promise<T>{
 const tx=new sql.Transaction(db);
 await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
 try{
  // mssql may reset session options between independent pooled requests.
  // This is a test-only option on a pinned transaction connection, asserted
  // before and after the actual mutations rather than on another connection.
  if(testNoCount){
   await req(tx).batch(testNoCount==='ON'?'SET NOCOUNT ON':'SET NOCOUNT OFF');
   await assertSessionOption(tx,testNoCount);
  }
  const value=await op(tx);
  if(testNoCount)await assertSessionOption(tx,testNoCount);
  await tx.commit();return value;
 }
 catch(error){await tx.rollback().catch(()=>null);throw error;}
}
function target(r:sql.Request,tenant:string,browserDigest:string){
 return r.input('tenant',sql.UniqueIdentifier,tenant).input('digest',sql.Char(64),browserDigest);
}
async function issueSession(tx:Transaction,resolve:AccountResolver,tenantId:string,phone:string,challenge:string,method:'OTP'|'WHATSAPP_MESSAGE',verifiedAt:Date,createdAt:Date,sessionDigest:(token:string)=>string){
 const account=await resolve(tx,tenantId,phone);
 const matches=await req(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('account',sql.UniqueIdentifier,account)
   .input('phone',sql.NVarChar(20),phone).query<{AccountID:string}>(`
   SELECT a.AccountID FROM dbo.CutClubMemberAccount a WITH(UPDLOCK,HOLDLOCK)
   JOIN dbo.Tenant t ON t.TenantId=a.TenantId AND t.Status=N'active'
   WHERE a.AccountID=@account AND a.TenantId=@tenant AND a.PhoneNormalized=@phone AND a.AccessStatus='ENABLED'`);
 if(matches.recordset.length!==1)throw Error('ACCOUNT_SCOPE_DENIED');
 const token=randomBytes(32).toString('base64url');
 const tokenDigest=sessionDigest(token);
 const inserted=await target(req(tx),tenantId,tokenDigest).input('account',sql.UniqueIdentifier,account)
  .input('challenge',sql.UniqueIdentifier,challenge).input('method',sql.VarChar(24),method)
  .input('at',sql.DateTime2(3),verifiedAt).input('created',sql.DateTime2(3),createdAt)
  .query<{TokenDigest:string;TenantId:string}>(`INSERT dbo.CutClubCustomerSession(TokenDigest,TenantId,AccountID,CreatedAtUtc,ExpiresAtUtc,
      AuthProofMethod,AuthVerifiedAtUtc,OtpVerifiedAtUtc,AuthProofChallengeID)
    OUTPUT INSERTED.TokenDigest,INSERTED.TenantId
    VALUES(@digest,@tenant,@account,@created,DATEADD(DAY,180,@created),@method,@at,
      CASE WHEN @method='OTP' THEN @at ELSE NULL END,@challenge)`);
 if(inserted.recordset.length!==1||inserted.recordset[0].TokenDigest!==tokenDigest||lower(inserted.recordset[0].TenantId)!==tenantId)throw Error('SESSION_ISSUE_FAILED');
 return token;
}

/** Test only factory: refuses all remote/live environments even with env flags.
 * Future routes require a reviewed separately activated factory and trusted adapter. */
export async function createIsolatedMessageDraftWriter(db:ConnectionPool,testOptions:{sessionNoCount?:TestNoCount;memberDomainDigest?:boolean}={}){
 // mssql exposes its connection config at runtime but omits it from public TS types.
 // Inspect strictly; absence or unknown shape must fail closed, not bypass the guard.
 const config:unknown=Reflect.get(db,'config');
 const localConfig=!!config&&typeof config==='object'&&'server' in config&&'database' in config&&
   config.server==='127.0.0.1'&&config.database==='last132_agent';
 if(process.env.CI!=='true'||process.env.CUT_CLUB_EPHEMERAL_SQL!=='1'||
   process.env.CUT_CLUB_EPHEMERAL_HOST!=='127.0.0.1'||process.env.CLOUD_DB_SERVER||process.env.DB_SERVER||
   !localConfig)
   throw Error('DRAFT_WRITER_ISOLATED_ONLY');
 const database=await db.request().query<{Name:string}>('SELECT DB_NAME() AS Name');
 if(database.recordset[0]?.Name!=='last132_agent')throw Error('DRAFT_WRITER_ISOLATED_ONLY');
 return assembleMessageWriter(db,testOptions,testOptions.memberDomainDigest?digestMemberSessionToken:digest);
}

/** Read-only schema contract: never send a provider request when the
 * explicit proof columns, strict constraints or pending registry are absent. */
export async function isCanonicalMessageProofSchemaReady(db:ConnectionPool):Promise<boolean>{
 const result=await db.request().query<{Ready:number}>(`
 SELECT CASE WHEN OBJECT_ID(N'dbo.CutClubMessagePending',N'U') IS NOT NULL
  AND OBJECT_ID(N'dbo.CutClubMessageReceiverPair',N'U') IS NOT NULL
  AND COL_LENGTH(N'dbo.CutClubCustomerSession',N'AuthProofMethod') IS NOT NULL
  AND COL_LENGTH(N'dbo.CutClubCustomerSession',N'AuthVerifiedAtUtc') IS NOT NULL
  AND COL_LENGTH(N'dbo.CutClubCustomerSession',N'OtpVerifiedAtUtc') IS NOT NULL
  AND COL_LENGTH(N'dbo.CutClubCustomerSession',N'AuthProofChallengeID') IS NOT NULL
  AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE name=N'CK_CutClubSession_AuthProof'
     AND parent_object_id=OBJECT_ID(N'dbo.CutClubCustomerSession') AND is_disabled=0 AND is_not_trusted=0)
  AND EXISTS(SELECT 1 FROM sys.indexes WHERE name=N'UX_CutClubSession_AuthProofChallenge'
     AND object_id=OBJECT_ID(N'dbo.CutClubCustomerSession') AND is_unique=1 AND is_disabled=0)
  AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE name=N'CK_CutClubMessagePending_ExactStatus'
     AND parent_object_id=OBJECT_ID(N'dbo.CutClubMessagePending') AND is_disabled=0 AND is_not_trusted=0)
  THEN 1 ELSE 0 END AS Ready`);
 return result.recordset[0]?.Ready===1;
}
/** Canonical production assembly; unreachable unless a separately reviewed code release gate changes. */
export function createCanonicalMessageWriter(db:ConnectionPool){
 if(!isCutClubDualRuntimeReleased())throw Error('MESSAGE_CONFIRMATION_UNAVAILABLE');
 return assembleMessageWriter(db,{},digestMemberSessionToken);
}
function assembleMessageWriter(db:ConnectionPool,testOptions:{sessionNoCount?:TestNoCount},sessionDigest:(token:string)=>string){
 const runTx=<T>(op:(tx:Transaction)=>Promise<T>)=>transaction(db,op,testOptions.sessionNoCount);

 return {
  /** Persist only a prevalidated, authenticated paired-provider start.
   * Caller must obtain scope/receipt from trusted server integration, never from browser JSON. */
  async prepare(started:ProviderStarted,expected:ExpectedMessageStart){
   return runTx(async tx=>{
    const at=await now(tx);
    const p=validateProviderStart(started,expected,at.getTime());
    if(!p)throw Error('INVALID_PENDING');
    const r=await target(req(tx),p.tenantId,p.browserTokenDigest)
      .input('requestId',sql.UniqueIdentifier,p.requestId).input('challenge',sql.UniqueIdentifier,p.challengeId)
      .input('phone',sql.NVarChar(20),p.phone).input('purpose',sql.VarChar(24),p.purpose)
      .input('business',sql.UniqueIdentifier,p.scope.businessId).input('integration',sql.UniqueIdentifier,p.scope.integrationId)
      .input('channel',sql.UniqueIdentifier,p.scope.channelId).input('accountKey',sql.NVarChar(256),p.scope.accountKey)
      .input('destination',sql.NVarChar(20),p.scope.destinationPhone).input('created',sql.DateTime2(3),new Date(p.createdAtMs))
      .input('expires',sql.DateTime2(3),new Date(p.expiresAtMs)).query<{TokenDigest:string;TenantId:string}>(`
      INSERT dbo.CutClubMessagePending(TokenDigest,TenantId,RequestID,ChallengeID,PhoneNormalized,Purpose,
        ProviderBusinessID,ProviderIntegrationID,ProviderChannelID,ProviderAccountKey,DestinationPhone,Status,CreatedAtUtc,ExpiresAtUtc)
      OUTPUT INSERTED.TokenDigest,INSERTED.TenantId
      SELECT @digest,@tenant,@requestId,@challenge,@phone,@purpose,@business,@integration,@channel,@accountKey,@destination,
        'READY',@created,@expires FROM dbo.Tenant WITH(HOLDLOCK) WHERE TenantId=@tenant AND Status=N'active'`);
    if(r.recordset.length!==1||r.recordset[0].TokenDigest!==p.browserTokenDigest||lower(r.recordset[0].TenantId)!==p.tenantId)throw Error('TENANT_SCOPE_DENIED');
   });
  },
  /** CAS READY -> VERIFYING; the database, not process clock, owns expiry. */
  async claim(tenant:string,browserDigest:string,lease:string){
   return runTx(async tx=>{
   const r=await target(req(tx),tenant,browserDigest).input('lease',sql.UniqueIdentifier,lease)
    .query<PendingRow>(`UPDATE dbo.CutClubMessagePending SET Status='VERIFYING',VerifyLease=@lease
      OUTPUT ${output} WHERE TenantId=@tenant AND TokenDigest=@digest AND Status='READY' AND VerifyLease IS NULL
      AND ExpiresAtUtc>SYSUTCDATETIME() AND CreatedAtUtc<=SYSUTCDATETIME()`);
   if(r.recordset.length!==1)return null;
   const claimed=fromRow(r.recordset[0]);
   return claimed.tenantId===tenant&&claimed.browserTokenDigest===browserDigest&&claimed.lease===lease&&claimed.status==='VERIFYING'?claimed:null;
   });
  },
  /** Release a lease only for a trusted pending/outage result; a consumed
   * provider result with lost receipt must never become a session on retry. */
  async releasePending(tenant:string,browserDigest:string,lease:string){
   return runTx(async tx=>{
   const r=await target(req(tx),tenant,browserDigest).input('lease',sql.UniqueIdentifier,lease)
    .query<{TokenDigest:string;TenantId:string}>(`UPDATE dbo.CutClubMessagePending SET Status='READY',VerifyLease=NULL
      OUTPUT INSERTED.TokenDigest,INSERTED.TenantId WHERE TenantId=@tenant AND TokenDigest=@digest AND Status='VERIFYING' AND VerifyLease=@lease
      AND ExpiresAtUtc>SYSUTCDATETIME()`);
   return r.recordset.length===1&&r.recordset[0].TokenDigest===browserDigest&&lower(r.recordset[0].TenantId)===tenant;
   });
  },
  async cancel(tenant:string,browserDigest:string){
   return runTx(async tx=>{
   const r=await target(req(tx),tenant,browserDigest).query<{TokenDigest:string;TenantId:string}>(`UPDATE dbo.CutClubMessagePending SET Status='CANCELLED',VerifyLease=NULL
      OUTPUT INSERTED.TokenDigest,INSERTED.TenantId WHERE TenantId=@tenant AND TokenDigest=@digest AND Status IN('READY','VERIFYING')`);
   return r.recordset.length===1&&r.recordset[0].TokenDigest===browserDigest&&lower(r.recordset[0].TenantId)===tenant;
   });
  },
  /** Only a typed authenticated provider receipt can enter this transaction.
   * Wrong lease/tenant/token/phone/purpose/scope/receipt/expiry is rejected.
   * Consume, account resolution and explicit session proof commit together. */
  async consume(tenant:string,browserDigest:string,lease:string,receipt:ProviderReceipt,scope:PairedProviderScope,resolve:AccountResolver){
   return runTx(async tx=>{
    const found=await target(req(tx),tenant,browserDigest).query<PendingRow>(`SELECT ${fields}
       FROM dbo.CutClubMessagePending WITH(UPDLOCK,HOLDLOCK) WHERE TenantId=@tenant AND TokenDigest=@digest`);
    const row=found.recordset[0];
    const at=await now(tx);
    if(!row||!canConsumeMessage(fromRow(row),receipt,scope,tenant,browserDigest,lease,at.getTime()))throw Error('MESSAGE_PROOF_DENIED');
    const updated=await target(req(tx),tenant,browserDigest).input('lease',sql.UniqueIdentifier,lease)
     .input('inbound',sql.DateTime2(3),new Date(receipt.inboundAtMs)).input('providerConsumed',sql.DateTime2(3),new Date(receipt.consumedAtMs))
     .input('at',sql.DateTime2(3),at).query<{TokenDigest:string;TenantId:string;Status:string}>(`UPDATE dbo.CutClubMessagePending SET Status='CONSUMED',VerifyLease=NULL,
      InboundAtUtc=@inbound,ProviderConsumedAtUtc=@providerConsumed,ConsumedAtUtc=@at
      OUTPUT INSERTED.TokenDigest,INSERTED.TenantId,INSERTED.Status WHERE TenantId=@tenant AND TokenDigest=@digest AND Status='VERIFYING' AND VerifyLease=@lease AND ExpiresAtUtc>@at
       AND ExpiresAtUtc>SYSUTCDATETIME()`);
    if(updated.recordset.length!==1||updated.recordset[0].TokenDigest!==browserDigest||lower(updated.recordset[0].TenantId)!==tenant||updated.recordset[0].Status!=='CONSUMED')throw Error('MESSAGE_PROOF_DENIED');
    return issueSession(tx,resolve,tenant,row.PhoneNormalized,lower(row.ChallengeID),'WHATSAPP_MESSAGE',new Date(receipt.consumedAtMs),at,sessionDigest);
   });
  },
  /** Consumes a verified, leased ordinary OTP and writes explicit OTP proof.
   * This is the safe future replacement for creation-time inference. */
  async consumeOtp(tenant:string,browserDigest:string,lease:string,receipt:VerifiedOtpReceipt,resolve:AccountResolver){
   return runTx(async tx=>{
    const picked=await target(req(tx),tenant,browserDigest).input('lease',sql.UniqueIdentifier,lease)
      .query<{PhoneNormalized:string;Purpose:MessagePending['purpose'];ChallengeID:string}>(`
       SELECT PhoneNormalized,Purpose,ChallengeID FROM dbo.CutClubOtpPending WITH(UPDLOCK,HOLDLOCK)
       WHERE TenantId=@tenant AND TokenDigest=@digest AND Status='VERIFYING' AND VerifyLease=@lease
        AND ConsumedAtUtc IS NULL AND ExpiresAtUtc>SYSUTCDATETIME()`);
    const p=picked.recordset[0];
    if(!p||receipt?.verified!==true||receipt.tenantId!==tenant||receipt.phone!==p.PhoneNormalized||
       receipt.purpose!==p.Purpose||receipt.challengeId!==lower(p.ChallengeID))throw Error('OTP_PROOF_DENIED');
    const at=await now(tx);
    const updated=await target(req(tx),tenant,browserDigest).input('lease',sql.UniqueIdentifier,lease).input('at',sql.DateTime2(3),at)
      .query<{TokenDigest:string;TenantId:string;Status:string}>(`UPDATE dbo.CutClubOtpPending SET Status='CONSUMED',VerifyLease=NULL,ConsumedAtUtc=@at
       OUTPUT INSERTED.TokenDigest,INSERTED.TenantId,INSERTED.Status WHERE TenantId=@tenant AND TokenDigest=@digest AND Status='VERIFYING' AND VerifyLease=@lease
        AND ConsumedAtUtc IS NULL AND ExpiresAtUtc>@at AND ExpiresAtUtc>SYSUTCDATETIME()`);
    if(updated.recordset.length!==1||updated.recordset[0].TokenDigest!==browserDigest||lower(updated.recordset[0].TenantId)!==tenant||updated.recordset[0].Status!=='CONSUMED')throw Error('OTP_PROOF_DENIED');
    return issueSession(tx,resolve,tenant,p.PhoneNormalized,lower(p.ChallengeID),'OTP',at,at,sessionDigest);
   });
  },
  /** No global pause parameter: only linked, enabled account and explicit fresh OTP proof. */
  async maySpend(tenant:string,token:string,maxAgeMs:number){
   const rows=await target(db.request(),tenant,sessionDigest(token)).query<{Method:AuthProof['method'];VerifiedAt:Date|null;OtpAt:Date|null;NowUtc:Date}>(`
      SELECT s.AuthProofMethod AS Method,s.AuthVerifiedAtUtc AS VerifiedAt,s.OtpVerifiedAtUtc AS OtpAt,
        CAST(SYSUTCDATETIME() AS DATETIME2(3)) AS NowUtc
      FROM dbo.CutClubCustomerSession s JOIN dbo.CutClubMemberAccount a ON a.AccountID=s.AccountID AND a.TenantId=s.TenantId
      JOIN dbo.Tenant t ON t.TenantId=s.TenantId AND t.Status=N'active'
      WHERE s.TenantId=@tenant AND s.TokenDigest=@digest AND s.RevokedAtUtc IS NULL AND s.ExpiresAtUtc>SYSUTCDATETIME()
       AND a.AccessStatus='ENABLED' AND a.LinkStatus='ACTIVE' AND a.LegacyClientID IS NOT NULL AND s.AuthProofChallengeID IS NOT NULL`);
   const r=rows.recordset[0];
   return !!r&&hasFreshVerifiedOtp({method:r.Method,verifiedAtMs:r.VerifiedAt?.getTime()??null,otpVerifiedAtMs:r.OtpAt?.getTime()??null},r.NowUtc.getTime(),maxAgeMs);
  },
 };
}
