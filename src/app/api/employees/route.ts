import { NextRequest, NextResponse } from 'next/server';
import { getPool, sql } from '@/lib/db';
import { getCairoBusinessDate } from '@/lib/businessDate';
import {
  usesHrModelPayload,
  validateEmployeeHrPayload,
  mapNormalizedToDbColumns,
  enrichEmployeeRow,
  normalizeEmploymentType,
  normalizePayrollMethod,
  isFreelanceMonthlyBlocked,
  type EmployeeHrPayload,
  type NormalizedHrFields,
} from '@/lib/hr/employee-hr-model';
import { buildScheduleRows } from '@/lib/hr/employee-hr-schedule';
import {
  EMPLOYEE_LIST_SELECT,
  buildHrInsertQuery,
  ensureScheduleTable,
  upsertEmployeeSchedule,
} from '@/lib/hr/employee-hr-db';
import { ensureEmployeeAdvanceMapping } from '@/lib/hr/employee-hr-advance';
import { requireMasterDataTenantId } from '@/platform/masterData/tenantScope';
import { getEmployeesTargetSummaryBatch } from '@/lib/payroll/employee-target';
import { ensureTblEmpImageUrlColumn } from '@/lib/migrations/ensureEmployeeImageUrl';
import { ensureTblEmpArchivedColumn } from '@/lib/migrations/ensureEmployeeArchived';
import { ensureTblEmpNameEnColumn, normalizeEmpNameEn } from '@/lib/migrations/ensureEmployeeNameEn';
import {
  ensureTblEmpDisplaySortOrderColumn,
  normalizeDisplaySortOrder,
} from '@/lib/migrations/ensureEmployeeDisplaySortOrder';
import { normalizeEmployeeImageUrlInput } from '@/lib/hr/employeeImageUrl';
import { invalidatePublicBookingBarbersCache } from '@/lib/booking/publicBookingBarbers';
import {
  loadActiveBranchPayrollRatesByEmpIds,
  overlayEmployeeRowWithBranchPlanRates,
  syncHrRatesToActiveBranchPlans,
  type BranchPayrollPayType,
} from '@/lib/payroll/branchPayrollPlan';
import { requireTenantSession, requirePageAccess, isAuthResult } from '@/lib/api-auth';

