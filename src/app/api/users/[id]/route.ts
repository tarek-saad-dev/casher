import { NextRequest, NextResponse } from 'next/server';
import { getPool, sql } from '@/lib/db';
import { requireTenantSession } from '@/lib/api-auth';
import { hashPassword } from '@/lib/auth/passwordHash';
import { hasPermission } from '@/lib/permissions';
import { changedUserFields, readUserView, type UserView } from '@/lib/users/userView';
import { auditUserChange } from '@/lib/users/userAudit';
import { isLastTenantAdmin } from '@/lib/users/userGuards';
import { grantStaffAccessToAllActiveBranches } from '@/lib/branch/userLoginBranch';
import { validateUserBranchAccess } from '@/lib/branch/access';
import { BranchDomainError } from '@/lib/branch/types';
import { branchErrorResponse } from '@/lib/branch/operationalGates';
import {
  assertLegacyBranchInTenant,
  assertLegacyUserInTenant,
  isTenantContextError,
} from '@/platform/tenant/tenantContext';

const USER_NOT_FOUND = { error: 'المستخدم غير موجود' } as const;

/** Cross-tenant users are indistinguishable from missing users. */
async function isUserInTenant(tenantId: string, userId: number): Promise<boolean> {
  if (!Number.isInteger(userId) || userId <= 0) return false;
  try {
    await assertLegacyUserInTenant(tenantId, userId);
    return true;
  } catch (err) {
    if (isTenantContextError(err)) return false;
    throw err;
  }
}

// GET /api/users/[id]
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const sessionUser = await requireTenantSession();
    if (sessionUser instanceof NextResponse) return sessionUser;
    if (!hasPermission(sessionUser.UserLevel, 'users.view')) {
      return NextResponse.json({ error: 'غير مصرح' }, { status: 403 });
    }

    const { id } = await params;
    const userId = parseInt(id, 10);
    if (!(await isUserInTenant(sessionUser.TenantId, userId))) {
      return NextResponse.json(USER_NOT_FOUND, { status: 404 });
    }
    const db = await getPool();
    const result = await db
      .request()
      .input('id', sql.Int, userId)
      .query(`
        SELECT u.UserID, u.UserName, u.UserLevel, u.loginName, u.ShiftID, u.CardNO,
               s.ShiftName,
               def.BranchID AS DefaultBranchID,
               b.BranchCode AS DefaultBranchCode,
               b.BranchName AS DefaultBranchName
        FROM [dbo].[TblUser] u
        LEFT JOIN [dbo].[TblShift] s ON u.ShiftID = s.ShiftID
        LEFT JOIN [dbo].[TblUserBranchAccess] def
          ON def.UserID = u.UserID AND def.IsDefault = 1 AND def.IsActive = 1
        LEFT JOIN [dbo].[TblBranch] b ON b.BranchID = def.BranchID
        WHERE u.UserID = @id AND u.isDeleted = 0
      `);
    if (result.recordset.length === 0) {
      return NextResponse.json(USER_NOT_FOUND, { status: 404 });
    }
    return NextResponse.json(result.recordset[0]);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// PUT /api/users/[id] — Update user (optional BranchID sets login default)
