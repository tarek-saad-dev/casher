/**
 * Proposed SQL adapter for the staff credential-epoch foundation (#566).
 * Not imported by runtime authentication until the migration and rollout
 * are reviewed. All reads use the existing account primary key; no cache.
 */
import type { ConnectionPool, Transaction } from 'mssql';
import { MAX_STAFF_EPOCH, type StaffEpochRead } from './staffSessionEpoch';

type ReadPool = Pick<ConnectionPool, 'request'>;

const READ_EPOCH_SQL = `
  SELECT u.UserID AS userId, COALESCE(e.CredentialEpoch, 0) AS epoch
  FROM dbo.TblUser AS u
  LEFT JOIN dbo.StaffCredentialEpoch AS e ON e.UserID = u.UserID
  WHERE u.UserID = @userId AND ISNULL(u.isDeleted, 0) = 0;
`;

function validUserId(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0 && value <= MAX_STAFF_EPOCH;
}
function validEpoch(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_STAFF_EPOCH;
}

/** A successful empty result means inactive/missing; SQL failure never means epoch zero. */
export async function readStaffEpoch(pool: ReadPool, userId: number): Promise<StaffEpochRead> {
  if (!validUserId(userId)) return { kind: 'account_inactive' };
  try {
    const result = await pool.request().input('userId', userId).query(READ_EPOCH_SQL);
    const rows = result.recordset;
    if (!Array.isArray(rows)) return { kind: 'unavailable' };
    if (rows.length === 0) return { kind: 'account_inactive' };
    if (rows.length !== 1 || rows[0].userId !== userId || !validEpoch(rows[0].epoch))
      return { kind: 'unavailable' };
    return { kind: 'current', userId, epoch: rows[0].epoch };
  } catch {
    return { kind: 'unavailable' };
  }
}

export type AdvanceStaffEpochResult =
  | { kind: 'advanced'; epoch: number }
  | { kind: 'inactive' | 'conflict' | 'exhausted' };

const ADVANCE_EPOCH_SQL = `
  SET NOCOUNT ON;
  -- Never allow an independent autocommit call. Credential update and
  -- revocation must share one caller-owned transaction.
  IF @@TRANCOUNT <> 1 OR XACT_STATE() <> 1
    THROW 51060, 'STAFF_EPOCH_TRANSACTION_REQUIRED', 1;

  DECLARE @activeUserId int = NULL, @currentEpoch int = NULL;
  -- Lock ordering contract: account row first, epoch row second.
  -- All future password writers must use this same order.
  SELECT @activeUserId = UserID
  FROM dbo.TblUser WITH (UPDLOCK, HOLDLOCK)
  WHERE UserID = @userId AND ISNULL(isDeleted, 0) = 0;

  IF @activeUserId IS NULL
  BEGIN
    SELECT N'inactive' AS kind, CAST(NULL AS int) AS epoch;
    RETURN;
  END;

  SELECT @currentEpoch = CredentialEpoch
  FROM dbo.StaffCredentialEpoch WITH (UPDLOCK, HOLDLOCK)
  WHERE UserID = @userId;

  IF COALESCE(@currentEpoch, 0) <> @expectedEpoch
  BEGIN
    SELECT N'conflict' AS kind, CAST(NULL AS int) AS epoch;
    RETURN;
  END;

  IF COALESCE(@currentEpoch, 0) = 2147483647
  BEGIN
    SELECT N'exhausted' AS kind, CAST(NULL AS int) AS epoch;
    RETURN;
  END;

  IF @currentEpoch IS NULL
    INSERT dbo.StaffCredentialEpoch (UserID, CredentialEpoch)
    VALUES (@userId, 1);
  ELSE
    UPDATE dbo.StaffCredentialEpoch
    SET CredentialEpoch = @currentEpoch + 1, ChangedAtUtc = SYSUTCDATETIME()
    WHERE UserID = @userId AND CredentialEpoch = @currentEpoch;

  SELECT N'advanced' AS kind, COALESCE(@currentEpoch, 0) + 1 AS epoch;
`;

/**
 * Internal transaction primitive, not a recovery authorization method.
 * The future caller must authenticate the owner, consume their challenge,
 * check the current credential and write the password in THIS transaction;
 * commit only after all checks and writes succeed. Propagate SQL failures.
 */
export async function advanceStaffEpochInTransaction(
  tx: Transaction,
  userId: number,
  expectedEpoch: number,
): Promise<AdvanceStaffEpochResult> {
  if (!validUserId(userId) || !validEpoch(expectedEpoch)) throw new Error('STAFF_EPOCH_INVALID_INPUT');
  const result = await tx.request().input('userId', userId).input('expectedEpoch', expectedEpoch).query(ADVANCE_EPOCH_SQL);
  const rows = result.recordset;
  if (!Array.isArray(rows) || rows.length !== 1) throw new Error('STAFF_EPOCH_INVALID_RESULT');
  const row = rows[0];
  if (row.kind === 'advanced' && expectedEpoch < MAX_STAFF_EPOCH && row.epoch === expectedEpoch + 1)
    return { kind: 'advanced', epoch: row.epoch };
  if (row.epoch === null && (row.kind === 'inactive' || row.kind === 'conflict' || row.kind === 'exhausted'))
    return { kind: row.kind };
  throw new Error('STAFF_EPOCH_INVALID_RESULT');
}
