import 'server-only';
import type {Transaction,Request} from 'mssql';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { getPool, sql } from '@/lib/db';
import { autoLinkWaitingMembers } from '@/lib/cut-club/memberAutoLink';
import { sendDrvowaCutClubOtp, verifyDrvowaCutClubOtp, startDrvowaCutClubMessage, consumeDrvowaCutClubMessage, type CutClubOtpPurpose } from '@/lib/integrations/drvowaClient';

/** The POS staff session is NEVER accepted as a customer identity. */
/**
 * A member stays signed in on a device for 180 days, renewed on every visit
 * (Tarek 2026-12-25). Spending coins or gems needs a WhatsApp code entered in
 * the last 30 days (see CLUB_SPEND_OTP_MAX_AGE_SECONDS).
 */
export const CLUB_SESSION_SECONDS = 180 * 24 * 60 * 60;
export const CLUB_SPEND_OTP_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
/** Renew at most once a day so a busy page does not write on every request. */
const CLUB_SESSION_RENEW_SLACK_SECONDS = 24 * 60 * 60;
const tenantUuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const tokenRe = /^[a-zA-Z0-9_-]{43}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

/**
 * Emergency pause of the WhatsApp code (Tarek 2026-12-28: the WhatsApp number has a problem and work must
 * not stop). With CUT_CLUB_OTP_DISABLED=true a phone number signs in to CUT CLUB straight away (no code is
 * sent or asked), and spending needs no fresh code. Missing or any other value = the code is required as
 * usual. Switched by .github/workflows/cut-club-otp-switch.yml (otp-off / otp-on).
 */
export function cutClubOtpDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CUT_CLUB_OTP_DISABLED === 'true';
}

export class ClubAuthError extends Error {
  constructor(public readonly code: string, public readonly status: number) {
    super(code);
  }
}
export function cutClubTenant(env: NodeJS.ProcessEnv = process.env): string {
  const id = env.CUT_CLUB_AUTH_TENANT_ID;
  const code=env.CUT_CLUB_AUTH_TENANT_CODE?.trim();
  if (!id || !tenantUuid.test(id) || env.CUT_CLUB_MEMBER_WALLET_ENABLED !== 'true' ||
      !code || !/^[A-Za-z0-9_-]{3,64}$/.test(code))
    throw new ClubAuthError('CUT_CLUB_NOT_ENABLED', 503);
  return id.toLowerCase();
}
export function secureBffKey(received: string | null, env: NodeJS.ProcessEnv = process.env): boolean {
  const configured = env.CUT_CLUB_BFF_SHARED_KEY;
  if (env.CUT_CLUB_MEMBER_WALLET_ENABLED !== 'true' ||
      !configured || Buffer.byteLength(configured, 'utf8') < 32 ||
      !received?.startsWith('Bearer ')) return false;
  const supplied = received.slice(7);
  const a = createHash('sha256').update(configured).digest();
  const c = createHash('sha256').update(supplied).digest();
  return timingSafeEqual(a, c);
}
export function normalizeCutClubPhone(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 32) return null;
  const clean = input.replace(/[\s+\-().]/g, '');
  const phone = /^01[0125]\d{8}$/.test(clean) ? '2' + clean : clean.startsWith('0020') ? clean.slice(2) : clean;
  return /^201[0125]\d{8}$/.test(phone) ? phone : null;
}
export function digestToken(token: string): string {
  return createHash('sha256').update('cutclub-member-session-v1:').update(token).digest('hex');
}
export function newOpaque(): string { return randomBytes(32).toString('base64url'); }
export function validPurpose(p: unknown): p is CutClubOtpPurpose { return p === 'CUT_CLUB_SIGNUP' || p === 'LOGIN'; }
function goodToken(t: unknown): t is string { return typeof t === 'string' && tokenRe.test(t); }
function request(txOrPool: any) { return txOrPool.request ? txOrPool.request() : new sql.Request(txOrPool); }