export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const sessionUser = await requireTenantSession();
    if (sessionUser instanceof NextResponse) return sessionUser;
    if (!hasPermission(sessionUser.UserLevel, 'users.edit')) {
      return NextResponse.json({ error: 'غير مصرح' }, { status: 403 });
    }
    const tenantId = sessionUser.TenantId;

    const { id } = await params;
    const userId = parseInt(id, 10);
    if (!(await isUserInTenant(tenantId, userId))) {
      return NextResponse.json(USER_NOT_FOUND, { status: 404 });
    }
    const before = await readUserView(userId);
    if (!before) return NextResponse.json(USER_NOT_FOUND, { status: 404 });

    const body = await req.json();
    const { UserName, loginName, Password, UserLevel, ShiftID, BranchID } = body;
    const dryRun = body.dryRun === true || body.dryRun === 'true';

    // What the row would look like after this call. The password is not part of it: it is hashed
    // into the row and never read back, so the trail says a password changed without holding it.
    const changes: Partial<UserView> = {
      ...(UserName ? { UserName } : {}),
      ...(loginName ? { loginName } : {}),
      ...(UserLevel ? { UserLevel } : {}),
      ...(ShiftID ? { ShiftID: Number(ShiftID) } : {}),
    };

    const db = await getPool();
    const r = db.request().input('id', sql.Int, userId);

    const sets: string[] = [];
    if (UserName) {
      r.input('UserName', sql.NVarChar(50), UserName);
      sets.push('UserName = @UserName');
    }
    if (loginName) {
      r.input('loginName', sql.NVarChar(50), loginName);
      sets.push('loginName = @loginName');
    }
    if (Password) {
      r.input('Password', sql.NVarChar(50), await hashPassword(String(Password)));
      sets.push('Password = @Password');
    }
    if (UserLevel) {
      r.input('UserLevel', sql.NVarChar(20), UserLevel);
      sets.push('UserLevel = @UserLevel');
    }
    if (ShiftID) {
      r.input('ShiftID', sql.Int, ShiftID);
      sets.push('ShiftID = @ShiftID');
    }

    if (sets.length === 0 && (BranchID == null || BranchID === '')) {
      return NextResponse.json({ error: 'لا توجد بيانات للتحديث' }, { status: 400 });
    }

    let branchId: number | null = null;
    if (BranchID != null && BranchID !== '') {
      branchId = Number(BranchID);
      if (!Number.isFinite(branchId) || branchId <= 0) {
        return NextResponse.json({ error: 'فرع غير صالح' }, { status: 400 });
      }
      try {
        await assertLegacyBranchInTenant(tenantId, branchId);
      } catch (err) {
        if (isTenantContextError(err)) {
          return NextResponse.json({ error: 'الفرع غير موجود' }, { status: 404 });
        }
        throw err;
      }
      await validateUserBranchAccess(sessionUser.UserID, branchId);
    }

    const projected: UserView = {
      ...before,
      ...changes,
      ...(branchId != null ? { DefaultBranchID: branchId } : {}),
    };

    // A dry run runs the same validation and answers with the before/after pair, writing nothing.
    if (dryRun) {
      return NextResponse.json({
        ok: true,
        dryRun: true,
        action: 'update',
        before,
        after: projected,
        passwordChanged: Boolean(Password),
        changedFields: changedUserFields(before, projected),
      });
    }

    if (sets.length > 0) {
      await r.query(`UPDATE [dbo].[TblUser] SET ${sets.join(', ')} WHERE UserID = @id`);
    }

    let loginBranch: Awaited<ReturnType<typeof grantStaffAccessToAllActiveBranches>> | null = null;
    if (branchId != null) {
      // Heal missing access + enable free switching across all active tenant branches.
      loginBranch = await grantStaffAccessToAllActiveBranches({
        tenantId,
        userId,
        actorUserId: sessionUser.UserID,
        preferredBranchId: branchId,
        grantReason: 'user-edit-all-active-branches',
      });
    }

    console.log(`[users] Updated UserID=${id} by ${sessionUser.UserName}`);

    const after = await readUserView(userId);
    await auditUserChange({
      actionType: 'update_user',
      sessionUser,
      entityId: userId,
      before,
      after,
      request: req,
    });

    return NextResponse.json({
      ok: true,
      before,
      after,
      passwordChanged: Boolean(Password),
      changedFields: changedUserFields(before, after),
      ...(loginBranch
        ? {
            DefaultBranchID: loginBranch.branchId,
            DefaultBranchCode: loginBranch.branchCode,
            DefaultBranchName: loginBranch.branchName,
          }
        : {}),
    });
  } catch (err: unknown) {
    const mapped = branchErrorResponse(err);
    if (mapped) return mapped;
    if (err instanceof BranchDomainError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status || 403 },
      );
    }
    const message = err instanceof Error ? err.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// DELETE /api/users/[id] — Soft-delete user
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const sessionUser = await requireTenantSession();
    if (sessionUser instanceof NextResponse) return sessionUser;
    if (!hasPermission(sessionUser.UserLevel, 'users.delete')) {
      return NextResponse.json({ error: 'غير مصرح' }, { status: 403 });
    }

    const { id } = await params;
    const userID = parseInt(id, 10);

    if (sessionUser.UserID === userID) {
      return NextResponse.json({ error: 'لا يمكنك حذف حسابك الحالي' }, { status: 400 });
    }
    if (!(await isUserInTenant(sessionUser.TenantId, userID))) {
      return NextResponse.json(USER_NOT_FOUND, { status: 404 });
    }

    const before = await readUserView(userID);
    if (!before) return NextResponse.json(USER_NOT_FOUND, { status: 404 });

    // A tenant must keep one admin: deleting the last one leaves nobody who can add users back,
    // and the restore route would be unreachable.
    if (await isLastTenantAdmin(sessionUser.TenantId, userID)) {
      return NextResponse.json(
        {
          ok: false,
          code: 'LAST_ADMIN',
          error: 'لا يمكن حذف آخر مدير في الحساب — ضيف مدير تاني الأول',
        },
        { status: 409 },
      );
    }

    const body = await req.json().catch(() => null);
    const dryRun = body?.dryRun === true || body?.dryRun === 'true';

    // A dry run names the row it would remove and touches nothing.
    if (dryRun) {
      return NextResponse.json({
        ok: true,
        dryRun: true,
        action: 'delete',
        before,
        after: null,
      });
    }

    const db = await getPool();
    await db
      .request()
      .input('id', sql.Int, userID)
      .query(`UPDATE [dbo].[TblUser] SET isDeleted = 1 WHERE UserID = @id`);

    console.log(`[users] Soft-deleted UserID=${userID} by ${sessionUser.UserName}`);

    await auditUserChange({
      actionType: 'delete_user',
      sessionUser,
      entityId: userID,
      before,
      after: null,
      request: req,
    });

    return NextResponse.json({ ok: true, before, after: null });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