// GET /api/employees — list employees with finance mapping
// Query params: ?inactive=true to get inactive employees
export async function GET(req: NextRequest) {
  const tenantSession = await requireTenantSession();
  if (tenantSession instanceof NextResponse) return tenantSession;
  try {
    const { searchParams } = new URL(req.url);
    const showInactive = searchParams.get('inactive') === 'true';

    const db = await getPool();
    const hasArchived = await ensureTblEmpArchivedColumn(db);
    if (!hasArchived) {
      return NextResponse.json({ error: 'تعذر تجهيز أرشفة الموظفين' }, { status: 500 });
    }
    const hasSort = await ensureTblEmpDisplaySortOrderColumn(db);
    const orderBy = hasSort
      ? 'ISNULL(e.DisplaySortOrder, 999), e.EmpName'
      : 'e.EmpName';
    const tenantId = requireMasterDataTenantId(tenantSession.TenantId, 'GET /api/employees');
    const result = await db.request().input('tenantId', sql.UniqueIdentifier, tenantId).query(`
      ${EMPLOYEE_LIST_SELECT}
        AND ISNULL(e.isActive, 1) = ${showInactive ? '0' : '1'}
        AND ISNULL(e.IsArchived, 0) = 0
      ORDER BY ${orderBy}
    `);

    let targetSummary = new Map<
      number,
      {
        hasTargetPlan: boolean;
        targetEnabled: boolean | null;
        targetTierCount: number | null;
        targetFirstDailyStart: number | null;
        targetFirstRatePercent: number | null;
        targetEffectiveFrom: string | null;
      }
    >();
    try {
      targetSummary = await getEmployeesTargetSummaryBatch(getCairoBusinessDate(), tenantId);
    } catch (summaryErr: unknown) {
      console.warn(
        '[api/employees] target summary skipped:',
        summaryErr instanceof Error ? summaryErr.message : summaryErr,
      );
    }

    const empIds = result.recordset.map((row: Record<string, unknown>) =>
      Number(row.EmpID),
    );
    const planRates = await loadActiveBranchPayrollRatesByEmpIds(empIds);

    const rows = result.recordset.map((row: Record<string, unknown>) => {
      const empId = Number(row.EmpID);
      const enriched = enrichEmployeeRow(
        overlayEmployeeRowWithBranchPlanRates(row, planRates.get(empId)),
      );
      const summary = targetSummary.get(empId);
      return {
        ...enriched,
        hasTargetPlan: summary?.hasTargetPlan ?? false,
        targetEnabled: summary?.targetEnabled ?? null,
        targetTierCount: summary?.targetTierCount ?? null,
        targetFirstDailyStart: summary?.targetFirstDailyStart ?? null,
        targetFirstRatePercent: summary?.targetFirstRatePercent ?? null,
        targetEffectiveFrom: summary?.targetEffectiveFrom ?? null,
      };
    });
    return NextResponse.json(rows);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/employees] GET error:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// POST /api/employees
// Legacy: { empName, isActive? }
// HR model: optional full payload with employmentType, payrollMethod, scheduleConfig, etc.
export async function POST(req: NextRequest) {
  try {
    const session = await requirePageAccess('/admin/hr');
    if (!isAuthResult(session)) return session;

    const body = (await req.json()) as EmployeeHrPayload & {
      imageUrl?: string | null;
      empNameEn?: string | null;
      displaySortOrder?: number | null;
    };
    const isHrPayload = usesHrModelPayload(body);

    const validation = validateEmployeeHrPayload(body, {
      mode: 'create',
      isHrPayload,
    });

    if (!validation.ok) {
      return NextResponse.json({ error: validation.errors[0] }, { status: 400 });
    }

    let imageUrlValue: string | null | undefined;
    if (body.imageUrl !== undefined) {
      const normalized = normalizeEmployeeImageUrlInput(body.imageUrl);
      if (!normalized.ok) {
        return NextResponse.json({ error: normalized.error }, { status: 400 });
      }
      imageUrlValue = normalized.value;
    }

    let empNameEnValue: string | null | undefined;
    if (body.empNameEn !== undefined) {
      empNameEnValue = normalizeEmpNameEn(body.empNameEn);
    }

    let displaySortOrderValue: number | undefined;
    if (body.displaySortOrder !== undefined) {
      const normalized = normalizeDisplaySortOrder(body.displaySortOrder);
      if (!normalized.ok) {
        return NextResponse.json({ error: normalized.error }, { status: 400 });
      }
      displaySortOrderValue = normalized.value;
    }

    const name = String(body.empName).trim();
    const isActive = body.isActive !== false;
    const tenantId = requireMasterDataTenantId(session.tenantId, 'POST /api/employees');

    const db = await getPool();
    const transaction = new sql.Transaction(db);
    await transaction.begin();

    try {
      let newEmp: { EmpID: number; EmpName: string; isActive: boolean };

      if (isHrPayload && validation.normalized) {
        const dbCols = mapNormalizedToDbColumns(validation.normalized);
        const { sql: insertSql, bind } = buildHrInsertQuery(tenantId, name, isActive, dbCols);
        const insertReq = new sql.Request(transaction);
        bind(insertReq);
        const empRes = await insertReq.query(insertSql);
        newEmp = empRes.recordset[0];

        if (validation.normalized.scheduleConfig) {
          await ensureScheduleTable(db);
          const scheduleRows = buildScheduleRows(
            validation.normalized.employmentType,
            validation.normalized.dayOffPolicy,
            validation.normalized.scheduleConfig,
            validation.normalized.defaultStartTime,
            validation.normalized.defaultEndTime,
          );
          await upsertEmployeeSchedule(transaction, newEmp.EmpID, scheduleRows);
        }
      } else {
        const empRes = await new sql.Request(transaction)
          .input('tenantId', sql.UniqueIdentifier, tenantId)
          .input('empName', sql.NVarChar(200), name)
          .input('isActive', sql.Bit, isActive ? 1 : 0)
          .query(`
            INSERT INTO dbo.TblEmp (TenantId, EmpName, isActive)
            VALUES (@tenantId, @empName, @isActive);

            SELECT EmpID, EmpName, isActive
            FROM dbo.TblEmp
            WHERE EmpID = SCOPE_IDENTITY();
          `);
        newEmp = empRes.recordset[0];
      }

      const newEmpID = newEmp.EmpID;
      console.log(`[api/employees] Inserted EmpID=${newEmpID}  EmpName=${name}`);

      if (imageUrlValue !== undefined) {
        const hasCol = await ensureTblEmpImageUrlColumn(db);
        if (!hasCol) {
          throw new Error('عمود ImageUrl غير متوفر — شغّل /api/admin/migrate-employee-image-url');
        }
        await new sql.Request(transaction)
          .input('empId', sql.Int, newEmpID)
          .input('imageUrl', sql.NVarChar(1000), imageUrlValue)
          .input('tenantId', sql.UniqueIdentifier, tenantId)
          .query(`UPDATE dbo.TblEmp SET ImageUrl = @imageUrl WHERE EmpID = @empId AND TenantId = @tenantId`);
      }

      if (empNameEnValue !== undefined) {
        const hasCol = await ensureTblEmpNameEnColumn(db);
        if (!hasCol) {
          throw new Error('عمود EmpNameEn غير متوفر — شغّل /api/admin/migrate-employee-name-en');
        }
        await new sql.Request(transaction)
          .input('empId', sql.Int, newEmpID)
          .input('empNameEn', sql.NVarChar(200), empNameEnValue)
          .input('tenantId', sql.UniqueIdentifier, tenantId)
          .query(`UPDATE dbo.TblEmp SET EmpNameEn = @empNameEn WHERE EmpID = @empId AND TenantId = @tenantId`);
      }

      if (displaySortOrderValue !== undefined) {
        const hasCol = await ensureTblEmpDisplaySortOrderColumn(db);
        if (!hasCol) {
          throw new Error(
            'عمود DisplaySortOrder غير متوفر — شغّل /api/admin/migrate-employee-display-sort-order',
          );
        }
        await new sql.Request(transaction)
          .input('empId', sql.Int, newEmpID)
          .input('displaySortOrder', sql.Int, displaySortOrderValue)
          .input('tenantId', sql.UniqueIdentifier, tenantId)
          .query(
            `UPDATE dbo.TblEmp SET DisplaySortOrder = @displaySortOrder WHERE EmpID = @empId AND TenantId = @tenantId`,
          );
      }

      const { expINID, catName } = await ensureEmployeeAdvanceMapping(
        transaction,
        tenantId,
        newEmpID,
        name,
      );

      await transaction.commit();

      if (
        imageUrlValue ||
        empNameEnValue ||
        displaySortOrderValue !== undefined
      ) {
        invalidatePublicBookingBarbersCache();
      }

      return NextResponse.json(
        {
          EmpID: newEmpID,
          EmpName: newEmp.EmpName,
          EmpNameEn: empNameEnValue ?? null,
          isActive: newEmp.isActive,
          ImageUrl: imageUrlValue ?? null,
          DisplaySortOrder: displaySortOrderValue ?? 999,
          AdvanceExpINID: expINID,
          AdvanceCatName: catName,
          ...(isHrPayload && validation.normalized
            ? {
                EmploymentType: validation.normalized.employmentType,
                PayrollMethod: validation.normalized.payrollMethod,
                DayOffPolicy: validation.normalized.dayOffPolicy,
              }
            : {}),
        },
        { status: 201 },
      );
    } catch (innerErr) {
      await transaction.rollback();
      throw innerErr;
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/employees] POST error:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export { type EmployeeHrPayload, type NormalizedHrFields };
