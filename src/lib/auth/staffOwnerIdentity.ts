/**
 * Strict isolated QA owner identity foundation. Never infer ownership from
 * admin role, signup phone, or the first existing membership.
 * No public route, verified contact, or recovery authorization is provided.
 */
import type { ConnectionPool, Transaction } from 'mssql';
import { assertStaffEpochStagingDatabase } from './staffEpochStaging';

export type OwnerIdentity = { tenantId: string; membershipId: string; userId: number };
type ReadDb = Pick<ConnectionPool,'request'>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function validIdentity(value: OwnerIdentity): boolean {
  return !!value && typeof value.tenantId === 'string' && uuid.test(value.tenantId) &&
    typeof value.membershipId === 'string' && uuid.test(value.membershipId) &&
    Number.isSafeInteger(value.userId) && value.userId > 0 && value.userId <= 2147483647;
}
function sameIdentity(a: OwnerIdentity,b: OwnerIdentity): boolean {
  return a.tenantId.toLowerCase()===b.tenantId.toLowerCase() &&
    a.membershipId.toLowerCase()===b.membershipId.toLowerCase() && a.userId===b.userId;
}

export type OwnerIdentityResult =
  | {kind:'recorded_owner'; identity:OwnerIdentity}
  | {kind:'not_eligible' | 'unavailable'};

/** Only called by trusted new-tenant provisioning, inside its transaction.
 * Never call this for existing tenants or client-provided identity claims. */
export async function recordProvisionedOwnerInTransaction(tx:Transaction, identity:OwnerIdentity):Promise<void> {
  if (!validIdentity(identity)) throw new Error('OWNER_IDENTITY_INVALID');
  await assertStaffEpochStagingDatabase(tx);
  const result=await tx.request().input('tenantId',identity.tenantId)
    .input('membershipId',identity.membershipId).input('userId',identity.userId).query(`
    SET NOCOUNT ON;
    IF @@TRANCOUNT <> 1 OR XACT_STATE() <> 1
      THROW 51061, 'OWNER_IDENTITY_TRANSACTION_REQUIRED', 1;
    INSERT dbo.TenantRecoveryOwner (TenantId,MembershipId,LegacyUserId)
    OUTPUT INSERTED.TenantId AS tenantId, INSERTED.MembershipId AS membershipId, INSERTED.LegacyUserId AS userId
    SELECT m.TenantId,m.MembershipId,m.LegacyUserId
    FROM dbo.TenantMembership m WITH (UPDLOCK,HOLDLOCK)
    INNER JOIN dbo.Tenant t ON t.TenantId=m.TenantId AND t.Status=N'active'
    INNER JOIN dbo.TblUser u ON u.UserID=m.LegacyUserId AND ISNULL(u.isDeleted,0)=0
    WHERE m.TenantId=@tenantId AND m.MembershipId=@membershipId AND m.LegacyUserId=@userId
      AND NOT EXISTS (SELECT 1 FROM dbo.TenantMembership other WITH (HOLDLOCK)
        WHERE other.LegacyUserId=@userId AND other.MembershipId<>m.MembershipId);
  `);
  const rows=result.recordset;
  if (!Array.isArray(rows) || rows.length!==1 || !validIdentity(rows[0]) || !sameIdentity(identity,rows[0]))
    throw new Error('OWNER_IDENTITY_NOT_RECORDED');
}

/** Exact active binding only. A recorded owner is NOT a verified recovery contact.
 * Missing, legacy, foreign and ambiguous accounts are indistinguishable. */
export async function readRecordedOwner(db:ReadDb, identity:OwnerIdentity):Promise<OwnerIdentityResult> {
  if (!validIdentity(identity)) return {kind:'not_eligible'};
  try {
    await assertStaffEpochStagingDatabase(db);
    const result=await db.request().input('tenantId',identity.tenantId)
      .input('membershipId',identity.membershipId).input('userId',identity.userId).query(`
      SELECT o.TenantId AS tenantId,o.MembershipId AS membershipId,o.LegacyUserId AS userId
      FROM dbo.TenantRecoveryOwner o
      INNER JOIN dbo.TenantMembership m ON m.MembershipId=o.MembershipId
        AND m.TenantId=o.TenantId AND m.LegacyUserId=o.LegacyUserId
      INNER JOIN dbo.Tenant t ON t.TenantId=o.TenantId AND t.Status=N'active'
      INNER JOIN dbo.TblUser u ON u.UserID=o.LegacyUserId AND ISNULL(u.isDeleted,0)=0
      WHERE o.TenantId=@tenantId AND o.MembershipId=@membershipId AND o.LegacyUserId=@userId
        AND NOT EXISTS (SELECT 1 FROM dbo.TenantMembership other
          WHERE other.LegacyUserId=@userId AND other.MembershipId<>m.MembershipId);
    `);
    const rows=result.recordset;
    if (!Array.isArray(rows)) return {kind:'unavailable'};
    if (rows.length===0) return {kind:'not_eligible'};
    if (rows.length!==1 || !validIdentity(rows[0]) || !sameIdentity(identity,rows[0])) return {kind:'unavailable'};
    return {kind:'recorded_owner',identity:{tenantId:identity.tenantId,membershipId:identity.membershipId,userId:identity.userId}};
  } catch { return {kind:'unavailable'}; }
}
