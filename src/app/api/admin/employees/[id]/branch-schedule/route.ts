import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, isAuthResult } from '@/lib/api-auth';
import { getPool, sql } from '@/lib/db';
import {
  resolveEmployeeGlobalSchedule,
} from '@/lib/hr/employeeBranchScheduleResolver';
import {
  saveEmployeeBranchWeeklySchedule,
  SchedulePolicyError,
} from '@/lib/hr/employeeBranchScheduleSave';
import { readPermanentWeeklyBaseline, saveEmployeeGlobalWeeklySchedulePatch } from '@/lib/hr/weeklyBaselineEditorService';
import { ensureEmpBranchWorkScheduleTable } from '@/lib/hr/empBranchWorkSchedule';
import { getCairoBusinessDate } from '@/lib/businessDate';
import { requireMasterDataTenantId } from '@/platform/masterData/tenantScope';

export const runtime = 'nodejs';

const DAY_NAMES_AR = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

/**
 * GET /api/admin/employees/[id]/branch-schedule?from=YYYY-MM-DD
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireAdmin();
  if (!isAuthResult(auth)) return auth;

  try {
    const { id } = await ctx.params;
    const empId = Number(id);
    if (!Number.isFinite(empId)) {
      return NextResponse.json({ error: 'empId غير صالح' }, { status: 400 });
    }
    const tenantId = requireMasterDataTenantId(auth.tenantId, 'GET /api/admin/employees/[id]/branch-schedule');

    const from =
      new URL(req.url).searchParams.get('from') || getCairoBusinessDate();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || Number.isNaN(Date.parse(from+'T12:00:00Z')) || new Date(from+'T12:00:00Z').toISOString().slice(0,10)!==from) return NextResponse.json({error:'تاريخ غير صالح'},{status:400});
    const start = new Date(`${from}T12:00:00Z`);
    start.setUTCDate(start.getUTCDate() - start.getUTCDay());

    await ensureEmpBranchWorkScheduleTable();
    const db = await getPool();

    const empRes = await db
      .request()
      .input('empId', sql.Int, empId)
      .input('tenantId', sql.UniqueIdentifier, tenantId)
      .query(`
        SELECT EmpID, EmpName, ISNULL(isActive, 1) AS IsActive,
          CONVERT(VARCHAR(5), DefaultCheckInTime, 108) AS DefaultCheckInTime,
          CONVERT(VARCHAR(5), DefaultCheckOutTime, 108) AS DefaultCheckOutTime
        FROM dbo.TblEmp WHERE EmpID = @empId AND TenantId = @tenantId
      `);
    if (!empRes.recordset[0]) {
      return NextResponse.json({ error: 'الموظف غير موجود' }, { status: 404 });
    }

    const branches = await db
      .request()
      .input('empId', sql.Int, empId)
      .input('day', sql.Date, from)
      .input('tenantId', sql.UniqueIdentifier, tenantId)
      .query(`
        SELECT DISTINCT b.BranchID, b.BranchCode, b.BranchName, b.LifecycleStatus,
               b.IsActive, b.DefaultOpenTime, b.DefaultCloseTime,
               CAST(CASE WHEN a.ID IS NOT NULL THEN 1 ELSE 0 END AS bit) AS IsAssigned
        FROM dbo.TblBranch b
        LEFT JOIN dbo.TblEmpBranchAssignment a
          ON a.BranchID = b.BranchID
         AND a.EmpID = @empId
         AND a.IsActive = 1
         AND a.EffectiveFrom <= @day
         AND (a.EffectiveTo IS NULL OR a.EffectiveTo >= @day)
        WHERE (b.IsActive = 1 OR a.ID IS NOT NULL)
          AND b.BranchID IN (SELECT l.LegacyBranchId FROM dbo.Location l WHERE l.TenantId = @tenantId)
        ORDER BY b.BranchID
      `);

    const weekly = await readPermanentWeeklyBaseline({empId,tenantId,effectiveFrom:from},db);
    const days = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(start);
      d.setUTCDate(start.getUTCDate() + i);
      const date = d.toISOString().slice(0, 10);
      const global = await resolveEmployeeGlobalSchedule({
        empId,
        workDate: date,
        publicOnly: false,
      });
      const byBranch: Record<string, unknown> = {};
      for (const b of branches.recordset) {
        const match = global.branches.find((x) => x.branchId === Number(b.BranchID));
        byBranch[String(b.BranchCode)] = match
          ? {
              isWorking: true,
              startTime: match.startTime,
              endTime: match.endTime,
              overnight: match.endDayOffset === 1,
              source: match.source,
              canReceiveBookings: match.canReceiveBookings,
            }
          : { isWorking: false };
      }
      days.push({
        date,
        dayOfWeek: i,
        dayNameAr: DAY_NAMES_AR[i],
        branches: byBranch,
        globalResult: global.branches[0]
          ? {
              branchId: global.branches[0].branchId,
              branchCode: global.branches[0].branchCode,
              branchName: global.branches[0].branchName,
              startTime: global.branches[0].startTime,
              endTime: global.branches[0].endTime,
              overnight: global.branches[0].endDayOffset === 1,
            }
          : null,
        isGlobalDayOff: global.isGlobalDayOff,
        conflict: global.conflict,
      });
    }

    const fmtTime = (v: unknown) =>
      v == null ? null : typeof v === 'string' ? v.slice(0, 5) : v instanceof Date ? v.toISOString().slice(11,16) : null;

    const empRow = empRes.recordset[0];

    return NextResponse.json({
      ok: true,
      empId,
      employee: {
        empId,
        empName: String(empRow.EmpName),
        isActive: Boolean(empRow.IsActive),
        defaultCheckInTime: fmtTime(empRow.DefaultCheckInTime),
        defaultCheckOutTime: fmtTime(empRow.DefaultCheckOutTime),
      },
      weekStart: start.toISOString().slice(0, 10),
      weeklyEffectiveFrom:weekly.weeklyEffectiveFrom,
      weeklyDays:weekly.weeklyDays,
      weeklyRevision:weekly.weeklyRevision,
      assignedBranches: branches.recordset.map((b) => ({
        branchId: Number(b.BranchID),
        branchCode: String(b.BranchCode),
        branchName: String(b.BranchName),
        lifecycleStatus: String(b.LifecycleStatus),
        isActive: Boolean(b.IsActive),
        isAssigned: Boolean(b.IsAssigned),
        defaultOpenTime: fmtTime(b.DefaultOpenTime),
        defaultCloseTime: fmtTime(b.DefaultCloseTime),
      })),
      hasActiveAssignment: branches.recordset.some((b) => Boolean(b.IsAssigned)),
      days,
    });
  } catch (err) {
    console.error('[branch-schedule GET]', err);
    return NextResponse.json({ error: 'فشل تحميل الجدول' }, { status: 500 });
  }
}

/**
 * PUT — Phase 1R global days[] or Phase 1Q single-branch cells[].
 */
