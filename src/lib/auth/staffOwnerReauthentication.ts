/**
 * Internal isolated owner reauthentication. The session argument MUST come from
 * the central server-side signed-cookie verifier, never from request JSON.
 * No HTTP endpoint, reusable browser proof or external provider call.
 */
import type { ConnectionPool } from 'mssql';
import type { SessionPayload } from '../session-types';
import type { OwnerIdentity } from './staffOwnerIdentity';
import { isPasswordHash, verifyPassword } from './passwordHash';
import { assertStaffEpochStagingDatabase } from './staffEpochStaging';
import { MAX_STAFF_EPOCH } from './staffSessionEpoch';
import { createLoginAdmission } from './loginAdmission';

export type ReauthenticatedOwner = Readonly<OwnerIdentity & {epoch:number; reauthenticatedAtMs:number}>;
export type OwnerReauthenticationResult =
  | {kind:'authenticated'; proof:ReauthenticatedOwner}
  | {kind:'denied'|'unavailable'|'rate_limited'};

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const issuedProofs=new WeakSet<ReauthenticatedOwner>();
// Independent from login admission; bounded memory and account-scoped limit.
// Public route still requires trusted-edge and durable distributed limits.
const admission=createLoginAdmission({windowMs:60_000,pairLimit:5,ipLimit:5,maxBuckets:4096,maxConcurrent:4});

export function isIssuedOwnerProof(value:unknown):value is ReauthenticatedOwner {
  return typeof value==='object' && value!==null && issuedProofs.has(value as ReauthenticatedOwner);
}

type Db=Pick<ConnectionPool,'request'>;

function claims(session:SessionPayload|null,now:number): (OwnerIdentity & {epoch:number})|null {
  if(!session || typeof session.TenantId!=='string' || !uuid.test(session.TenantId) ||
    typeof session.MembershipId!=='string' || !uuid.test(session.MembershipId) ||
    !Number.isSafeInteger(session.UserID) || session.UserID<=0 || session.UserID>MAX_STAFF_EPOCH ||
    session.BranchSessionVersion!==1 || !Number.isSafeInteger(session.iat) || session.iat<0 ||
    session.iat>Math.floor(now/1000)+120 || Math.floor(now/1000)-session.iat>=86400 ||
    typeof session.CredentialEpoch!=='number' || !Number.isSafeInteger(session.CredentialEpoch) ||
    session.CredentialEpoch<0 || session.CredentialEpoch>MAX_STAFF_EPOCH) return null;
  return {tenantId:session.TenantId,membershipId:session.MembershipId,userId:session.UserID,epoch:session.CredentialEpoch};
}

async function snapshot(db:Db,owner:OwnerIdentity & {epoch:number}) {
  const result=await db.request().input('tenantId',owner.tenantId).input('membershipId',owner.membershipId)
    .input('userId',owner.userId).input('epoch',owner.epoch).query(`
    SELECT u.UserID AS userId, u.Password AS storedPassword, COALESCE(e.CredentialEpoch,0) AS epoch
    FROM dbo.TblUser u WITH (HOLDLOCK)
    INNER JOIN dbo.TenantRecoveryOwner o WITH (HOLDLOCK) ON o.LegacyUserId=u.UserID
    INNER JOIN dbo.TenantMembership m WITH (HOLDLOCK) ON m.MembershipId=o.MembershipId
      AND m.TenantId=o.TenantId AND m.LegacyUserId=o.LegacyUserId
    INNER JOIN dbo.Tenant t WITH (HOLDLOCK) ON t.TenantId=o.TenantId AND t.Status=N'active'
    LEFT JOIN dbo.StaffCredentialEpoch e WITH (HOLDLOCK) ON e.UserID=u.UserID
    WHERE u.UserID=@userId AND ISNULL(u.isDeleted,0)=0 AND o.TenantId=@tenantId
      AND o.MembershipId=@membershipId AND COALESCE(e.CredentialEpoch,0)=@epoch
      AND NOT EXISTS(SELECT 1 FROM dbo.TenantMembership other WITH (HOLDLOCK)
        WHERE other.LegacyUserId=u.UserID AND other.MembershipId<>m.MembershipId)
    OPTION (FORCE ORDER);
  `);
  if(!Array.isArray(result.recordset)||result.recordset.length>1)throw new Error('OWNER_REAUTH_INVALID_RESULT');
  const row=result.recordset[0];
  if(!row)return null;
  if(row.userId!==owner.userId || row.epoch!==owner.epoch || typeof row.storedPassword!=='string')
    throw new Error('OWNER_REAUTH_INVALID_RESULT');
  return row.storedPassword as string;
}

export async function reauthenticateRecordedOwner(db:Db,verifiedSession:SessionPayload|null,password:unknown):Promise<OwnerReauthenticationResult> {
  const started=Date.now(),owner=claims(verifiedSession,started);
  if(!owner || typeof password!=='string' || password.length>1024 || !password.trim() || Buffer.byteLength(password,'utf8')>4096)
    return {kind:'denied'};
  const permit=admission.acquire('owner:'+owner.userId,'reauth');
  if(!permit.allowed)return {kind:'rate_limited'};
  try {
    await assertStaffEpochStagingDatabase(db);
    const stored=await snapshot(db,owner);
    // Historical plaintext credentials cannot bootstrap self-service recovery.
    if(!isPasswordHash(stored) || !(await verifyPassword(password.trim(),stored)).ok) return {kind:'denied'};
    // Recheck exact hash + authoritative owner + epoch after asynchronous scrypt.
    // Transactional enrollment checks the epoch again before any write.
    if(await snapshot(db,owner)!==stored || !claims(verifiedSession,Date.now()) || Date.now()-started>300000)
      return {kind:'denied'};
    const proof=Object.freeze({...owner,reauthenticatedAtMs:started});
    issuedProofs.add(proof);
    return {kind:'authenticated',proof};
  } catch { return {kind:'unavailable'}; }
  finally { permit.release(); }
}
