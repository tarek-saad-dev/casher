/**
 * Internal reset transaction foundation; no public API, no provider implementation.
 * Hosted disposable QA ONLY. A caller must obtain acknowledgements from a
 * dedicated authenticated recovery provider; never trust browser-supplied proof.
 */
import sql,{type ConnectionPool,type Transaction} from 'mssql';
import {randomUUID} from 'node:crypto';
import {assertStaffEpochStagingDatabase} from './staffEpochStaging';
import {advanceStaffEpochInTransaction} from './staffEpochRepository';
import {hashPassword,isPasswordHash} from './passwordHash';
import {MAX_STAFF_EPOCH} from './staffSessionEpoch';

export const OWNER_RESET_PURPOSE='OWNER_PASSWORD_RECOVERY' as const;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const phonePattern=/^201[0125]\d{8}$/;
type Owner={tenantId:string;membershipId:string;userId:number;phone:string;epoch:number;verifiedAt:Date};
type Sent={purpose:string;status:string;phoneNormalized:string;challengeId:string;expiresAtMs:number};
type Verified={purpose:string;verified:boolean;phoneNormalized:string;challengeId:string};
type ResetResult={kind:'reset';epoch:number}|{kind:'denied'};
type ReadDb=Pick<ConnectionPool,'request'>;
export function ownerResetQaEnabled(env:NodeJS.ProcessEnv=process.env){
  return env.NODE_ENV==='test'&&env.GITHUB_ACTIONS==='true'&&env.CI==='true'&&env.STAFF_EPOCH_DISPOSABLE_SQL==='1'&&env.STAFF_EPOCH_STAGING_ONLY==='1'&&env.OWNER_PASSWORD_RESET_QA==='1';
}
function guard(){if(!ownerResetQaEnabled())throw new Error('OWNER_RESET_QA_DISABLED');}
function validOwner(o:Owner){
  return !!o&&uuid.test(o.tenantId)&&uuid.test(o.membershipId)&&Number.isSafeInteger(o.userId)&&o.userId>0&&o.userId<=MAX_STAFF_EPOCH&&
    phonePattern.test(o.phone)&&Number.isSafeInteger(o.epoch)&&o.epoch>=0&&o.epoch<MAX_STAFF_EPOCH&&o.verifiedAt instanceof Date&&Number.isFinite(o.verifiedAt.getTime());
}
export function validResetSend(phone:string,ack:Sent,now=Date.now()){
  return !!ack&&ack.purpose===OWNER_RESET_PURPOSE&&ack.status==='SENT'&&ack.phoneNormalized===phone&&phonePattern.test(phone)&&
    typeof ack.challengeId==='string'&&uuid.test(ack.challengeId)&&Number.isSafeInteger(ack.expiresAtMs)&&ack.expiresAtMs>now&&ack.expiresAtMs<=now+300000;
}
export function validResetVerification(phone:string,challengeId:string,ack:Verified){
  return !!ack&&ack.purpose===OWNER_RESET_PURPOSE&&ack.verified===true&&ack.phoneNormalized===phone&&phonePattern.test(phone)&&
    typeof ack.challengeId==='string'&&uuid.test(ack.challengeId)&&uuid.test(challengeId)&&ack.challengeId.toLowerCase()===challengeId.toLowerCase();
}
export function validNewOwnerPassword(password:unknown):password is string {
  // Match existing login trim semantics; don't silently trim a reset password.
  return typeof password==='string'&&password===password.trim()&&password.length>=12&&password.length<=128&&Buffer.byteLength(password,'utf8')<=512;
}
const OWNER_JOIN=`
 FROM dbo.TenantRecoveryOwner o
 JOIN dbo.TenantMembership m ON m.MembershipId=o.MembershipId AND m.TenantId=o.TenantId AND m.LegacyUserId=o.LegacyUserId
 JOIN dbo.Tenant t ON t.TenantId=o.TenantId AND t.Status=N'active'
 JOIN dbo.TblUser u ON u.UserID=o.LegacyUserId AND ISNULL(u.isDeleted,0)=0
 JOIN dbo.OwnerRecoveryContact c ON c.TenantId=o.TenantId AND c.VerifiedAtUtc IS NOT NULL
 LEFT JOIN dbo.StaffCredentialEpoch e ON e.UserID=u.UserID
`;
/** Private lookup only; result must never be reflected in a public start response.
 * No historical signup fields, administrator-role inference or unverified contact. */
