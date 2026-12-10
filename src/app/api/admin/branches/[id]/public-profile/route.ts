import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requireAdmin } from '@/lib/api-auth';
import { canAccessPath } from '@/lib/permissions-server';
import { branchAdminTenantScopeResponse } from '@/lib/branch/context';
import { getBranchById } from '@/lib/branch/repository';
import { getPool, sql } from '@/lib/db';
import { getCairoBusinessDate } from '@/lib/businessDate';
import { isBarberJob, isEmployeeActive } from '@/lib/booking/publicBookingBarberPolicy';
import { isEmployeeHiddenFromPublicBooking } from '@/lib/hr/testEmployeePolicy';
import { resolvePublicBookingBranchContext, PublicBookingBranchContextError } from '@/lib/booking/publicBookingBranchContext';
import { getPublicBookingServicesCatalog } from '@/lib/booking/publicBookingServices';
import { parseAdminProfileCommand, parseProfileId } from '@/lib/publicProfiles/adminProfileCommand';
import { readPublicProfile, writePublicProfile } from '@/lib/publicProfiles/profileStorage';

export const runtime = 'nodejs';
type Ctx = { params: Promise<{ id: string }> };
const reply = (data: object, status = 200) => NextResponse.json(data, {
  status, headers: { 'Cache-Control': 'private, no-store' },
});
const error = (code: string, status: number, message: string) => reply({ ok: false, code, error: message }, status);
const notFound = () => error('NOT_FOUND', 404, 'غير موجود');
const unavailable = () => error('NOT_READY', 503, 'بيانات الموقع غير جاهزة بعد');

async function context(req: NextRequest, ctx: Ctx) {
  const auth = await requireAdmin();
  if (!isAuthResult(auth)) return auth;
  if (process.env.PUBLIC_PROFILES_ADMIN_ENABLED !== 'true') return error('DISABLED', 404, 'إدارة بيانات الموقع غير مفعلة');
  const branchId = parseProfileId((await ctx.params).id);
  const query = req.nextUrl.searchParams;
  if ([...query.keys()].some(key => key !== 'empId') || query.getAll('empId').length > 1) {
    return error('INVALID_ID', 400, 'معرف غير صالح');
  }
  const rawEmpId = query.get('empId');
  const empId = rawEmpId === null ? undefined : parseProfileId(rawEmpId);
  if (!branchId || empId === null) return error('INVALID_ID', 400, 'معرف غير صالح');
  if (empId !== undefined && !auth.isSuperAdmin &&
      !(await canAccessPath(auth.userId, auth.userName, auth.userLevel, '/admin/hr'))) {
    return error('FORBIDDEN', 403, 'غير مصرح');
  }
  const outside = await branchAdminTenantScopeResponse(auth, branchId);
  if (outside) return outside;
  const branch = await getBranchById(branchId);
  if (!branch) return notFound();
  const pool = await getPool();
  const ready = (await pool.request().query(`
    SELECT CASE WHEN OBJECT_ID(N'dbo.BranchPublicProfile', N'U') IS NOT NULL
      AND OBJECT_ID(N'dbo.BarberPublicProfile', N'U') IS NOT NULL
      AND OBJECT_ID(N'dbo.PublicProfileRevisionAudit', N'U') IS NOT NULL THEN 1 ELSE 0 END AS ok
  `)).recordset[0];
  if (Number(ready?.ok) !== 1) return unavailable();
  const scope = { tenantId: auth.tenantId, branchId, ...(empId !== undefined ? { empId } : {}) };
  let services: { id: number; name: string }[] = [];
  if (empId !== undefined) {
    const row = (await pool.request()
      .input('tenantId', sql.UniqueIdentifier, auth.tenantId)
      .input('branchId', sql.Int, branchId)
      .input('empId', sql.Int, empId)
      .input('day', sql.Date, new Date(getCairoBusinessDate() + 'T00:00:00Z'))
      .query(`
        SELECT e.EmpName, e.Job, e.isActive FROM dbo.TblEmp e
        WHERE e.TenantId = @tenantId AND e.EmpID = @empId AND EXISTS (
          SELECT 1 FROM dbo.TblEmpBranchAssignment a WHERE a.EmpID = e.EmpID
          AND a.BranchID = @branchId AND a.IsActive = 1 AND a.CanReceiveBookings = 1
          AND a.EffectiveFrom <= @day AND (a.EffectiveTo IS NULL OR a.EffectiveTo >= @day)
        )
      `)).recordset[0];
    if (!row || !isEmployeeActive(row.isActive) || !isBarberJob(row.Job) || isEmployeeHiddenFromPublicBooking(row.EmpName)) return notFound();
    // The current booking model is presence-only; this is an approved display
    // specialty, never an operational service assignment.
    const publicCtx = await resolvePublicBookingBranchContext({ branchCode: branch.branchCode,
      expectedTenantId: auth.tenantId, purpose: 'public_discovery' });
    const catalog = await getPublicBookingServicesCatalog(publicCtx);
    services = catalog.services.map(s => ({ id: s.serviceId, name: s.nameAr || s.nameEn }));
  }
  return { auth, branch, pool, scope, services };
}