export async function startCutClubOtp(raw: unknown, purpose: unknown) {
  const tenantId = cutClubTenant();
  const phone = normalizeCutClubPhone(raw);
  if (!phone || !validPurpose(purpose)) throw new ClubAuthError('INVALID_REQUEST', 400);
  // Fail closed BEFORE sending WhatsApp: never send a code that cannot be
  // persisted into the member session system due to a missing DB migration.
  const db = await getPool();
  const ready = await db.request()
    .input('tenant',sql.UniqueIdentifier,tenantId)
    .input('tenantCode',sql.NVarChar(64),process.env.CUT_CLUB_AUTH_TENANT_CODE)
    .query<{Ready:number}>(`
    SELECT CASE WHEN OBJECT_ID(N'dbo.CutClubOtpPending',N'U') IS NOT NULL
      AND OBJECT_ID(N'dbo.CutClubCustomerSession',N'U') IS NOT NULL
      AND OBJECT_ID(N'dbo.CutClubMemberAccount',N'U') IS NOT NULL
      AND COL_LENGTH(N'dbo.CutClubMemberAccount',N'AccessStatus') IS NOT NULL
      AND OBJECT_ID(N'dbo.CutClubMemberAccessAudit',N'U') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblClient',N'TenantId') IS NOT NULL
      AND EXISTS (SELECT 1 FROM dbo.Tenant
                  WHERE TenantId=@tenant AND Code=@tenantCode AND Status=N'active')
      THEN 1 ELSE 0 END AS Ready
  `);
  if(ready.recordset[0]?.Ready!==1)throw new ClubAuthError('CUT_CLUB_SCHEMA_NOT_READY',503);
  // Never send a code while the code is paused: the caller must use signInCutClubWithoutOtp.
  if (cutClubOtpDisabled()) throw new ClubAuthError('WHATSAPP_NOT_READY', 409);
  // DRVO is authoritative for 60s cooldown, per-phone/hour/day and business quota.
  // It issues and stores the OTP; we only persist a browser-bound pending capability.
  const sent = await sendDrvowaCutClubOtp({ phone, purpose, requestId: randomUUID() });
  if (!uuid.test(sent.challengeId) || !['SENT', 'UNKNOWN', 'SENDING'].includes(sent.status) ||
      !Number.isFinite(Date.parse(sent.expiresAtUtc)) ||
      Date.parse(sent.expiresAtUtc) > Date.now() + 300_000 ||
      Date.parse(sent.expiresAtUtc) <= Date.now())
    throw new ClubAuthError('OTP_PROVIDER_INVALID_RESPONSE', 503);
  const pendingToken = newOpaque();
  await db.request()
    .input('digest', sql.Char(64), digestToken(pendingToken))
    .input('tenant', sql.UniqueIdentifier, tenantId)
    .input('phone', sql.NVarChar(20), phone)
    .input('purpose', sql.VarChar(24), purpose)
    .input('requestId', sql.UniqueIdentifier, randomUUID())
    .input('challenge', sql.UniqueIdentifier, sent.challengeId)
    .input('expires', sql.DateTime2, new Date(sent.expiresAtUtc))
    .query(`INSERT dbo.CutClubOtpPending
      (TokenDigest,TenantId,PhoneNormalized,Purpose,RequestID,ChallengeID,Status,ExpiresAtUtc)
      VALUES (@digest,@tenant,@phone,@purpose,@requestId,@challenge,'READY',@expires)`);
  return { pendingToken, resendAfterSec: sent.resendAfterSec, expiresAtUtc: sent.expiresAtUtc };
}

/**
 * Sign-in while the WhatsApp code is paused (cutClubOtpDisabled): the typed number is signed in at once,
 * with no message sent and no code asked. Refuses when the code is not paused.
 */
export async function signInCutClubWithoutOtp(raw: unknown, purpose: unknown) {
  if (!cutClubOtpDisabled()) throw new ClubAuthError('OTP_REQUIRED', 409);
  const tenantId = cutClubTenant();
  const phone = normalizeCutClubPhone(raw);
  if (!phone || !validPurpose(purpose)) throw new ClubAuthError('INVALID_REQUEST', 400);
  const identity = await bindVerifiedPhone(tenantId, phone);
  const sessionToken = await createCutClubSession(tenantId, identity.accountId);
  return { otpSkipped: true as const, sessionToken, status: identity.linkStatus,
    expiresInSec: CLUB_SESSION_SECONDS };
}

export type VerifiedMemberIdentity = {
  accountId: string; tenantId: string; legacyClientId: number | null;
  linkStatus: 'ACTIVE' | 'UNLINKED' | 'REVIEW_REQUIRED' | 'SUSPENDED';
};

