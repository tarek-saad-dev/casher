/**
 * Guards that keep a tenant administrable.
 *
 * Removing a login is a soft delete, and it is reversible through POST /api/users/[id]/restore - but
 * only by someone who can still sign in as an admin. Deleting the last admin would leave a tenant
 * nobody can administer, so the delete route refuses it.
 */
import 'server-only';
import { getPool, sql } from '@/lib/db';

/** True when `userId` is an admin and the only one left in the tenant. */
export async function isLastTenantAdmin(tenantId: string, userId: number): Promise<boolean> {
  const db = await getPool();
  const result = await db
    .request()
    .input('tenantId', sql.UniqueIdentifier, tenantId)
    .input('id', sql.Int, userId)
    .query(`
      SELECT
        COUNT(*) AS ActiveUsers,
        SUM(CASE WHEN u.UserLevel = 'admin' THEN 1 ELSE 0 END) AS ActiveAdmins,
        SUM(CASE WHEN u.UserID = @id AND u.UserLevel = 'admin' THEN 1 ELSE 0 END) AS TargetIsAdmin
      FROM [dbo].[TblUser] u
      INNER JOIN [dbo].[TenantMembership] m
        ON m.LegacyUserId = u.UserID AND m.TenantId = @tenantId
      WHERE ISNULL(u.isDeleted, 0) = 0
    `);
  const row = result.recordset[0] as
    | { ActiveAdmins: number | null; TargetIsAdmin: number | null }
    | undefined;
  return Number(row?.TargetIsAdmin ?? 0) > 0 && Number(row?.ActiveAdmins ?? 0) <= 1;
}