function handleFailure(err: unknown) {
  if (err instanceof PublicBookingBranchContextError) return notFound();
  console.error('[admin/public-profile] operation failed', err instanceof Error ? err.name : 'unknown');
  return error('FAILED', 500, 'تعذر تنفيذ العملية');
}

export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const data = await context(req, ctx);
    if (data instanceof NextResponse) return data;
    const row = await readPublicProfile(data.pool, sql, data.scope);
    return reply({ ok: true, profile: row?.profile ?? null, revision: row?.revision ?? 0,
      published: row?.published ?? false, services: data.services });
  } catch (err) { return handleFailure(err); }
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const site = req.headers.get('sec-fetch-site');
    if (site && site !== 'same-origin' && site !== 'none') return error('FORBIDDEN', 403, 'غير مصرح');
    if (req.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
      return error('INVALID_BODY', 415, 'صيغة الطلب غير صالحة');
    }
    const data = await context(req, ctx);
    if (data instanceof NextResponse) return data;
    if (Number(req.headers.get('content-length') ?? 0) > 16000) return error('INVALID_BODY', 413, 'الطلب كبير');
    const raw = await req.text();
    if (raw.length > 16000) return error('INVALID_BODY', 413, 'الطلب كبير');
    let body: unknown;
    try { body = JSON.parse(raw); } catch { return error('INVALID_BODY', 400, 'صيغة الطلب غير صالحة'); }
    const command = parseAdminProfileCommand(body);
    if (!command) return error('INVALID_BODY', 400, 'الطلب غير صالح');
    if (command.action === 'publish' && data.scope.empId === undefined) {
      await resolvePublicBookingBranchContext({ branchCode: data.branch.branchCode,
        expectedTenantId: data.auth.tenantId, purpose: 'public_discovery' });
    }
    const result = await writePublicProfile(data.pool, sql, data.scope,
      { userId: data.auth.userId, expectedRevision: command.expectedRevision },
      command, new Set(data.services.map(s => s.id)));
    if (!result.ok) {
      if (result.code === 'not_found') return notFound();
      if (result.code === 'conflict') return error('CONFLICT', 409, 'تم تعديل البيانات. أعد تحميلها قبل الحفظ.');
      return reply({ ok: false, code: 'INVALID_PROFILE', field: result.field, error: result.field === 'emptyProfile' ? 'أضف بيانات مفيدة قبل اعتماد الملف للنشر' : 'راجع البيانات المدخلة' }, 400);
    }
    // Public SEO enrichment reads live outside the legacy booking caches.
    return reply(result);
  } catch (err) { return handleFailure(err); }
}