/** Only verified + consumed DRVO challenge may enter here. */
async function bindVerifiedPhone(tenantId: string, phone: string): Promise<VerifiedMemberIdentity> {
  const db = await getPool();
  const tx = new sql.Transaction(db);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    // Name, account and duplicate legacy matches are never disclosed before OTP.
    // A verified WhatsApp SIM alone DOES NOT authorize historical Casher balances.
    const rawMatches = await new sql.Request(tx)
      .input('tenant', sql.UniqueIdentifier, tenantId)
      .input('phone', sql.NVarChar(20), phone)
      .query<{ ClientID: number }>(`
        SELECT TOP (200) c.ClientID
        FROM dbo.TblClient AS c WITH (HOLDLOCK)
        CROSS APPLY (SELECT REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
          LTRIM(RTRIM(c.Mobile)), ' ', ''), '-', ''), '+', ''), '(', ''), ')', '')
          AS MobileClean) cleaned
        CROSS APPLY (SELECT CASE
          WHEN LEN(cleaned.MobileClean)=11 AND cleaned.MobileClean LIKE '01[0125]%'
            THEN '2' + cleaned.MobileClean
          WHEN LEN(cleaned.MobileClean)=14 AND cleaned.MobileClean LIKE '00201[0125]%'
            THEN SUBSTRING(cleaned.MobileClean, 3, 12)
          ELSE cleaned.MobileClean END AS Phone
        ) normalized
        WHERE c.TenantId=@tenant AND normalized.Phone=@phone
        ORDER BY c.ClientID
      `);
    const rows = rawMatches.recordset;
    const knownAccount = await new sql.Request(tx)
      .input('tenant', sql.UniqueIdentifier, tenantId)
      .input('phone', sql.NVarChar(20), phone)
      .query<{ AccountID: string; LegacyClientID: number | null; LinkStatus: VerifiedMemberIdentity['linkStatus']; AccessStatus: string; LinkProofType?: string | null }>(`
        SELECT AccountID,LegacyClientID,LinkStatus,AccessStatus,LinkProofType
        FROM dbo.CutClubMemberAccount WITH (UPDLOCK,HOLDLOCK)
        WHERE TenantId=@tenant AND PhoneNormalized=@phone
      `);
    if (knownAccount.recordset.length > 1) throw new ClubAuthError('ACCOUNT_REVIEW_REQUIRED',409);
    const current = knownAccount.recordset[0];
    // Suspension wins over re-verification and automatic binding. Keep the
    // authenticated identity for the status page, never return a wallet owner.
    if (current?.AccessStatus === 'SUSPENDED') {
      await tx.commit();
      return {accountId:current.AccountID,tenantId,legacyClientId:null,linkStatus:'SUSPENDED'};
    }
    if (current?.LinkStatus === 'ACTIVE') {
      // A trusted human review may pick the rightful account even when several
      // historic customers share a phone. Reject only if the approved record
      // no longer matches the verified tenant + phone.
      if (!current.LegacyClientID || !rows.some(row => row.ClientID === current.LegacyClientID)) {
        // OTP verified the account identity, not the historical wallet. Keep a
        // status-only session so the member can see the review screen. Leave the
        // historical binding for staff to resolve; never auto-claim another row.
        await tx.commit();
        return { accountId: current.AccountID, tenantId, legacyClientId: null, linkStatus: 'REVIEW_REQUIRED' };
      }
      await tx.commit();
      return { accountId: current.AccountID, tenantId, legacyClientId: current.LegacyClientID, linkStatus: 'ACTIVE' };
    }
    // Owner rule (Tarek 2026-12-26): duplicates were merged, so one number = one customer profile.
    // A verified WhatsApp code links the member to that profile straight away, new account or one
    // that was waiting for review; staff review is no longer a step. Only a number that still matches
    // several profiles stays REVIEW_REQUIRED, because the wallet owner can't be told apart, and so
    // does an account that staff deliberately unlinked (for example a recycled number).
    const maybeClientId=rows.length===1 && current?.LinkProofType!=='STAFF_UNLINKED' ? rows[0].ClientID : null;
    let autoClientId:number|null=null;
    if (maybeClientId) {
      const linked=await new sql.Request(tx)
        .input('tenant',sql.UniqueIdentifier,tenantId)
        .input('clientId',sql.Int,maybeClientId)
        .query<{AccountID:string}>(`
          SELECT TOP(1) AccountID FROM dbo.CutClubMemberAccount WITH (UPDLOCK,HOLDLOCK)
          WHERE TenantId=@tenant AND LegacyClientID=@clientId
        `);
      if(linked.recordset.length===0)autoClientId=maybeClientId;
    }
    const desired:VerifiedMemberIdentity['linkStatus']=autoClientId
      ? 'ACTIVE' : rows.length>0 ? 'REVIEW_REQUIRED' : 'UNLINKED';
    const write=(req:Request)=>req
      .input('tenant',sql.UniqueIdentifier,tenantId)
      .input('phone',sql.NVarChar(20),phone)
      .input('desired',sql.VarChar(24),desired)
      .input('clientId',sql.Int,autoClientId);
    const result=current
      ? await write(new sql.Request(tx)).query<{AccountID:string}>(`
          UPDATE dbo.CutClubMemberAccount
          SET LinkStatus=@desired,LegacyClientID=@clientId,
              LinkApprovedBy=NULL,
              LinkApprovedAtUtc=CASE WHEN @clientId IS NULL THEN NULL ELSE SYSUTCDATETIME() END,
              LinkProofType=CASE WHEN @clientId IS NULL THEN LinkProofType ELSE 'VERIFIED_PHONE_UNIQUE' END,
              UpdatedAtUtc=SYSUTCDATETIME()
          OUTPUT INSERTED.AccountID
          WHERE TenantId=@tenant AND PhoneNormalized=@phone
            AND LinkStatus IN ('UNLINKED','REVIEW_REQUIRED') AND AccessStatus='ENABLED'
        `)
      : await write(new sql.Request(tx)).query<{AccountID:string}>(`
          INSERT dbo.CutClubMemberAccount
            (TenantId,PhoneNormalized,LinkStatus,LegacyClientID,LinkApprovedAtUtc,LinkProofType)
          OUTPUT INSERTED.AccountID
          VALUES(@tenant,@phone,@desired,@clientId,
            CASE WHEN @clientId IS NULL THEN NULL ELSE SYSUTCDATETIME() END,
            CASE WHEN @clientId IS NULL THEN NULL ELSE 'VERIFIED_PHONE_UNIQUE' END)
        `);
    if(result.recordset.length!==1)throw new ClubAuthError('ACCOUNT_REVIEW_REQUIRED',409);
    await tx.commit();
    return {accountId:result.recordset[0].AccountID,tenantId,
      legacyClientId:autoClientId,linkStatus:desired};
  } catch (error) {
    await tx.rollback().catch(() => null);
    throw error;
  }
}

