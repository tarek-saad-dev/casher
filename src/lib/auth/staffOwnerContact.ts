/**
 * Internal enrollment storage primitive for isolated QA only.
 * Internal primitives shared by the disposable authenticated API and SQL QA.
 * Proof must be issued by the internal password reauthentication service.
 * Caller must supply fresh server-verified password proof and a trusted,
 * independently authenticated provider response. No signup proof reuse.
 */
import sql, { type Transaction, type ConnectionPool } from 'mssql';
import type { SessionPayload } from '../session-types';
import { isIssuedOwnerProof, type ReauthenticatedOwner } from './staffOwnerReauthentication';
import { assertStaffEpochStagingDatabase } from './staffEpochStaging';
import { MAX_STAFF_EPOCH } from './staffSessionEpoch';

export const OWNER_CONTACT_PURPOSE = 'OWNER_CONTACT_ENROLLMENT' as const;
const MAX_AGE_MS = 300_000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type TrustedSent = {purpose:string; status:string; phoneNormalized:string; challengeId:string; expiresAtMs:number};
type TrustedVerified = {purpose:string; verified:boolean; phoneNormalized:string; challengeId:string};
type ContactResult = {kind:'recorded'|'verified'|'denied'};

export function normalizeOwnerRecoveryPhone(value:unknown):string {
  if(typeof value!=='string' || value.length>32 || !/^[+\d\s().-]+$/.test(value))throw new Error('OWNER_CONTACT_INVALID');
  const digits=value.replace(/\D/g,'');
  const normalized=/^01[0125]\d{8}$/.test(digits)?'2'+digits:digits.startsWith('0020')?digits.slice(2):digits;
  if(!/^201[0125]\d{8}$/.test(normalized))throw new Error('OWNER_CONTACT_INVALID');
  return normalized;
}
function validOwnerProof(p:ReauthenticatedOwner,now:number) {
  return isIssuedOwnerProof(p) && uuid.test(p.tenantId) && uuid.test(p.membershipId) &&
    Number.isSafeInteger(p.userId) && p.userId>0 && p.userId<=MAX_STAFF_EPOCH &&
    Number.isSafeInteger(p.epoch) && p.epoch>=0 && p.epoch<=MAX_STAFF_EPOCH &&
    Number.isSafeInteger(p.reauthenticatedAtMs) && p.reauthenticatedAtMs<=now &&
    p.reauthenticatedAtMs>=now-MAX_AGE_MS;
}
export function validateOwnerContactSend(phone:string,ack:TrustedSent,now=Date.now()):boolean {
  return !!ack && ack.purpose===OWNER_CONTACT_PURPOSE && ack.status==='SENT' &&
    ack.phoneNormalized===phone && /^201[0125]\d{8}$/.test(phone) &&
    typeof ack.challengeId==='string' && uuid.test(ack.challengeId) &&
    Number.isSafeInteger(ack.expiresAtMs) && ack.expiresAtMs>now && ack.expiresAtMs<=now+MAX_AGE_MS;
}
export function validateOwnerContactVerification(phone:string,challengeId:string,ack:TrustedVerified):boolean {
  return !!ack && ack.purpose===OWNER_CONTACT_PURPOSE && ack.verified===true &&
    /^201[0125]\d{8}$/.test(phone) && uuid.test(challengeId) &&
    ack.phoneNormalized===phone && typeof ack.challengeId==='string' &&
    uuid.test(ack.challengeId) && ack.challengeId.toLowerCase()===challengeId.toLowerCase();
}

