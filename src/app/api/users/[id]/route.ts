import { NextRequest, NextResponse } from 'next/server';
import { getPool, sql } from '@/lib/db';
import { requireTenantSession } from '@/lib/api-auth';
import { hashPassword } from '@/lib/auth/passwordHash';
import { advanceStaffEpochInTransaction, readStaffEpoch } from '@/lib/auth/staffEpochRepository';
import { assertStaffEpochStagingDatabase, staffEpochStagingRequested } from '@/lib/auth/staffEpochStaging';
import { hasPermission } from '@/lib/permissions';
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
    const body = await req.json();
    const { UserName, loginName, Password, UserLevel, ShiftID, BranchID } = body;

    const db = await getPool();
    const stageEpoch = staffEpochStagingRequested();
    if (stageEpoch) await assertStaffEpochStagingDatabase(db);
    // Prepare hashes before opening a transaction to avoid holding SQL locks during scrypt.
    const passwordHash = Password ? await hashPassword(String(Password)) : undefined;
    const sets: string[] = [];
    const bindUpdate = (r: ReturnType<typeof db.request>) => {
      r.input('id', sql.Int, userId);
      if (UserName) {
        r.input('UserName', sql.NVarChar(50), UserName);
        sets.push('UserName = @UserName');
      }
      if (loginName) {
        r.input('loginName', sql.NVarChar(50), loginName);
        sets.push('loginName = @loginName');
      }
      if (Password) {
        r.input('Password', sql.NVarChar(50), passwordHash);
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

      return r;
    };
    // Bind once. In strict staging password changes use the same transaction
    // for the epoch and all profile fields, without changing the normal path.
    const tx = stageEpoch && passwordHash ? new sql.Transaction(db) : undefined;
    const r = bindUpdate(tx ? tx.request() : db.request());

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

    if (sets.length > 0) {
      if (tx) {
        await tx.begin();
        let committed = false;
        try {
          await assertStaffEpochStagingDatabase(tx);
          const current = await readStaffEpoch(tx, userId);
          if (current.kind !== 'current') throw new Error('STAFF_EPOCH_ACCOUNT_UNAVAILABLE');
          const advanced = await advanceStaffEpochInTransaction(tx, userId, current.epoch);
          if (advanced.kind !== 'advanced') throw new Error('STAFF_EPOCH_UPDATE_CONFLICT');
          // Recheck tenant ownership under transaction locks; no cross-tenant mutation.
          r.input('tenantId', sql.UniqueIdentifier, tenantId);
          const changed = await r.query(`UPDATE dbo.TblUser SET ${sets.join(', ')}
            WHERE UserID = @id AND ISNULL(isDeleted,0)=0 AND EXISTS (
              SELECT 1 FROM dbo.TenantMembership WITH (UPDLOCK,HOLDLOCK)
              WHERE TenantId=@tenantId AND LegacyUserId=@id
            ); SELECT @@ROWCOUNT AS changed;`);
          if (changed.recordset?.[0]?.changed !== 1) throw new Error('STAFF_EPOCH_UPDATE_TARGET_INVALID');
          await tx.commit();
          committed = true;
        } finally {
          if (!committed) await tx.rollback().catch(()=>{});
        }
      } else {
        await r.query(`UPDATE [dbo].[TblUser] SET ${sets.join(', ')} WHERE UserID = @id`);
      }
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

    return NextResponse.json({
      ok: true,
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
  _req: NextRequest,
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

    const db = await getPool();
    await db
      .request()
      .input('id', sql.Int, userID)
      .query(`UPDATE [dbo].[TblUser] SET isDeleted = 1 WHERE UserID = @id`);

    console.log(`[users] Soft-deleted UserID=${userID} by ${sessionUser.UserName}`);
    return NextResponse.json({ ok: true });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
