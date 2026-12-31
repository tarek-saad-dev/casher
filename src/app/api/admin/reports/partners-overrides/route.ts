import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/session';
import { canAccessPath } from '@/lib/permissions-server';
import { parseMonthYearParams, validateMonthYear } from '@/lib/reportMonthUtils';
import { getPool } from '@/lib/db';
import {
  getPartnersMonthKey,
  normalizeEmployeeOverride,
  normalizeFieldAdjust,
  PARTNERS_OVERRIDE_PRESET_EMPLOYEES,
  type EmployeeMonthlyOverride,
} from '@/lib/reports/partnersEmployeeOverrides';
import { PartnersOverridesConflictError, partnersOverridesRevision, savePartnersEmployeeOverridesForMonth, loadPartnersEmployeeOverridesForBranch, getOverridesForMonth } from '@/lib/reports/partnersEmployeeOverridesStore';
import { isActiveBranchContext, requireActiveBranchContext } from '@/lib/branch';
import { buildPartnersEmployeeControlSheet } from '@/lib/services/partnersReportService';

const OVERRIDES_PAGE_PATH = '/admin/reports/partners-overrides';

async function requireOverridesAccess() {
  const session = await getSession();
  if (!session) {
    return { error: NextResponse.json({ error: 'غير مصرح — يرجى تسجيل الدخول' }, { status: 401 }) };
  }

  const allowed = await canAccessPath(
    session.UserID,
    session.UserName,
    session.UserLevel,
    OVERRIDES_PAGE_PATH
  );
  if (!allowed) {
    return {
      error: NextResponse.json(
        { error: 'غير مصرح — لا تملك صلاحية تعديل الحسابات الخاصة' },
        { status: 403 }
      ),
    };
  }

  const branch = await requireActiveBranchContext();
  if (!isActiveBranchContext(branch)) {
    return { error: branch };
  }

  return { session, branch };
}

async function loadEmployeeCatalog(): Promise<Array<{ employeeId: number; employeeName: string }>> {
  const db = await getPool();
  const result = await db.request().query(`
    SELECT EmpID, ISNULL(EmpName, N'غير محدد') AS EmpName
    FROM dbo.TblEmp
    ORDER BY EmpName
  `);

  return (result.recordset as { EmpID: number; EmpName: string }[]).map((row) => ({
    employeeId: row.EmpID,
    employeeName: row.EmpName,
  }));
}

function overrideForSave(entry: Record<string, unknown>): EmployeeMonthlyOverride | null {
  // A static rule remains intentional even when it equals today's live amount.
  return normalizeEmployeeOverride({
    ...entry,
    actualRevenue: entry.actualRevenue ?? entry.shopRevenue,
  });
}

/**
 * GET /api/admin/reports/partners-overrides?year=2026&month=6
 */