export async function PUT(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireAdmin();
  if (!isAuthResult(auth)) return auth;

  try {
    const { id } = await ctx.params;
    const empId = Number(id);
    const body = await req.json();

    if (!Number.isFinite(empId)) {
      return NextResponse.json({ error: 'empId غير صالح' }, { status: 400 });
    }

    if (Array.isArray(body.days)) {
      const tenantId = requireMasterDataTenantId(auth.tenantId, 'PUT /api/admin/employees/[id]/branch-schedule');
      const result = await saveEmployeeGlobalWeeklySchedulePatch({
        empId,tenantId,
        weeklyRevision:body.weeklyRevision,
        changedDayOfWeeks:body.changedDayOfWeeks,
        effectiveFrom: String(body.effectiveFrom || ''),
        days: body.days,
        reason: body.reason,
        actorUserId: auth.userId,
      });
      return NextResponse.json({ ok: true, ...result });
    }

    const branchId = Number(body.branchId);
    const effectiveFrom = String(body.effectiveFrom || '');
    const cells = Array.isArray(body.cells) ? body.cells : [];

    if (!Number.isFinite(branchId) || !effectiveFrom || !cells.length) {
      return NextResponse.json({ error: 'معاملات ناقصة' }, { status: 400 });
    }

    const result = await saveEmployeeBranchWeeklySchedule({
      empId,
      branchId,
      effectiveFrom,
      effectiveTo: body.effectiveTo ?? null,
      cells,
      actorUserId: auth.userId,
      skipPayrollCheck: body.skipPayrollCheck === true,
    });

    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof SchedulePolicyError) {
      return NextResponse.json(
        { ok: false, code: err.code, error: err.message, details: err.details },
        { status: err.status },
      );
    }
    console.error('[branch-schedule PUT]', err);
    return NextResponse.json({ error: 'فشل حفظ الجدول' }, { status: 500 });
  }
}
