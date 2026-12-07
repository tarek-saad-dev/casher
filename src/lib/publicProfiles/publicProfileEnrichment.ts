import 'server-only';
import { getPool, sql } from '@/lib/db';
import { getCairoBusinessDate } from '@/lib/businessDate';
import { isBarberJob, isEmployeeActive } from '@/lib/booking/publicBookingBarberPolicy';
import { isEmployeeHiddenFromPublicBooking } from '@/lib/hr/testEmployeePolicy';
import { projectBranchPublicProfile, projectBarberPublicProfile, type BarberPublicProfile } from './profileContract';

type BranchWire = { branchId: number };
type BarberWire = {
  empId: number; branches: readonly { branchCode: string }[]; serviceIds: number[];
  shortBio: string | null; bio: string | null;
};
type BranchSEO = NonNullable<ReturnType<typeof projectBranchPublicProfile>>;
type ScopedBarberSEO = BarberPublicProfile & { branchCode: string };
const MAX_BATCH_IDS = 200;
const MAX_PROFILE_ROWS = 1000;
const normalizeCode = (code: string) => code.trim().toUpperCase();
const positiveId = (id: number) => Number.isInteger(id) && id > 0 && id <= 2147483647;
const validTenant = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

export function publicProfilesReadEnabled(): boolean {
  return process.env.PUBLIC_PROFILES_READ_ENABLED === 'true';
}

// Keep existing cached booking DTOs untouched. All marketing reads occur AFTER
// public route admission; live SQL visibility and publication are checked again.
// A missing table / invalid row / optional enrichment failure must never break booking.
const visibleBranch = `
  INNER JOIN dbo.Location l ON l.TenantId = p.TenantId AND l.LegacyBranchId = p.BranchId AND l.Status = N'active'
  INNER JOIN dbo.Tenant t ON t.TenantId = p.TenantId AND t.Status = N'active'
  INNER JOIN dbo.TblBranch b ON b.BranchID = p.BranchId
  WHERE p.TenantId = @tenantId AND p.Published = 1
    AND b.IsActive = 1 AND b.LifecycleStatus = N'PUBLIC_LIVE' AND b.PublicBookingEnabled = 1
    AND EXISTS (SELECT 1 FROM dbo.QueueBookingSettings q WHERE q.BranchID = b.BranchID AND q.BookingEnabled = 1)
`;

function decode(row: Record<string, unknown>): unknown {
  if (typeof row.ProfileJson !== 'string' || row.ProfileJson.length > 4000) return null;
  try { return JSON.parse(row.ProfileJson); } catch { return null; }
}
function stored(row: Record<string, unknown>) {
  return {
    tenantId: String(row.TenantId ?? ''), branchId: Number(row.BranchId),
    revision: Number(row.Revision), published: row.Published === true, profile: decode(row),
  };
}

export async function enrichPublicBranches<T extends BranchWire>(tenantId: string, branches: T[]): Promise<Array<T & { publicProfile?: BranchSEO }>> {
  if (!publicProfilesReadEnabled() || !validTenant(tenantId) || !branches.length) return branches;
  const ids = [...new Set(branches.map(b => b.branchId).filter(positiveId))];
  if (!ids.length || ids.length > MAX_BATCH_IDS) return branches;
  try {
    const pool = await getPool();
    const request = pool.request().input('tenantId', sql.UniqueIdentifier, tenantId);
    ids.forEach((id,i) => request.input('id'+i, sql.Int, id));
    const result = await request.query(`
      SELECT p.TenantId, p.BranchId, p.ProfileJson, p.Published, p.Revision
      FROM dbo.BranchPublicProfile p
      ${visibleBranch}
      AND p.BranchId IN (${ids.map((_,i)=>'@id'+i).join(',')})
    `);
    const allowed = new Set(ids);
    const profiles = new Map<number, BranchSEO>();
    for (const row of result.recordset as Record<string, unknown>[]) {
      const item = stored(row);
      if (!allowed.has(item.branchId)) continue;
      const profile = projectBranchPublicProfile({ tenantId, branchId: item.branchId }, item);
      if (profile) profiles.set(item.branchId, profile);
    }
    return branches.map(branch => {
      const profile = profiles.get(branch.branchId);
      return profile ? { ...branch, publicProfile: profile } : branch;
    });
  } catch {
    // Do not log profile text or identifiers, and do not break booking.
    return branches;
  }
}