export async function verifyCutClubOtp(pendingToken: unknown, code: unknown) {
  const tenantId = cutClubTenant();
  if (!goodToken(pendingToken) || typeof code !== 'string' || !/^\d{6}$/.test(code))
    throw new ClubAuthError('INVALID_OTP',400);
  const db = await getPool();
  const digest = digestToken(pendingToken);
  const lease = randomUUID();
  // An atomic lease prevents parallel DRVO verifies for one pending cookie.
  const claimed = await db.request()
    .input('digest',sql.Char(64),digest).input('tenant',sql.UniqueIdentifier,tenantId)
    .input('lease',sql.UniqueIdentifier,lease)
    .query<{ PhoneNormalized:string; Purpose:CutClubOtpPurpose; ChallengeID:string }>(`
      UPDATE dbo.CutClubOtpPending
      SET Status='VERIFYING',VerifyLease=@lease
      OUTPUT INSERTED.PhoneNormalized,INSERTED.Purpose,INSERTED.ChallengeID
      WHERE TokenDigest=@digest AND TenantId=@tenant AND Status='READY'
        AND ExpiresAtUtc>SYSUTCDATETIME() AND ConsumedAtUtc IS NULL
    `);
  const pending=claimed.recordset[0];
  if (!pending) throw new ClubAuthError('OTP_EXPIRED_OR_USED',410);
  let verified;
  try {
    verified = await verifyDrvowaCutClubOtp({
      // mssql can return SQL Server UNIQUEIDENTIFIER values in uppercase.
      // DRVO HMACs the originally issued randomUUID() (lowercase): UUID text
      // case is not significant for SQL, but IS significant to that HMAC.
      challengeId:pending.ChallengeID.toLowerCase(),phone:pending.PhoneNormalized,
      purpose:pending.Purpose,code,
    });
  } catch (error) {
    await db.request().input('digest',sql.Char(64),digest)
      .input('lease',sql.UniqueIdentifier,lease).query(`
        UPDATE dbo.CutClubOtpPending SET Status='READY',VerifyLease=NULL
        WHERE TokenDigest=@digest AND VerifyLease=@lease AND Status='VERIFYING'
          AND ExpiresAtUtc>SYSUTCDATETIME()`);
    throw error;
  }
  if (verified?.verified !== true || verified.phoneNormalized !== pending.PhoneNormalized ||
      verified.purpose !== pending.Purpose) {
    throw new ClubAuthError('OTP_PROVIDER_INVALID_RESPONSE',503);
  }
  // DRVO OTP has already been consumed exactly once: local retry cannot reuse it.
  const consumed = await db.request().input('digest',sql.Char(64),digest)
    .input('lease',sql.UniqueIdentifier,lease).query(`
      UPDATE dbo.CutClubOtpPending
      SET Status='CONSUMED', ConsumedAtUtc=SYSUTCDATETIME(),VerifyLease=NULL
      WHERE TokenDigest=@digest AND VerifyLease=@lease AND Status='VERIFYING'
        AND ExpiresAtUtc>SYSUTCDATETIME()`);
  if (consumed.rowsAffected[0] !== 1) throw new ClubAuthError('OTP_EXPIRED_OR_USED',410);
  const identity=await bindVerifiedPhone(tenantId,pending.PhoneNormalized);
  const sessionToken=await createCutClubSession(tenantId,identity.accountId);
  return { sessionToken, status: identity.linkStatus, expiresInSec: CLUB_SESSION_SECONDS };
}

