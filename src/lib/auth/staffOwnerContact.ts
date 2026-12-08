/**
 * Internal enrollment storage primitive for isolated QA only.
 * There is deliberately no HTTP route, password reauthentication issuer,
 * or OTP provider adapter in this slice. Never treat browser fields as proof.
 * Caller must supply fresh server-verified password proof and a trusted,
 * independently authenticated provider response. No signup proof reuse.
 */
import type { Transaction } from 'mssql';
import type { OwnerIdentity } from './staffOwnerIdentity';
import { assertStaffEpochStagingDatabase } from './staffEpochStaging';
import { MAX_STAFF_EPOCH } from './staffSessionEpoch';

export const OWNER_CONTACT_PURPOSE = 'OWNER_CONTACT_ENROLLMENT' as const;
const MAX_AGE_MS = 300_000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type ReauthenticatedOwner = OwnerIdentity & { epoch:number; reauthenticatedAtMs:number };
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
  return !!p && uuid.test(p.tenantId) && uuid.test(p.membershipId) &&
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
    .input('userId',p.userId).input('epoch',p.epoch).input('reauthAt',new Date(p.reauthenticatedAtMs))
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
export async function recordOwnerContactChallenge(tx:Transaction,proof:ReauthenticatedOwner,phone:string,ack:TrustedSent):Promise<ContactResult> {
  if(!validOwnerProof(proof,Date.now())||!validateOwnerContactSend(phone,ack))return {kind:'denied'};
  await assertStaffEpochStagingDatabase(tx);
  const result=await request(tx,proof,phone,ack.challengeId).input('expiresAt',new Date(ack.expiresAtMs)).query(OWNER_LOCK+`
    IF @expiresAt<=SYSUTCDATETIME() OR @expiresAt>DATEADD(MINUTE,5,SYSUTCDATETIME())
      BEGIN SELECT N'denied' AS kind; RETURN; END;
    IF EXISTS(SELECT 1 FROM dbo.OwnerRecoveryContact WITH (UPDLOCK,HOLDLOCK) WHERE TenantId=@tenantId)
    BEGIN
      UPDATE dbo.OwnerRecoveryContact SET PhoneNormalized=@phone,ChallengeId=@challengeId,
        CredentialEpoch=@epoch,ExpiresAtUtc=@expiresAt,CreatedAtUtc=SYSUTCDATETIME()
      WHERE TenantId=@tenantId AND VerifiedAtUtc IS NULL AND ExpiresAtUtc<=SYSUTCDATETIME()
        AND ChallengeId<>@challengeId;
      IF @@ROWCOUNT<>1 BEGIN SELECT N'denied' AS kind; RETURN; END;
    END
    ELSE INSERT dbo.OwnerRecoveryContact(TenantId,PhoneNormalized,ChallengeId,CredentialEpoch,ExpiresAtUtc)
      VALUES(@tenantId,@phone,@challengeId,@epoch,@expiresAt);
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
  await assertStaffEpochStagingDatabase(tx);
  const result=await request(tx,proof,phone,challengeId).query(OWNER_LOCK+`
    IF EXISTS(SELECT 1 FROM dbo.OwnerRecoveryContact WITH (UPDLOCK,HOLDLOCK)
      WHERE PhoneNormalized=@phone AND TenantId<>@tenantId AND VerifiedAtUtc IS NOT NULL)
      BEGIN SELECT N'denied' AS kind; RETURN; END;
    UPDATE dbo.OwnerRecoveryContact SET VerifiedAtUtc=SYSUTCDATETIME()
    WHERE TenantId=@tenantId AND PhoneNormalized=@phone AND ChallengeId=@challengeId
      AND CredentialEpoch=@epoch AND VerifiedAtUtc IS NULL AND ExpiresAtUtc>SYSUTCDATETIME();
    IF @@ROWCOUNT<>1 BEGIN SELECT N'denied' AS kind; RETURN; END;
    SELECT N'verified' AS kind;
  `);
  return parseResult(result.recordset,'verified');
}