export async function enrichPublicBarbers<T extends BarberWire>(
  tenantId: string, barbers: T[], requestedBranchCode?: string | null,
): Promise<Array<T & { publicProfiles?: ScopedBarberSEO[] }>> {
  if (!publicProfilesReadEnabled() || !validTenant(tenantId) || !barbers.length) return barbers;
  const ids = [...new Set(barbers.map(b => b.empId).filter(positiveId))];
  if (!ids.length || ids.length > MAX_BATCH_IDS) return barbers;
  try {
    const pool = await getPool();
    const request = pool.request().input('tenantId', sql.UniqueIdentifier, tenantId)
      .input('day', sql.Date, new Date(getCairoBusinessDate()+'T00:00:00Z'));
    ids.forEach((id,i)=>request.input('id'+i,sql.Int,id));
    // All rows are current, public, active assignments of the already-admitted tenant.
    // Filter against the exact branches on the existing wire too (including date filter).
    const result = await request.query(`
      SELECT TOP (1001) p.TenantId, p.BranchId, p.EmpId, b.BranchCode,
        p.ProfileJson, p.Published, p.Revision
      FROM dbo.BarberPublicProfile p
      INNER JOIN dbo.TblEmp e ON e.TenantId = p.TenantId AND e.EmpID = p.EmpId
      ${visibleBranch}
      AND p.EmpId IN (${ids.map((_,i)=>'@id'+i).join(',')})
      AND ISNULL(e.isActive,1) = 1 AND EXISTS (
        SELECT 1 FROM dbo.TblEmpBranchAssignment a
        WHERE a.EmpID = e.EmpID AND a.BranchID = p.BranchId AND a.IsActive = 1
          AND a.CanReceiveBookings = 1 AND a.EffectiveFrom <= @day
          AND (a.EffectiveTo IS NULL OR a.EffectiveTo >= @day)
      )
    `.replace('p.Revision\n      FROM dbo.BarberPublicProfile','p.Revision, e.EmpName, e.Job, e.isActive\n      FROM dbo.BarberPublicProfile'));
    if (result.recordset.length > MAX_PROFILE_ROWS) return barbers;
    const byEmp = new Map<number, Record<string, unknown>[]>();
    for (const row of result.recordset as Record<string, unknown>[]) {
      const empId = Number(row.EmpId);
      if (!positiveId(empId) || !isBarberJob(typeof row.Job==='string'?row.Job:null) ||
          !isEmployeeActive(row.isActive as boolean|number|null) ||
          isEmployeeHiddenFromPublicBooking(typeof row.EmpName==='string'?row.EmpName:null)) continue;
      const group = byEmp.get(empId) ?? [];
      group.push(row); byEmp.set(empId,group);
    }
    const requested = requestedBranchCode ? normalizeCode(requestedBranchCode) : null;
    return barbers.map(barber => {
      const allowedBranches = new Map(barber.branches.map(b=>[normalizeCode(b.branchCode),b.branchCode]));
      const allowedServices = new Set(barber.serviceIds);
      const profiles: ScopedBarberSEO[] = [];
      for (const row of byEmp.get(barber.empId) ?? []) {
        const code = normalizeCode(String(row.BranchCode ?? ''));
        const branchCode = allowedBranches.get(code);
        if (!branchCode || (requested && requested !== code)) continue;
        const item = { ...stored(row), empId: Number(row.EmpId) };
        const profile = projectBarberPublicProfile({ tenantId, branchId:item.branchId, empId:barber.empId },item,allowedServices);
        if (profile) profiles.push({branchCode,...profile});
      }
      if (!profiles.length) return barber;
      profiles.sort((a,b)=>a.branchCode.localeCompare(b.branchCode));
      // Legacy bios are safe only for an explicitly selected branch or a
      // truly single-branch wire. Never choose one branch's copy arbitrarily.
      const single = profiles.length===1 && (requested!==null || allowedBranches.size===1) ? profiles[0] : null;
      return { ...barber, publicProfiles:profiles,
        ...(single ? { shortBio:single.shortBioAr ?? single.shortBioEn, bio:single.bioAr ?? single.bioEn } : {}) };
    });
  } catch {
    return barbers;
  }
}