// Existing account-first lock ordering. Hold owner/membership/tenant and epoch
// state until caller commits. A disabled or ambiguous owner cannot enroll.
const OWNER_LOCK = `
  SET NOCOUNT ON;
  IF @@TRANCOUNT <> 1 OR XACT_STATE() <> 1
    THROW 51062,'OWNER_CONTACT_TRANSACTION_REQUIRED',1;
  DECLARE @active int=NULL;
  SELECT @active=UserID FROM dbo.TblUser WITH (UPDLOCK,HOLDLOCK)
  WHERE UserID=@userId AND ISNULL(isDeleted,0)=0;
  IF @active IS NULL OR NOT EXISTS (
    SELECT 1 FROM dbo.TenantRecoveryOwner o WITH (UPDLOCK,HOLDLOCK)
    INNER JOIN dbo.TenantMembership m WITH (UPDLOCK,HOLDLOCK)
      ON m.MembershipId=o.MembershipId AND m.TenantId=o.TenantId AND m.LegacyUserId=o.LegacyUserId
    INNER JOIN dbo.Tenant t WITH (HOLDLOCK) ON t.TenantId=o.TenantId AND t.Status=N'active'
    WHERE o.TenantId=@tenantId AND o.MembershipId=@membershipId AND o.LegacyUserId=@userId
      AND NOT EXISTS(SELECT 1 FROM dbo.TenantMembership other WITH (HOLDLOCK)
        WHERE other.LegacyUserId=@userId AND other.MembershipId<>@membershipId)
  ) BEGIN SELECT N'denied' AS kind; RETURN; END;
  DECLARE @current int=NULL;
  SELECT @current=CredentialEpoch FROM dbo.StaffCredentialEpoch WITH (UPDLOCK,HOLDLOCK) WHERE UserID=@userId;
  IF COALESCE(@current,0)<>@epoch OR @reauthAt>SYSUTCDATETIME() OR
     @reauthAt<DATEADD(MINUTE,-5,SYSUTCDATETIME())
    BEGIN SELECT N'denied' AS kind; RETURN; END;
`;
function request(tx:Transaction,p:ReauthenticatedOwner,phone:string,challengeId:string) {
  return tx.request().input('tenantId',p.tenantId).input('membershipId',p.membershipId)
    .input('userId',p.userId).input('epoch',p.epoch).input('reauthAt',sql.DateTime2,new Date(p.reauthenticatedAtMs))
    .input('phone',phone).input('challengeId',challengeId);
}
function parseResult(rows:unknown,success:'recorded'|'verified'):ContactResult {
  if(!Array.isArray(rows)||rows.length!==1||![success,'denied'].includes(rows[0]?.kind))
    throw new Error('OWNER_CONTACT_INVALID_RESULT');
  return {kind:rows[0].kind};
}

/** Called only after a dedicated provider reports SENT. One pending row per
 * tenant; retry only after expiry. Provider must separately enforce durable send
 * and verification rate limits before any routes are exposed. */
export async function recordOwnerContactChallenge(tx:Transaction,proof:ReauthenticatedOwner,phone:string,ack:TrustedSent,sessionBinding:string|null=null):Promise<ContactResult> {
  if(!validOwnerProof(proof,Date.now())||!validateOwnerContactSend(phone,ack)||(sessionBinding!==null&&!/^[a-f0-9]{64}$/.test(sessionBinding)))return {kind:'denied'};
  await assertStaffEpochStagingDatabase(tx);
  const expiry=sessionBinding===null?ack.expiresAtMs:Math.min(ack.expiresAtMs,proof.reauthenticatedAtMs+MAX_AGE_MS);
  const result=await request(tx,proof,phone,ack.challengeId).input('binding',sql.Char(64),sessionBinding).input('expiresAt',sql.DateTime2,new Date(expiry)).query(OWNER_LOCK+`
    IF @expiresAt<=SYSUTCDATETIME() OR @expiresAt>DATEADD(MINUTE,5,SYSUTCDATETIME())
      BEGIN SELECT N'denied' AS kind; RETURN; END;
    IF EXISTS(SELECT 1 FROM dbo.OwnerRecoveryContact WITH (UPDLOCK,HOLDLOCK) WHERE TenantId=@tenantId)
    BEGIN
      UPDATE dbo.OwnerRecoveryContact SET PhoneNormalized=@phone,ChallengeId=@challengeId,
        CredentialEpoch=@epoch,ExpiresAtUtc=@expiresAt,ReauthenticatedAtUtc=@reauthAt,SessionBinding=@binding,CreatedAtUtc=SYSUTCDATETIME()
      WHERE TenantId=@tenantId AND VerifiedAtUtc IS NULL AND ExpiresAtUtc<=SYSUTCDATETIME()
        AND ChallengeId<>@challengeId;
      IF @@ROWCOUNT<>1 BEGIN SELECT N'denied' AS kind; RETURN; END;
    END
    ELSE INSERT dbo.OwnerRecoveryContact(TenantId,PhoneNormalized,ChallengeId,CredentialEpoch,ExpiresAtUtc,ReauthenticatedAtUtc,SessionBinding)
      VALUES(@tenantId,@phone,@challengeId,@epoch,@expiresAt,@reauthAt,@binding);
    SELECT N'recorded' AS kind;
  `);
  return parseResult(result.recordset,'recorded');
}

