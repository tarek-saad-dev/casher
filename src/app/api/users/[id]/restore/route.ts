import { NextRequest, NextResponse } from 'next/server';
import { getPool, sql } from '@/lib/db';
import { requireTenantSession } from '@/lib/api-auth';
import { hasPermission } from '@/lib/permissions';
import {
  assertLegacyUserInTenant,
  isTenantContextError,
} from '@/platform/tenant/tenantContext';
import { readUserView, readUserViewIncludingDeleted, type UserView } from '@/lib/users/userView';
import { auditUserChange } from '@/lib/users/userAudit';

export const runtime = 'nodejs';

const USER_NOT_FOUND = { error: 'المستخدم غير موجود' } as const;

/**
 * POST /api/users/[id]/restore — bring back a staff login that was soft-deleted.
 *
 * DELETE /api/users/[id] sets `isDeleted = 1` and nothing in the app could undo it: the users list
 * hides deleted rows and the screen has no restore control. That made a delete a one-way door, so
 * this is the way back, behind the same `users.edit` permission the edit uses. Whoever can see the
 * delete in the audit trail can undo it.
 *
 * Restoring a row that is not deleted is a no-op that says so, so a repeated call is harmless.
 * Accepts `dryRun: true`, which answers with the before/after and writes nothing.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const sessionUser = await requireTenantSession();
    if (sessionUser instanceof NextResponse) return sessionUser;
    if (!hasPermission(sessionUser.UserLevel, 'users.edit')) {
      return NextResponse.json({ error: 'غير مصرح' }, { status: 403 });
    }

    const { id } = await params;
    const userId = parseInt(id, 10);
    if (!Number.isInteger(userId) || userId <= 0) {
      return NextResponse.json(USER_NOT_FOUND, { status: 404 });
    }
    try {
      await assertLegacyUserInTenant(sessionUser.TenantId, userId);
    } catch (err) {
      if (isTenantContextError(err)) {
        return NextResponse.json(USER_NOT_FOUND, { status: 404 });
      }
      throw err;
    }

    const row = await readUserViewIncludingDeleted(userId);
    if (!row) return NextResponse.json(USER_NOT_FOUND, { status: 404 });

    const body = await req.json().catch(() => null);
    const dryRun = body?.dryRun === true || body?.dryRun === 'true';

    const before: UserView = row;
    const after: UserView = { ...row };

    if (!row.isDeleted) {
      return NextResponse.json({ ok: true, action: 'restore', alreadyActive: true, before, after });
    }

    if (dryRun) {
      return NextResponse.json({
        ok: true,
        dryRun: true,
        action: 'restore',
        alreadyActive: false,
        before,
        after,
      });
    }

    const db = await getPool();
    await db
      .request()
      .input('id', sql.Int, userId)
      .query(`UPDATE [dbo].[TblUser] SET isDeleted = 0 WHERE UserID = @id`);

    const restored = (await readUserView(userId)) ?? after;
    console.log(`[users] Restored UserID=${userId} by ${sessionUser.UserName}`);

    await auditUserChange({
      actionType: 'restore_user',
      sessionUser,
      entityId: userId,
      before,
      after: restored,
      request: req,
    });

    return NextResponse.json({
      ok: true,
      dryRun: false,
      action: 'restore',
      alreadyActive: false,
      before,
      after: restored,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/users/[id]/restore] error:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