export async function GET(req: NextRequest) {
  try {
    const access = await requireOverridesAccess();
    if (access.error) return access.error;

    const url = new URL(req.url);
    const { year, month } = parseMonthYearParams(
      url.searchParams.get('year'),
      url.searchParams.get('month')
    );

    const validationError = validateMonthYear(year, month);
    if (validationError) {
      return NextResponse.json({ error: validationError }, { status: 400 });
    }

    const monthKey = getPartnersMonthKey(year, month);
    const [sheet, catalog] = await Promise.all([
      buildPartnersEmployeeControlSheet(year, month, access.branch.branchId),
      loadEmployeeCatalog(),
    ]);

    return NextResponse.json({
      year,
      month,
      monthKey,
      branchId: sheet.branchId,
      branchCode: sheet.branchCode,
      branchName: sheet.branchName,
      employees: sheet.employees,
      revision: sheet.overridesRevision,
      // Inventory is only available from the canonical CUT branch control sheet; never
      // pass it across a different signed tenant/branch if the read binding drifts.
      ...(sheet.branchId === access.branch.branchId && sheet.branchCode === access.branch.branchCode &&
          !!access.branch.tenantId && access.branch.tenantId.toLowerCase() === process.env.CUT_CLUB_AUTH_TENANT_ID?.toLowerCase() &&
          sheet.storedOverridePeriods !== undefined ? { storedOverridePeriods: sheet.storedOverridePeriods } : {}),
      presetEmployees: PARTNERS_OVERRIDE_PRESET_EMPLOYEES,
      catalog,
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/admin/reports/partners-overrides] GET error:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

/**
 * PUT /api/admin/reports/partners-overrides
 * Body: { year, month, entries: [{ employeeId, actualRevenue?, salaryAndTarget?, advanceExcess?, note? }] }
 * Field values may be a number (legacy static) or { mode, value }.
 */
export async function PUT(req: NextRequest) {
  try {
    const access = await requireOverridesAccess();
    if (access.error) return access.error;

    const body = await req.json();
    const year = Number(body.year);
    const month = Number(body.month);
    const validationError = validateMonthYear(year, month);
    if (validationError) {
      return NextResponse.json({ error: validationError }, { status: 400 });
    }

    if (!Array.isArray(body.entries)) {
      return NextResponse.json({ error: 'صيغة البيانات غير صحيحة' }, { status: 400 });
    }

    const bodyBranchId =
      body.branchId === undefined || body.branchId === null
        ? access.branch.branchId
        : Number(body.branchId);
    if (bodyBranchId !== access.branch.branchId || typeof body.revision !== 'string') {
      return NextResponse.json({ error: 'الفرع أو نسخة التعديلات اتغيرت — حدّث الصفحة قبل الحفظ' }, { status: 409 });
    }
    const monthKey = getPartnersMonthKey(year, month);

    const monthOverrides: Record<number, EmployeeMonthlyOverride> = {};

    const seenEmployees = new Set<number>();
    for (const entry of body.entries) {
      const employeeId = Number(entry?.employeeId);
      if (!entry || !Number.isSafeInteger(employeeId) || employeeId <= 0 || seenEmployees.has(employeeId)) {
        return NextResponse.json({ error: 'بيانات الموظف غير صحيحة — لم يتم حفظ أي تعديل' }, { status: 400 });
      }
      seenEmployees.add(employeeId);
      const fields = [entry.actualRevenue ?? entry.shopRevenue, entry.salaryAndTarget, entry.advanceExcess];
      if (fields.some(raw => raw != null && !(raw?.mode === 'live' || (typeof raw === 'number' && Number.isFinite(raw)) || (typeof raw?.value === 'number' && normalizeFieldAdjust(raw))))) {
        return NextResponse.json({ error: 'قيمة التعديل غير صحيحة — لم يتم حفظ أي تعديل' }, { status: 400 });
      }
      const saved = overrideForSave(entry);
      if (saved) monthOverrides[employeeId] = saved;
    }

    const dryRun = body.dryRun === true || body.dryRun === 'true';
    if (dryRun) {
      // Same validation as the save, and the same revision guard, but nothing is written: the caller
      // gets the overrides as they stand and the ones it would save.
      const current = await loadPartnersEmployeeOverridesForBranch(
        access.branch.branchId,
        access.branch.branchCode
      );
      if (partnersOverridesRevision(current, monthKey) !== body.revision) {
        return NextResponse.json(
          { error: 'النسخة اتغيرت — حدّث قبل الحفظ', code: 'REVISION_MISMATCH' },
          { status: 409 }
        );
      }
      return NextResponse.json(
        {
          ok: true,
          dryRun: true,
          year,
          month,
          monthKey,
          branchId: access.branch.branchId,
          branchCode: access.branch.branchCode,
          before: getOverridesForMonth(current, monthKey),
          after: monthOverrides,
          revision: body.revision,
        },
        { headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    const committed = await savePartnersEmployeeOverridesForMonth(
      monthKey,
      monthOverrides,
      access.branch.branchId,
      access.branch.branchCode,
      body.revision
    );

    const refreshed = await buildPartnersEmployeeControlSheet(year, month, access.branch.branchId);
    if (refreshed.overridesRevision !== partnersOverridesRevision(committed, monthKey)) {
      throw new PartnersOverridesConflictError();
    }

    return NextResponse.json({
      success: true,
      year,
      month,
      monthKey,
      branchId: refreshed.branchId,
      branchCode: refreshed.branchCode,
      branchName: refreshed.branchName,
      employees: refreshed.employees,
      revision: refreshed.overridesRevision,
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err: unknown) {
    if (err instanceof PartnersOverridesConflictError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/admin/reports/partners-overrides] PUT error:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