/** Exact outstanding challenge + fresh owner password proof + current epoch.
 * Only a trusted provider response may be passed; the provider must consume
 * its challenge once. SQL consumes the local pending state atomically.
 * Verified contacts cannot be replaced through this primitive. */
export async function confirmOwnerContactChallenge(tx:Transaction,proof:ReauthenticatedOwner,phone:string,challengeId:string,ack:TrustedVerified):Promise<ContactResult> {
  if(!validOwnerProof(proof,Date.now())||!validateOwnerContactVerification(phone,challengeId,ack))return {kind:'denied'};
  return finishContact(tx,proof,phone,challengeId,ack,null);
}

async function finishContact(tx:Transaction,proof:ReauthenticatedOwner,phone:string,challengeId:string,ack:TrustedVerified,binding:string|null):Promise<ContactResult> {
  if(!validateOwnerContactVerification(phone,challengeId,ack))return {kind:'denied'};
  await assertStaffEpochStagingDatabase(tx);
  const result=await request(tx,proof,phone,challengeId).input('binding',sql.Char(64),binding).query(OWNER_LOCK+`
    IF EXISTS(SELECT 1 FROM dbo.OwnerRecoveryContact WITH (UPDLOCK,HOLDLOCK)
      WHERE PhoneNormalized=@phone AND TenantId<>@tenantId AND VerifiedAtUtc IS NOT NULL)
      BEGIN SELECT N'denied' AS kind; RETURN; END;
    UPDATE dbo.OwnerRecoveryContact SET VerifiedAtUtc=SYSUTCDATETIME(),SessionBinding=NULL
    WHERE TenantId=@tenantId AND PhoneNormalized=@phone AND ChallengeId=@challengeId
      AND CredentialEpoch=@epoch AND VerifiedAtUtc IS NULL AND ExpiresAtUtc>SYSUTCDATETIME()
      AND ((@binding IS NULL AND SessionBinding IS NULL) OR SessionBinding=@binding)
      AND ReauthenticatedAtUtc>=DATEADD(MINUTE,-5,SYSUTCDATETIME());
    IF @@ROWCOUNT<>1 BEGIN SELECT N'denied' AS kind; RETURN; END;
    SELECT N'verified' AS kind;
  `);
  return parseResult(result.recordset,'verified');
}


type EnrollmentDb=Pick<ConnectionPool,'request'>|Pick<Transaction,'request'>;
type EnrollmentSession=SessionPayload & {TenantId:string;MembershipId:string;CredentialEpoch:number};
export type PendingEnrollment={phone:string;challengeId:string;expiresAtMs:number;reauthenticatedAtMs:number};

/** Only called with claims from the shared signed-session verifier. No contact
 * information is returned for another session or non-current owner. */
export async function readOwnerEnrollmentState(db:EnrollmentDb,session:EnrollmentSession,binding:string):Promise<
  {kind:'available'|'blocked'|'denied'}|{kind:'pending';pending:PendingEnrollment}