async function createCutClubSession(tenantId:string,accountId:string):Promise<string>{
  const sessionToken=newOpaque();
  await (await getPool()).request().input('digest',sql.Char(64),digestToken(sessionToken))
    .input('tenant',sql.UniqueIdentifier,tenantId)
    .input('account',sql.UniqueIdentifier,accountId)
    .input('seconds',sql.Int,CLUB_SESSION_SECONDS)
    .query(`INSERT dbo.CutClubCustomerSession(TokenDigest,TenantId,AccountID,ExpiresAtUtc)
      VALUES(@digest,@tenant,@account,DATEADD(SECOND,@seconds,SYSUTCDATETIME()))`);
  return sessionToken;
}

/** Message login is opt-in only and never grants the recent OTP required before spending. */
function messageConfirmationDestination():string{
  const phone=process.env.CUT_CLUB_MESSAGE_CONFIRMATION_DESTINATION_PHONE?.trim();
  if(process.env.CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED!=='true'||!phone||!/^[1-9]\d{7,14}$/.test(phone))
    throw new ClubAuthError('MESSAGE_CONFIRMATION_UNAVAILABLE',503);
  return phone;
}
export async function startCutClubMessageConfirmation(raw:unknown,purpose:unknown){
  const destination=messageConfirmationDestination();
  const tenantId=cutClubTenant(),phone=normalizeCutClubPhone(raw);
  if(!phone||!validPurpose(purpose))throw new ClubAuthError('INVALID_REQUEST',400);
  const db=await getPool();
  const ready=await db.request().input('tenant',sql.UniqueIdentifier,tenantId)
    .input('tenantCode',sql.NVarChar(64),process.env.CUT_CLUB_AUTH_TENANT_CODE).query<{Ready:number}>(`
    SELECT CASE WHEN OBJECT_ID(N'dbo.CutClubMessagePending',N'U') IS NOT NULL
      AND COL_LENGTH(N'dbo.CutClubCustomerSession',N'AuthMethod') IS NOT NULL
      AND OBJECT_ID(N'dbo.CutClubMemberAccount',N'U') IS NOT NULL
      AND COL_LENGTH(N'dbo.CutClubMemberAccount',N'AccessStatus') IS NOT NULL
      AND OBJECT_ID(N'dbo.CutClubMemberAccessAudit',N'U') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblClient',N'TenantId') IS NOT NULL
      AND EXISTS(SELECT 1 FROM dbo.Tenant WHERE TenantId=@tenant AND Code=@tenantCode AND Status=N'active')
      THEN 1 ELSE 0 END AS Ready`);
  if(ready.recordset[0]?.Ready!==1)throw new ClubAuthError('CUT_CLUB_SCHEMA_NOT_READY',503);
  const requestId=randomUUID();
  const started=await startDrvowaCutClubMessage({phone,purpose,requestId});
  const expiry=Date.parse(started?.expiresAtUtc??'');
  if(!started||!uuid.test(started.challengeId)||!Number.isFinite(expiry)||expiry<=Date.now()||expiry>Date.now()+120000||
     started.destinationPhone!==destination||typeof started.message!=='string'||
     !/^CUT CLUB: أؤكد تسجيل الدخول\. طلب: [A-Za-z0-9_-]{32}$/.test(started.message))
    throw new ClubAuthError('OTP_PROVIDER_INVALID_RESPONSE',503);
  const pendingToken=newOpaque();
  const inserted=await db.request().input('digest',sql.Char(64),digestToken(pendingToken))
    .input('tenant',sql.UniqueIdentifier,tenantId).input('phone',sql.NVarChar(20),phone)
    .input('purpose',sql.VarChar(24),purpose).input('requestId',sql.UniqueIdentifier,requestId)
    .input('challenge',sql.UniqueIdentifier,started.challengeId).input('expires',sql.DateTime2,new Date(expiry))
    .query(`INSERT dbo.CutClubMessagePending(TokenDigest,TenantId,PhoneNormalized,Purpose,RequestID,ChallengeID,Status,ExpiresAtUtc)
      VALUES(@digest,@tenant,@phone,@purpose,@requestId,@challenge,'READY',@expires)`);
  if(inserted.rowsAffected[0]!==1)throw new ClubAuthError('CUT_CLUB_UNAVAILABLE',503);
  return {pendingToken,expiresAtUtc:new Date(expiry).toISOString(),destinationPhone:destination,message:started.message};
}
export async function pollCutClubMessageConfirmation(pendingToken:unknown){
  messageConfirmationDestination();
  const tenantId=cutClubTenant();
  if(!goodToken(pendingToken))throw new ClubAuthError('MESSAGE_CONFIRMATION_EXPIRED_OR_USED',410);
  const db=await getPool(),digest=digestToken(pendingToken),lease=randomUUID();
  const claimed=await db.request().input('digest',sql.Char(64),digest).input('tenant',sql.UniqueIdentifier,tenantId)
    .input('lease',sql.UniqueIdentifier,lease).query<{PhoneNormalized:string;Purpose:CutClubOtpPurpose;ChallengeID:string}>(`
      UPDATE dbo.CutClubMessagePending
      SET Status='VERIFYING',VerifyLease=@lease
      OUTPUT INSERTED.PhoneNormalized,INSERTED.Purpose,INSERTED.ChallengeID
      WHERE TokenDigest=@digest AND TenantId=@tenant AND Status='READY' AND ExpiresAtUtc>SYSUTCDATETIME() AND ConsumedAtUtc IS NULL`);
  const pending=claimed.recordset[0];
  if(!pending)throw new ClubAuthError('MESSAGE_CONFIRMATION_EXPIRED_OR_USED',410);
  const release=()=>db.request().input('digest',sql.Char(64),digest).input('tenant',sql.UniqueIdentifier,tenantId)
    .input('lease',sql.UniqueIdentifier,lease).query(`UPDATE dbo.CutClubMessagePending SET Status='READY',VerifyLease=NULL
      WHERE TokenDigest=@digest AND TenantId=@tenant AND VerifyLease=@lease AND Status='VERIFYING' AND ExpiresAtUtc>SYSUTCDATETIME()`);
  let result;
  try{
    result=await consumeDrvowaCutClubMessage({challengeId:pending.ChallengeID.toLowerCase(),phone:pending.PhoneNormalized,purpose:pending.Purpose});
  }catch(error){await release();throw error;}
  if(result?.status==='PENDING'&&result.verified===false){await release();return {status:'PENDING' as const};}
  if(result?.status!=='VERIFIED'||result.verified!==true||result.phoneNormalized!==pending.PhoneNormalized||result.purpose!==pending.Purpose)
    throw new ClubAuthError('OTP_PROVIDER_INVALID_RESPONSE',503);
  const consumed=await db.request().input('digest',sql.Char(64),digest).input('tenant',sql.UniqueIdentifier,tenantId)
    .input('lease',sql.UniqueIdentifier,lease).query(`UPDATE dbo.CutClubMessagePending SET Status='CONSUMED',ConsumedAtUtc=SYSUTCDATETIME(),VerifyLease=NULL
      WHERE TokenDigest=@digest AND TenantId=@tenant AND VerifyLease=@lease AND Status='VERIFYING' AND ExpiresAtUtc>SYSUTCDATETIME()`);
  if(consumed.rowsAffected[0]!==1)throw new ClubAuthError('MESSAGE_CONFIRMATION_EXPIRED_OR_USED',410);
  const identity=await bindVerifiedPhone(tenantId,pending.PhoneNormalized),sessionToken=newOpaque();
  const issued=await db.request().input('digest',sql.Char(64),digestToken(sessionToken)).input('tenant',sql.UniqueIdentifier,tenantId)
    .input('account',sql.UniqueIdentifier,identity.accountId).input('seconds',sql.Int,CLUB_SESSION_SECONDS)
    .query(`INSERT dbo.CutClubCustomerSession(TokenDigest,TenantId,AccountID,ExpiresAtUtc,AuthMethod)
      VALUES(@digest,@tenant,@account,DATEADD(SECOND,@seconds,SYSUTCDATETIME()),'WHATSAPP_MESSAGE')`);
  if(issued.rowsAffected[0]!==1)throw new ClubAuthError('CUT_CLUB_UNAVAILABLE',503);
  return {status:identity.linkStatus,sessionToken,expiresInSec:CLUB_SESSION_SECONDS};
}