export async function lookupResetOwner(db:ReadDb,login:unknown,phone:unknown):Promise<Owner|null>{
  guard();
  if(typeof login!=='string'||!login.trim()||login.length>128||typeof phone!=='string'||!phonePattern.test(phone))return null;
  await assertStaffEpochStagingDatabase(db);
  const rows=(await db.request().input('login',login.trim()).input('phone',sql.VarChar(12),phone).query(`
    SELECT o.TenantId AS tenantId,o.MembershipId AS membershipId,u.UserID AS userId,
      c.PhoneNormalized AS phone,COALESCE(e.CredentialEpoch,0) AS epoch,c.VerifiedAtUtc AS verifiedAt,u.Password AS stored
    ${OWNER_JOIN}
    WHERE u.loginName=@login AND c.PhoneNormalized=@phone
      AND NOT EXISTS(SELECT 1 FROM dbo.TenantMembership x WHERE x.LegacyUserId=u.UserID AND x.MembershipId<>m.MembershipId);
  `)).recordset;
  if(!Array.isArray(rows)||rows.length>1)throw new Error('OWNER_RESET_LOOKUP_INVALID');
  if(!rows.length)return null;
  const {stored,...owner}=rows[0];
  if(!isPasswordHash(stored)||!validOwner(owner)||owner.phone!==phone)return null;
  return owner;
}
/** Private continuation lookup: only current, active, exact verified contact
 * and unconsumed challenge. Never return these details to the browser. */
