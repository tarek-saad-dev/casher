/**
 * One staff user as the API shows it.
 *
 * The users routes hand the browser a row without the password column, and the write tools need the
 * same shape twice: once as `before` and once as `after`. Keeping one query means a dry run and a
 * real write describe the change the same way, and it means no code path has a reason to select
 * `TblUser.Password` at all.
 */
import 'server-only';
import { getPool, sql } from '@/lib/db';

export type UserView = {
  UserID: number;
  UserName: string;
  loginName: string;
  UserLevel: string;
  ShiftID: number;
  DefaultBranchID: number | null;
  DefaultBranchCode: string | null;
  DefaultBranchName: string | null;
};

/** The user row, or null when it is missing or soft-deleted. Never reads the password column. */
export async function readUserView(userId: number): Promise<UserView | null> {
  const db = await getPool();
  const result = await db
    .request()
    .input('id', sql.Int, userId)
    .query(`
      SELECT u.UserID, u.UserName, u.UserLevel, u.loginName, u.ShiftID, u.CardNO,
             def.BranchID AS DefaultBranchID,
             b.BranchCode AS DefaultBranchCode,
             b.BranchName AS DefaultBranchName
      FROM [dbo].[TblUser] u
      LEFT JOIN [dbo].[TblUserBranchAccess] def
        ON def.UserID = u.UserID AND def.IsDefault = 1 AND def.IsActive = 1
      LEFT JOIN [dbo].[TblBranch] b ON b.BranchID = def.BranchID
      WHERE u.UserID = @id AND u.isDeleted = 0
    `);
  const row = result.recordset[0] as UserView | undefined;
  return row ?? null;
}

/** Field names whose value differs between two views, for the audit trail's changedFields. */
export function changedUserFields(before: UserView | null, after: UserView | null): string[] {
  if (!before) return after ? Object.keys(after).sort() : [];
  if (!after) return Object.keys(before).sort();
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys]
    .filter(
      (key) =>
        (before as Record<string, unknown>)[key] !== (after as Record<string, unknown>)[key],
    )
    .sort();
}

export type UserViewWithDeleted = UserView & { isDeleted: boolean };

/**
 * The user row whether or not it is soft-deleted. Restoring needs to see the row a delete hid, and
 * this is the only place that reads `isDeleted`; the password column is still never selected.
 */
export async function readUserViewIncludingDeleted(
  userId: number,
): Promise<UserViewWithDeleted | null> {
  const db = await getPool();
  const result = await db
    .request()
    .input('id', sql.Int, userId)
    .query(`
      SELECT u.UserID, u.UserName, u.UserLevel, u.loginName, u.ShiftID, u.CardNO,
             CAST(ISNULL(u.isDeleted, 0) AS BIT) AS isDeleted,
             def.BranchID AS DefaultBranchID,
             b.BranchCode AS DefaultBranchCode,
             b.BranchName AS DefaultBranchName
      FROM [dbo].[TblUser] u
      LEFT JOIN [dbo].[TblUserBranchAccess] def
        ON def.UserID = u.UserID AND def.IsDefault = 1 AND def.IsActive = 1
      LEFT JOIN [dbo].[TblBranch] b ON b.BranchID = def.BranchID
      WHERE u.UserID = @id
    `);
  const row = result.recordset[0] as UserViewWithDeleted | undefined;
  return row ?? null;
}