/** Invalidate this exact pending browser proof before switching methods or phones. */
export async function cancelCutClubMessageConfirmation(pendingToken:unknown){
  if(!goodToken(pendingToken))return;
  messageConfirmationDestination();
  const tenantId=cutClubTenant();
  const db=await getPool();
  await db.request().input('digest',sql.Char(64),digestToken(pendingToken)).input('tenant',sql.UniqueIdentifier,tenantId)
    .query(`UPDATE dbo.CutClubMessagePending SET Status='CANCELLED',VerifyLease=NULL
      WHERE TokenDigest=@digest AND TenantId=@tenant AND Status IN ('READY','VERIFYING') AND ConsumedAtUtc IS NULL`);
}

export async function getCutClubSession(token: unknown, transaction?:Transaction): Promise<VerifiedMemberIdentity | null> {
  if (!goodToken(token)) return null;
  const tenantId = cutClubTenant();
  const db=transaction ? null : await getPool();
  const result=await (transaction ? new sql.Request(transaction) : db!.request()).input('digest',sql.Char(64),digestToken(token))
    .input('tenant',sql.UniqueIdentifier,tenantId)
    .input('tenantCode',sql.NVarChar(64),process.env.CUT_CLUB_AUTH_TENANT_CODE)
    .query<{AccountID:string;TenantId:string;LegacyClientID:number|null;LinkStatus:VerifiedMemberIdentity['linkStatus'];AccessStatus:string;ClientPhoneMatches:number|null}>(`
      SELECT a.AccountID,a.TenantId,a.LegacyClientID,a.LinkStatus,a.AccessStatus,
        CASE WHEN a.LinkStatus<>'ACTIVE' THEN NULL
             WHEN linked.Phone=a.PhoneNormalized THEN 1 ELSE 0 END AS ClientPhoneMatches
      FROM dbo.CutClubCustomerSession s
      JOIN dbo.CutClubMemberAccount a ON a.AccountID=s.AccountID AND a.TenantId=s.TenantId
      JOIN dbo.Tenant t ON t.TenantId=a.TenantId
        AND t.Code=@tenantCode AND t.Status=N'active'
      OUTER APPLY (
        SELECT TOP (1) CASE
          WHEN LEN(cleaned.MobileClean)=11 AND cleaned.MobileClean LIKE '01[0125]%'
            THEN '2' + cleaned.MobileClean
          WHEN LEN(cleaned.MobileClean)=14 AND cleaned.MobileClean LIKE '00201[0125]%'
            THEN SUBSTRING(cleaned.MobileClean, 3, 12)
          ELSE cleaned.MobileClean END AS Phone
        FROM dbo.TblClient c
        CROSS APPLY (SELECT REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
          LTRIM(RTRIM(c.Mobile)), ' ', ''), '-', ''), '+', ''), '(', ''), ')', '')
          AS MobileClean) cleaned
        WHERE c.TenantId=a.TenantId AND c.ClientID=a.LegacyClientID
      ) linked
      WHERE s.TokenDigest=@digest AND s.TenantId=@tenant
        AND s.RevokedAtUtc IS NULL AND s.ExpiresAtUtc>SYSUTCDATETIME()
    `);
  const a=result.recordset[0];
  if(!a)return null;
  if(!transaction)await renewCutClubSession(token,tenantId);
  if(a.AccessStatus==='SUSPENDED')return {accountId:a.AccountID,tenantId:a.TenantId,legacyClientId:null,linkStatus:'SUSPENDED'};
  // Re-validated on EVERY request: if the linked Casher record was deleted or its
  // mobile changed after approval, an already-open session loses the wallet at
  // once (fail closed to review) instead of waiting for the next OTP login.
  if(a.LinkStatus==='ACTIVE'&&(a.ClientPhoneMatches!==1||!a.LegacyClientID))
    return {accountId:a.AccountID,tenantId:a.TenantId,legacyClientId:null,linkStatus:'REVIEW_REQUIRED'};
  // No review step (Tarek 2026-12-26): a member who signed up before the salon had a profile for their
  // number is linked as soon as that one profile exists (usually created at their first visit).
  if(!transaction&&db&&(a.LinkStatus==='UNLINKED'||a.LinkStatus==='REVIEW_REQUIRED')){
    try{
      const {linked}=await autoLinkWaitingMembers(db,a.TenantId,a.AccountID);
      const clientId=linked.get(String(a.AccountID).toLowerCase());
      if(clientId)return {accountId:a.AccountID,tenantId:a.TenantId,legacyClientId:clientId,linkStatus:'ACTIVE'};
    }catch{/* best effort: the account stays as it was */}
  }
  return {accountId:a.AccountID,tenantId:a.TenantId,legacyClientId:a.LinkStatus==='ACTIVE'?a.LegacyClientID:null,linkStatus:a.LinkStatus};
}
/** Slide a live session's end to 180 days from now; best effort, at most once a day. */
async function renewCutClubSession(token:string,tenantId:string):Promise<void>{
  try{
    await (await getPool()).request().input('digest',sql.Char(64),digestToken(token))
      .input('tenant',sql.UniqueIdentifier,tenantId)
      .input('seconds',sql.Int,CLUB_SESSION_SECONDS)
      .input('slack',sql.Int,CLUB_SESSION_SECONDS-CLUB_SESSION_RENEW_SLACK_SECONDS)
      .query(`UPDATE dbo.CutClubCustomerSession
        SET ExpiresAtUtc=DATEADD(SECOND,@seconds,SYSUTCDATETIME())
        WHERE TokenDigest=@digest AND TenantId=@tenant AND RevokedAtUtc IS NULL
          AND ExpiresAtUtc>SYSUTCDATETIME()
          AND ExpiresAtUtc<DATEADD(SECOND,@slack,SYSUTCDATETIME())`);
  }catch{/* renewal is a convenience; the session stays valid until its current end */}
}