export async function readPendingOwnerReset(db:ReadDb,resetId:string):Promise<{owner:Owner;providerId:string}|null>{
  guard();if(typeof resetId!=='string'||!uuid.test(resetId))return null;
  await assertStaffEpochStagingDatabase(db);
  const rows=(await db.request().input('resetId',sql.UniqueIdentifier,resetId).query(`
    SELECT o.TenantId AS tenantId,o.MembershipId AS membershipId,u.UserID AS userId,c.PhoneNormalized AS phone,
      COALESCE(e.CredentialEpoch,0) AS epoch,c.VerifiedAtUtc AS verifiedAt,r.ProviderChallengeId AS providerId,u.Password AS stored
    ${OWNER_JOIN}
    JOIN dbo.OwnerPasswordReset r ON r.TenantId=o.TenantId AND r.MembershipId=o.MembershipId AND r.LegacyUserId=u.UserID
      AND r.PhoneNormalized=c.PhoneNormalized AND r.ContactVerifiedAtUtc=c.VerifiedAtUtc
      AND r.CredentialEpoch=COALESCE(e.CredentialEpoch,0)
    WHERE r.ResetId=@resetId AND r.ConsumedAtUtc IS NULL AND r.ExpiresAtUtc>SYSUTCDATETIME()
      AND NOT EXISTS(SELECT 1 FROM dbo.TenantMembership x WHERE x.LegacyUserId=u.UserID AND x.MembershipId<>m.MembershipId);
  `)).recordset;
  if(!Array.isArray(rows)||rows.length>1)throw new Error('OWNER_RESET_PENDING_INVALID');
  if(!rows.length)return null;
  const {stored,providerId,...owner}=rows[0];
  return isPasswordHash(stored)&&validOwner(owner)&&typeof providerId==='string'&&uuid.test(providerId)?{owner,providerId:providerId.toLowerCase()}:null;
}
export async function ownerResetAlreadyPending(db:ReadDb,owner:Owner):Promise<boolean>{
  guard();await assertStaffEpochStagingDatabase(db);
  const rows=(await db.request().input('tenantId',sql.UniqueIdentifier,owner.tenantId).query(`
    SELECT 1 AS pending FROM dbo.OwnerPasswordReset WHERE TenantId=@tenantId AND ConsumedAtUtc IS NULL AND ExpiresAtUtc>SYSUTCDATETIME();
  `)).recordset;
  if(!Array.isArray(rows)||rows.length>1)throw new Error('OWNER_RESET_PENDING_INVALID');
  return rows.length===1;
}
// Account-first lock order, then epoch, membership, contact and reset row.
// Caller-owned transaction must roll back if any later statement throws.
const LOCK_OWNER=`
 SET NOCOUNT ON;
 IF @@TRANCOUNT<>1 OR XACT_STATE()<>1 THROW 51063,'OWNER_RESET_TRANSACTION_REQUIRED',1;
 DECLARE @active int=NULL,@current int=NULL;
 SELECT @active=UserID FROM dbo.TblUser WITH (UPDLOCK,HOLDLOCK)
   WHERE UserID=@userId AND ISNULL(isDeleted,0)=0;
 SELECT @current=CredentialEpoch FROM dbo.StaffCredentialEpoch WITH (UPDLOCK,HOLDLOCK) WHERE UserID=@userId;
 IF @active IS NULL OR COALESCE(@current,0)<>@epoch OR @epoch>=2147483647
   BEGIN SELECT N'denied' AS kind; RETURN; END;
 IF NOT EXISTS(
   SELECT 1 FROM dbo.TenantRecoveryOwner o WITH (UPDLOCK,HOLDLOCK)
   JOIN dbo.TenantMembership m WITH (UPDLOCK,HOLDLOCK) ON m.MembershipId=o.MembershipId AND m.TenantId=o.TenantId AND m.LegacyUserId=o.LegacyUserId
   JOIN dbo.Tenant t WITH (HOLDLOCK) ON t.TenantId=o.TenantId AND t.Status=N'active'
   JOIN dbo.OwnerRecoveryContact c WITH (UPDLOCK,HOLDLOCK) ON c.TenantId=o.TenantId AND c.VerifiedAtUtc=@verifiedAt AND c.PhoneNormalized=@phone
   WHERE o.TenantId=@tenantId AND o.MembershipId=@membershipId AND o.LegacyUserId=@userId
   AND c.ChallengeId<>@providerId
   AND NOT EXISTS(SELECT 1 FROM dbo.TenantMembership x WITH (HOLDLOCK) WHERE x.LegacyUserId=@userId AND x.MembershipId<>@membershipId)
 ) BEGIN SELECT N'denied' AS kind; RETURN; END;
`;
function request(tx:Transaction,o:Owner,resetId:string,providerId:string){
  return tx.request().input('tenantId',sql.UniqueIdentifier,o.tenantId).input('membershipId',sql.UniqueIdentifier,o.membershipId)
    .input('userId',sql.Int,o.userId).input('epoch',sql.Int,o.epoch).input('phone',sql.VarChar(12),o.phone)
    .input('verifiedAt',sql.DateTime2(3),o.verifiedAt).input('resetId',sql.UniqueIdentifier,resetId).input('providerId',sql.UniqueIdentifier,providerId);
}
async function transact<T>(pool:ConnectionPool,work:(tx:Transaction)=>Promise<T>):Promise<T>{
  const tx=new sql.Transaction(pool);await tx.begin();let committed=false;
  try{const value=await work(tx);await tx.commit();committed=true;return value;}
  finally{if(!committed)await tx.rollback().catch(()=>{});}
}
function readKind(rows:unknown,expected:string){
  if(!Array.isArray(rows)||rows.length!==1||![expected,'denied'].includes(rows[0]?.kind))throw new Error('OWNER_RESET_INVALID_RESULT');
  return rows[0].kind===expected;
}
/** Record only a definite SENT acknowledgement from the dedicated provider.
 * A second live challenge cannot replace the first. No outbound call here. */
