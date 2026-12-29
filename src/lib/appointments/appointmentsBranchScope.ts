/**
 * Which branches the «المواعيد» screen may show and change for this user.
 *
 * The screen covers every branch of the active branch's tenant that the user
 * may operate (TblUserBranchAccess.CanOperate), so one screen runs Gleem and
 * Camp Caesar together without switching the session's branch. A branch still
 * in setup or smoke test only shows when it is the active branch.
 */
import 'server-only';
import { getPool, sql } from '@/lib/db';
import { listActiveBranches, listUserValidBranchAccess } from '@/lib/branch/repository';
import type { ActiveBranchContext } from '@/lib/branch/types';

export type AppointmentsBranch = { branchId: number; branchName: string; active: boolean };

const HIDDEN_STAGES = new Set(['SETUP', 'SMOKE_TEST']);

export function pickAppointmentsBranches(args: {
  activeBranchId: number;
  activeBranchName: string;
  isSuperAdmin: boolean;
  access: Array<{ branchId: number; canOperate: boolean }>;
  branches: Array<{ branchId: number; branchName: string; shortName?: string | null; lifecycleStatus: string }>;
  tenantBranchIds: ReadonlySet<number>;
}): AppointmentsBranch[] {
  const operable = new Set(args.access.filter((a) => a.canOperate).map((a) => a.branchId));
  const out: AppointmentsBranch[] = [{ branchId: args.activeBranchId, branchName: args.activeBranchName, active: true }];
  for (const b of args.branches) {
    if (b.branchId === args.activeBranchId) continue;
    if (!args.tenantBranchIds.has(b.branchId)) continue;
    if (HIDDEN_STAGES.has(b.lifecycleStatus)) continue;
    if (!args.isSuperAdmin && !operable.has(b.branchId)) continue;
    out.push({ branchId: b.branchId, branchName: b.shortName || b.branchName, active: false });
  }
  return out;
}

async function tenantBranchIds(tenantId: string | undefined, activeBranchId: number): Promise<Set<number>> {
  const db = await getPool();
  const r = tenantId
    ? await db
        .request()
        .input('t', sql.UniqueIdentifier, tenantId)
        .query<{ BranchID: number }>('SELECT DISTINCT LegacyBranchId AS BranchID FROM dbo.Location WHERE TenantId = @t AND LegacyBranchId IS NOT NULL')
    : await db
        .request()
        .input('b', sql.Int, activeBranchId)
        .query<{ BranchID: number }>(`
          SELECT DISTINCT l2.LegacyBranchId AS BranchID
          FROM dbo.Location l1 JOIN dbo.Location l2 ON l2.TenantId = l1.TenantId
          WHERE l1.LegacyBranchId = @b AND l2.LegacyBranchId IS NOT NULL`);
  return new Set(r.recordset.map((x: { BranchID: number }) => Number(x.BranchID)));
}

export async function listAppointmentsBranches(ctx: ActiveBranchContext, isSuperAdmin: boolean): Promise<AppointmentsBranch[]> {
  const [access, branches, tenantIds] = await Promise.all([
    listUserValidBranchAccess(ctx.userId),
    listActiveBranches(),
    tenantBranchIds(ctx.tenantId, ctx.branchId),
  ]);
  return pickAppointmentsBranches({
    activeBranchId: ctx.branchId,
    activeBranchName: ctx.shortName || ctx.branchName,
    isSuperAdmin,
    access,
    branches,
    tenantBranchIds: tenantIds,
  });
}

/** The branch a command targets: the active one, or another the screen lists for this user. */
export async function resolveAppointmentsBranch(
  ctx: ActiveBranchContext,
  isSuperAdmin: boolean,
  requested: unknown,
): Promise<number | null> {
  if (requested == null || requested === '') return ctx.branchId;
  const id = Number(requested);
  if (!Number.isInteger(id) || id <= 0) return null;
  if (id === ctx.branchId) return id;
  const list = await listAppointmentsBranches(ctx, isSuperAdmin);
  return list.some((b) => b.branchId === id) ? id : null;
}