/** The live session's account phone and when its WhatsApp code was entered. */
export async function readCutClubSessionDevice(token:unknown):Promise<{
  accountId:string;phoneNormalized:string;otpAgeSeconds:number;
}|null>{
  if(!goodToken(token))return null;
  const tenantId=cutClubTenant();
  const db=await getPool();
  // Older deployments have only OTP sessions. Once message schema is present,
  // never fall back to treating their creation timestamp as fresh OTP proof.
  const schema=await db.request().query<{HasMethod:number;HasMessagePending:number}>(`
    SELECT CASE WHEN COL_LENGTH(N'dbo.CutClubCustomerSession',N'AuthMethod') IS NOT NULL THEN 1 ELSE 0 END AS HasMethod,
    CASE WHEN OBJECT_ID(N'dbo.CutClubMessagePending',N'U') IS NOT NULL THEN 1 ELSE 0 END AS HasMessagePending`);
  const state=schema.recordset[0];
  if(!state||(!state.HasMethod&&(state.HasMessagePending||process.env.CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED==='true')))return null;
  const age=state.HasMethod
    ? "CASE WHEN s.AuthMethod='OTP' THEN DATEDIFF(SECOND,s.CreatedAtUtc,SYSUTCDATETIME()) ELSE 2147483647 END"
    : "DATEDIFF(SECOND,s.CreatedAtUtc,SYSUTCDATETIME())";
  const r=await db.request().input('digest',sql.Char(64),digestToken(token))
    .input('tenant',sql.UniqueIdentifier,tenantId)
    .query<{AccountID:string;PhoneNormalized:string;OtpAgeSeconds:number}>(`
      SELECT a.AccountID,a.PhoneNormalized,
        ${age} AS OtpAgeSeconds
      FROM dbo.CutClubCustomerSession s
      JOIN dbo.CutClubMemberAccount a ON a.AccountID=s.AccountID AND a.TenantId=s.TenantId
      WHERE s.TokenDigest=@digest AND s.TenantId=@tenant
        AND s.RevokedAtUtc IS NULL AND s.ExpiresAtUtc>SYSUTCDATETIME()
        AND a.AccessStatus<>'SUSPENDED'`);
  const row=r.recordset[0];
  return row?{accountId:row.AccountID,phoneNormalized:row.PhoneNormalized,otpAgeSeconds:Number(row.OtpAgeSeconds)}:null;
}