export async function recordOwnerResetChallenge(pool:ConnectionPool,owner:Owner,ack:Sent,resetId:string=randomUUID()):Promise<{resetId:string}|null>{
  guard();if(!validOwner(owner)||!validResetSend(owner.phone,ack)||!uuid.test(resetId))return null;
  await assertStaffEpochStagingDatabase(pool);
  return transact(pool,async tx=>{
    await assertStaffEpochStagingDatabase(tx);
    const rows=(await request(tx,owner,resetId,ack.challengeId).input('expires',sql.DateTime2(3),new Date(ack.expiresAtMs)).query(LOCK_OWNER+`
      IF @expires<=SYSUTCDATETIME() OR @expires>DATEADD(MINUTE,5,SYSUTCDATETIME())
        BEGIN SELECT N'denied' AS kind; RETURN; END;
      IF EXISTS(SELECT 1 FROM dbo.OwnerPasswordReset WITH (UPDLOCK,HOLDLOCK) WHERE TenantId=@tenantId)
      BEGIN
        UPDATE dbo.OwnerPasswordReset SET ResetId=@resetId,ProviderChallengeId=@providerId,MembershipId=@membershipId,
          LegacyUserId=@userId,PhoneNormalized=@phone,CredentialEpoch=@epoch,ContactVerifiedAtUtc=@verifiedAt,
          ExpiresAtUtc=@expires,CreatedAtUtc=SYSUTCDATETIME(),ConsumedAtUtc=NULL
        WHERE TenantId=@tenantId AND (ConsumedAtUtc IS NOT NULL OR ExpiresAtUtc<=SYSUTCDATETIME()) AND ProviderChallengeId<>@providerId;
        IF @@ROWCOUNT<>1 BEGIN SELECT N'denied' AS kind; RETURN; END;
      END
      ELSE INSERT dbo.OwnerPasswordReset(TenantId,ResetId,ProviderChallengeId,MembershipId,LegacyUserId,PhoneNormalized,CredentialEpoch,ContactVerifiedAtUtc,ExpiresAtUtc)
        VALUES(@tenantId,@resetId,@providerId,@membershipId,@userId,@phone,@epoch,@verifiedAt,@expires);
      SELECT N'recorded' AS kind;
    `)).recordset;
    return readKind(rows,'recorded')?{resetId}:null;
  });
}
/** Private trusted-provider completion. All three changes share one transaction:
 * challenge consumption, account epoch increment and existing password hash write.
 * The provider acknowledgement is a server trust boundary, not a user argument. */
export async function completeOwnerPasswordReset(pool:ConnectionPool,owner:Owner,resetId:string,providerId:string,ack:Verified,newPassword:unknown):Promise<ResetResult>{
  guard();
  if(!validOwner(owner)||!uuid.test(resetId)||!uuid.test(providerId)||!validResetVerification(owner.phone,providerId,ack)||!validNewOwnerPassword(newPassword))return {kind:'denied'};
  await assertStaffEpochStagingDatabase(pool);
  const hash=await hashPassword(newPassword); // scrypt outside SQL locks
  return transact(pool,async tx=>{
    await assertStaffEpochStagingDatabase(tx);
    const rows=(await request(tx,owner,resetId,providerId).query(LOCK_OWNER+`
      UPDATE dbo.OwnerPasswordReset SET ConsumedAtUtc=SYSUTCDATETIME()
      WHERE TenantId=@tenantId AND ResetId=@resetId AND ProviderChallengeId=@providerId
        AND MembershipId=@membershipId AND LegacyUserId=@userId AND PhoneNormalized=@phone
        AND CredentialEpoch=@epoch AND ContactVerifiedAtUtc=@verifiedAt
        AND ConsumedAtUtc IS NULL AND ExpiresAtUtc>SYSUTCDATETIME();
      IF @@ROWCOUNT<>1 BEGIN SELECT N'denied' AS kind; RETURN; END;
      SELECT N'consumed' AS kind;
    `)).recordset;
    if(!readKind(rows,'consumed'))return {kind:'denied'};
    const next=await advanceStaffEpochInTransaction(tx,owner.userId,owner.epoch);
    if(next.kind!=='advanced')throw new Error('OWNER_RESET_EPOCH_CONFLICT');
    const result=await tx.request().input('userId',sql.Int,owner.userId).input('hash',sql.NVarChar(50),hash).query(`
      SET NOCOUNT ON;
      UPDATE dbo.TblUser SET Password=@hash WHERE UserID=@userId AND ISNULL(isDeleted,0)=0;
      SELECT @@ROWCOUNT AS changed;
    `);
    if(result.recordset?.length!==1||result.recordset[0].changed!==1)throw new Error('OWNER_RESET_PASSWORD_WRITE_FAILED');
    return {kind:'reset',epoch:next.epoch};
  });
}