> {
  if(!/^[a-f0-9]{64}$/.test(binding))return {kind:'denied'};
  await assertStaffEpochStagingDatabase(db);
  const rows=(await db.request().input('tenantId',session.TenantId).input('membershipId',session.MembershipId)
    .input('userId',session.UserID).input('epoch',session.CredentialEpoch).input('binding',sql.Char(64),binding).query(`
    SELECT c.PhoneNormalized AS phone,c.ChallengeId AS challengeId,c.ExpiresAtUtc AS expires,
      c.ReauthenticatedAtUtc AS reauth,
      CASE WHEN c.VerifiedAtUtc IS NOT NULL THEN N'blocked'
        WHEN c.TenantId IS NULL OR c.ExpiresAtUtc<=SYSUTCDATETIME() THEN N'available'
        WHEN c.SessionBinding=@binding AND c.CredentialEpoch=@epoch
         AND c.ReauthenticatedAtUtc>=DATEADD(MINUTE,-5,SYSUTCDATETIME())
         AND c.ReauthenticatedAtUtc<=SYSUTCDATETIME() THEN N'pending'
        ELSE N'blocked' END AS kind
    FROM dbo.TenantRecoveryOwner o
    JOIN dbo.TenantMembership m ON m.MembershipId=o.MembershipId AND m.TenantId=o.TenantId AND m.LegacyUserId=o.LegacyUserId
    JOIN dbo.Tenant t ON t.TenantId=o.TenantId AND t.Status=N'active'
    JOIN dbo.TblUser u ON u.UserID=o.LegacyUserId AND ISNULL(u.isDeleted,0)=0
    LEFT JOIN dbo.StaffCredentialEpoch e ON e.UserID=u.UserID
    LEFT JOIN dbo.OwnerRecoveryContact c ON c.TenantId=o.TenantId
    WHERE o.TenantId=@tenantId AND o.MembershipId=@membershipId AND o.LegacyUserId=@userId
      AND COALESCE(e.CredentialEpoch,0)=@epoch
      AND NOT EXISTS(SELECT 1 FROM dbo.TenantMembership x WHERE x.LegacyUserId=@userId AND x.MembershipId<>@membershipId);
  `)).recordset;
  if(!Array.isArray(rows)||rows.length>1)throw new Error('OWNER_ENROLLMENT_INVALID_STATE');
  const row=rows[0];if(!row)return {kind:'denied'};
  if(row.kind==='available'||row.kind==='blocked')return {kind:row.kind};
  if(row.kind!=='pending'||typeof row.phone!=='string'||!/^201[0125]\d{8}$/.test(row.phone)||
    typeof row.challengeId!=='string'||!uuid.test(row.challengeId)||!(row.expires instanceof Date)||!(row.reauth instanceof Date))
    throw new Error('OWNER_ENROLLMENT_INVALID_STATE');
  return {kind:'pending',pending:{phone:row.phone,challengeId:row.challengeId.toLowerCase(),expiresAtMs:row.expires.getTime(),reauthenticatedAtMs:row.reauth.getTime()}};
}

/** Recheck persisted same-session continuation and all owner/epoch locks before
 * committing. Browser supplies only code, never a proof or provider assertion. */
export async function confirmOwnerEnrollmentInTransaction(tx:Transaction,session:EnrollmentSession,binding:string,expectedChallenge:string,ack:TrustedVerified):Promise<ContactResult> {
  const state=await readOwnerEnrollmentState(tx,session,binding);
  if(state.kind!=='pending'||state.pending.challengeId!==expectedChallenge.toLowerCase())return {kind:'denied'};
  const p=state.pending;
  return finishContact(tx,{tenantId:session.TenantId,membershipId:session.MembershipId,userId:session.UserID,
    epoch:session.CredentialEpoch,reauthenticatedAtMs:p.reauthenticatedAtMs},p.phone,p.challengeId,ack,binding);
}