/** True when the session's WhatsApp code is recent enough to spend coins or gems. */
export async function cutClubSessionMaySpend(token:unknown):Promise<boolean>{
  const device=await readCutClubSessionDevice(token);
  return !!device&&(cutClubOtpDisabled()||device.otpAgeSeconds<=CLUB_SPEND_OTP_MAX_AGE_SECONDS);
}

/** Send a fresh WhatsApp code to the signed-in member's own phone (before a spend). */
export async function startCutClubReauth(token:unknown){
  const device=await readCutClubSessionDevice(token);
  if(!device)throw new ClubAuthError('SESSION_REQUIRED',401);
  // While the code is paused no fresh code is needed to spend, so none is sent.
  if(cutClubOtpDisabled())throw new ClubAuthError('WHATSAPP_NOT_READY',409);
  return startCutClubOtp('0'+device.phoneNormalized.slice(2),'LOGIN');
}

/** Revoke every live session of one member account (unlink, phone change, support). */
export async function revokeCutClubAccountSessions(tx: unknown, tenantId: string, accountId: string): Promise<number> {
  const r = await request(tx).input('tenant',sql.UniqueIdentifier,tenantId)
    .input('accountId',sql.UniqueIdentifier,accountId).query(`
      UPDATE dbo.CutClubCustomerSession SET RevokedAtUtc=SYSUTCDATETIME()
      WHERE TenantId=@tenant AND AccountID=@accountId AND RevokedAtUtc IS NULL
    `);
  return r.rowsAffected?.[0] ?? 0;
}
export async function logoutCutClubSession(token: unknown): Promise<void> {
  if(!goodToken(token))return;
  const tenantId=cutClubTenant();
  await (await getPool()).request().input('digest',sql.Char(64),digestToken(token))
    .input('tenant',sql.UniqueIdentifier,tenantId).query(`
      UPDATE dbo.CutClubCustomerSession SET RevokedAtUtc=SYSUTCDATETIME()
      WHERE TokenDigest=@digest AND TenantId=@tenant AND RevokedAtUtc IS NULL
    `);
}
