import 'server-only';
import { getPool, sql } from '@/lib/db';
import { getCairoBusinessDate } from '@/lib/businessDate';
import { isBarberJob, isEmployeeActive } from '@/lib/booking/publicBookingBarberPolicy';
import { isEmployeeHiddenFromPublicBooking } from '@/lib/hr/testEmployeePolicy';
import { loadPublishedBranchRows, loadPublishedBarberRows } from './publicProfileReadRepository';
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
    const rows = await loadPublishedBranchRows(pool, sql, tenantId, ids);
    const allowed = new Set(ids);
    const profiles = new Map<number, BranchSEO>();
    for (const row of rows) {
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
    const rows = await loadPublishedBarberRows(pool, sql, tenantId, ids, getCairoBusinessDate());
    if (rows.length > MAX_PROFILE_ROWS) return barbers;
    const byEmp = new Map<number, Record<string, unknown>[]>();
    for (const row of rows) {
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
