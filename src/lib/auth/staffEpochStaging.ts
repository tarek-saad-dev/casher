/**
 * Strict integration switch for isolated QA only. Never enable on production.
 * A future reviewed production rollout needs a separate migration + legacy policy.
 */
import type { ConnectionPool, Transaction } from 'mssql';
import { MAX_STAFF_EPOCH } from './staffSessionEpoch';

export function staffEpochStagingRequested(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.STAFF_EPOCH_STAGING_ONLY === '1';
}

type SqlRequestSource = Pick<ConnectionPool, 'request'> | Pick<Transaction, 'request'>;

export async function assertStaffEpochStagingDatabase(db: SqlRequestSource): Promise<void> {
  const result = await db.request().query('SELECT DB_NAME() AS db, SUSER_SNAME() AS login');
  if (result.recordset?.length !== 1 || result.recordset[0]?.db !== 'last132_agent' ||
      result.recordset[0]?.login !== 'drvo_agent') throw new Error('STAFF_EPOCH_STAGING_IDENTITY_REQUIRED');
}

export function staffEpochProof(epoch: unknown, issuedAt = Math.floor(Date.now() / 1000)) {
  if (typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch < 0 || epoch > MAX_STAFF_EPOCH ||
      !Number.isSafeInteger(issuedAt) || issuedAt < 0) throw new Error('STAFF_EPOCH_PROOF_INVALID');
  return { epoch, issuedAt };
}

/** Read the password and epoch in a single serializable statement. Do not read
 * a new epoch after hashing: a concurrent password reset could elevate stale proof. */
export async function readStagingLoginSnapshot(db: SqlRequestSource, loginName: string) {
  await assertStaffEpochStagingDatabase(db);
  return db.request().input('loginName', loginName).query(`
    SELECT u.UserID, u.UserName, u.UserLevel, u.loginName, u.ShiftID,
           u.Password AS StoredPassword, COALESCE(e.CredentialEpoch,0) AS CredentialEpoch
    FROM dbo.TblUser AS u WITH (HOLDLOCK)
    LEFT JOIN dbo.StaffCredentialEpoch AS e WITH (HOLDLOCK) ON e.UserID = u.UserID
    WHERE u.loginName = @loginName AND ISNULL(u.isDeleted,0)=0
    ORDER BY u.UserID
    OPTION (FORCE ORDER);
  `);
}
