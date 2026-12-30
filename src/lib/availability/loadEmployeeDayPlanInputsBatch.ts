/**
 * Phase 2 / 2.5 / 3A — Shared batch inputs for resolveEmployeeDayPlan.
 *
 * Phase 3A adds dailyAdjustmentsMap (active TblEmpDailyAdjustment rows).
 *
 * Transaction path: Sequential reads on the TX connection (mssql one-request rule).
 * DDL exception: ensureEmpBranchWorkScheduleTable (inside loadWorkingWindowsBatch)
 * and ensureDailyAdjustmentTables stay on the pool — never inside SERIALIZABLE booking TX.
 */

import type { Transaction } from 'mssql';
import { getPool, sql } from '@/lib/db';
import type { ScheduleOverride } from '@/lib/scheduleOverrides';
import { loadBookingOverridesForDate } from '@/lib/hr/attendance-shift-schedule-sync';
import {
  loadFreelanceBookingUnlocks,
  type FreelanceUnlockWindow,
} from '@/lib/hr/freelanceBookingUnlock';
import {
  loadWorkingWindowsBatch,
  type WorkingWindowRow,
} from '@/lib/availability/loadWorkingWindowsBatch';
import { getGlobalTimingDefaults } from '@/lib/publicBookingHelpers';
import { SALON_TZ } from '@/lib/businessDate';
import { loadDailyAdjustmentsBatch } from '@/lib/availability/loadDailyAdjustmentsBatch';
import {readInstalledLegacyDayOffSchema} from '@/lib/availability/installedLegacyDayOffSchema';
import type { EmployeeDailyAdjustment } from '@/lib/availability/dailyAdjustments';
import {
  branchDayHoursEnabled,
  type BranchDayHours,
} from '@/lib/availability/branchDayHours';

export type DayPlanAttendanceState = {
  status: string | null;
  checkInTime: string | null;
  checkOutTime: string | null;
};

export type EmployeeDayPlanBatchInputs = {
  windowsMap: Map<number, WorkingWindowRow>;
  overridesMap: Map<number, ScheduleOverride[]>;
  freelanceUnlocks: Map<number, FreelanceUnlockWindow>;
  attendanceMap: Map<number, DayPlanAttendanceState>;
  dayOffEmpIds: Set<number>;
  absentEmpIds: Set<number>;
  timezone: string;
  /** Phase 3A — active daily adjustments by empId. */
  dailyAdjustmentsMap: Map<number, EmployeeDailyAdjustment[]>;
  /**
   * Branch hours for this one date (TblBranchExceptionalHours), when
   * BRANCH_DAY_HOURS_ENABLED=true and a branch is given. null = normal day.
   */
  branchDayHours?: BranchDayHours | null;
};

function normalizeEmpIds(empIds: number[]): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (const raw of empIds) {
    const id = Number(raw);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

type DbLike = Awaited<ReturnType<typeof getPool>> | Transaction;

function asDb(db: DbLike): Awaited<ReturnType<typeof getPool>> {
  return db as Awaited<ReturnType<typeof getPool>>;
}

async function loadAttendanceAndAbsentBatch(
  db: Awaited<ReturnType<typeof getPool>>,
  empIds: number[],
  businessDate: string,
  installedSchemaOnly=false,
): Promise<{
  attendanceMap: Map<number, DayPlanAttendanceState>;
  absentEmpIds: Set<number>;
}> {
  const attendanceMap = new Map<number, DayPlanAttendanceState>();
  const absentEmpIds = new Set<number>();
  if (!empIds.length) return { attendanceMap, absentEmpIds };

  try {
    const res = await db
      .request()
      .input('workDate', sql.Date, businessDate)
      .query(`
        SELECT EmpID, Status,
          CASE WHEN CheckInTime IS NOT NULL THEN LEFT(CONVERT(VARCHAR(8), CheckInTime, 108), 5) ELSE NULL END AS CheckInTime,
          CASE WHEN CheckOutTime IS NOT NULL THEN LEFT(CONVERT(VARCHAR(8), CheckOutTime, 108), 5) ELSE NULL END AS CheckOutTime
        FROM dbo.TblEmpAttendance
        WHERE WorkDate = @workDate AND EmpID IN (${empIds.join(',')})
      `);
    for (const row of res.recordset) {
      const empId = Number(row.EmpID);
      if(installedSchemaOnly && (attendanceMap.has(empId)||!['present','late','earlyleave','absent','dayoff','excused'].includes(String(row.Status??'').trim().toLowerCase())))throw Error('SCHEDULE_SCHEMA_UNPROVEN');
      attendanceMap.set(empId, {
        status: row.Status ?? null,
        checkInTime: row.CheckInTime ?? null,
        checkOutTime: row.CheckOutTime ?? null,
      });
      if (String(row.Status ?? '') === 'Absent') {
        absentEmpIds.add(empId);
      }
    }
  } catch(err) {
    if(installedSchemaOnly)throw err;
    /* optional table */
  }
  return { attendanceMap, absentEmpIds };
}

async function loadDayOffEmpIdsBatch(
  db: Awaited<ReturnType<typeof getPool>>,
  empIds: number[],
  businessDate: string,
  installedSchemaOnly=false,
): Promise<Set<number>> {
  const dayOffEmpIds = new Set<number>();
  if (!empIds.length) return dayOffEmpIds;
  if(installedSchemaOnly && await readInstalledLegacyDayOffSchema(db)==='absent')return dayOffEmpIds;
  try {
    const res = await db
      .request()
      .input('offDate', sql.Date, businessDate)
      .query(`
        SELECT EmpID FROM dbo.TblEmpDayOff
        WHERE OffDate = @offDate AND IsDeleted = 0 AND EmpID IN (${empIds.join(',')})
      `);
    for (const row of res.recordset) {
      dayOffEmpIds.add(Number(row.EmpID));
    }
  } catch(err) {
    if(installedSchemaOnly)throw err;
    /* optional table */
  }
  return dayOffEmpIds;
}

/**
 * Read one date's branch hours without creating the table: production only has
 * it once its migration is applied. Missing table or row = normal day.
 */
async function loadBranchDayHours(
  db: Awaited<ReturnType<typeof getPool>>,
  branchId: number | null,
  businessDate: string,
  installedSchemaOnly=false,
): Promise<BranchDayHours | null> {
  if (branchId == null || !branchDayHoursEnabled()) return null;
  try {
    if(installedSchemaOnly){const r=await db.request().query("SELECT OBJECT_ID(N'dbo.TblBranchExceptionalHours',N'U') AS ObjectId");if(!r.recordset[0]?.ObjectId)throw Error('SCHEDULE_SCHEMA_UNPROVEN');}
    const res = await db
      .request()
      .input('branchId', sql.Int, branchId)
      .input('day', sql.Date, businessDate)
      .query(`
        IF OBJECT_ID(N'dbo.TblBranchExceptionalHours', N'U') IS NOT NULL
          SELECT TOP 1 IsClosed,
            LEFT(CONVERT(VARCHAR(8), OpenTime, 108), 5) AS OpenTime,
            LEFT(CONVERT(VARCHAR(8), CloseTime, 108), 5) AS CloseTime,
            EndDayOffset
          FROM dbo.TblBranchExceptionalHours
          WHERE BranchID = @branchId AND BusinessDate = @day
            AND IsActive = 1 AND CancelledAt IS NULL
          ORDER BY ExceptionID DESC
      `);
    const row = res.recordset?.[0];
    if (!row) return null;
    return {
      isClosed: Boolean(row.IsClosed),
      openTime: row.OpenTime ?? null,
      closeTime: row.CloseTime ?? null,
      endDayOffset: Number(row.EndDayOffset) === 1 ? 1 : 0,
    };
  } catch(err) {
    if(installedSchemaOnly)throw err;
    return null;
  }
}

/** Scope-only read admission: the effective day plan must use the same
 * installed timing as the canonical CUT branch, not the first settings row
 * of another tenant. Hard OFF retains the legacy timing path byte-for-byte. */
async function readCutScopedDayPlanTimezone(db:DbLike,branchId:number|null):Promise<string|null>{
  const {cutScopedClaimsModeConfigured}=await import('@/lib/booking/claims/cutScopedClaimsPolicy');
  if(!cutScopedClaimsModeConfigured()||branchId===null||![1,3].includes(branchId))return null;
  const tenant=(process.env.CUT_CLUB_AUTH_TENANT_ID??'').toLowerCase();
  const pair=await db.request().query<{BranchID:number;BranchCode:string;TenantId:string}>(`
    SELECT b.BranchID,b.BranchCode,l.TenantId FROM dbo.TblBranch b WITH(HOLDLOCK)
    JOIN dbo.Location l WITH(HOLDLOCK) ON l.LegacyBranchId=b.BranchID AND l.Status=N'active'
    WHERE b.BranchID IN(1,3) AND b.IsActive=1 ORDER BY b.BranchID`);
  const rows=pair.recordset;
  if(rows.length!==2||rows[0].BranchID!==1||rows[0].BranchCode.toUpperCase()!=='GLEEM'||
    rows[1].BranchID!==3||rows[1].BranchCode.toUpperCase()!=='CAMP_CAESAR'||
    rows.some((row:{TenantId:string})=>String(row.TenantId).toLowerCase()!==tenant))throw Error('SCOPED_DAY_PLAN_TIMING_UNPROVEN');
  const settings=await db.request().input('branch',sql.Int,branchId).query<{Timezone:string}>(`
    SELECT Timezone FROM dbo.QueueBookingSettings WITH(HOLDLOCK) WHERE BranchID=@branch`);
  if(settings.recordset.length!==1||settings.recordset[0]?.Timezone!=='Africa/Cairo')throw Error('SCOPED_DAY_PLAN_TIMING_UNPROVEN');
  return settings.recordset[0].Timezone;
}

export async function loadEmployeeDayPlanInputsBatch(args: {
  branchId?: number | null;
  empIds: number[];
  businessDate: string;
  transaction?: Transaction;
  installedSchemaOnly?: boolean;
}): Promise<EmployeeDayPlanBatchInputs> {
  const empIds = normalizeEmpIds(args.empIds);
  const branchId = args.branchId ?? null;
  const businessDate = args.businessDate;
  const dayOfWeek = new Date(`${businessDate}T12:00:00Z`).getDay();
  const transaction = args.transaction;
  const onTx = !!transaction;
  const strict=!!args.installedSchemaOnly;
  if(strict&&!onTx)throw Error('SCHEDULE_SCHEMA_UNPROVEN');
  const db = asDb(transaction ?? (await getPool()));
  const scopedTimezone=await readCutScopedDayPlanTimezone(db,branchId);

  const emptyWindows = new Map<number, WorkingWindowRow>();
  const emptyOverrides = new Map<number, ScheduleOverride[]>();
  const emptyAdj = new Map<number, EmployeeDailyAdjustment[]>();

  if (onTx) {
    const windowsMap = empIds.length
      ? await loadWorkingWindowsBatch(db, empIds, dayOfWeek, {
          branchId: branchId ?? undefined,
          workDate: businessDate,installedSchemaOnly:strict,
        })
      : emptyWindows;
    const overridesMap = empIds.length
      ? await loadBookingOverridesForDate(db, empIds, businessDate,strict)
      : emptyOverrides;
    const freelanceUnlocks = await loadFreelanceBookingUnlocks(empIds, businessDate, {
      transaction,installedSchemaOnly:strict,
    });
    const attendanceBundle = await loadAttendanceAndAbsentBatch(db, empIds, businessDate,strict);
    const dayOffEmpIds = await loadDayOffEmpIdsBatch(db, empIds, businessDate,strict);
    const settings = scopedTimezone?{timezone:scopedTimezone}:await getGlobalTimingDefaults({ transaction,installedSchemaOnly:strict,strictBranchId:branchId??undefined });
    const timezone = settings.timezone || SALON_TZ;
    const dailyAdjustmentsMap = await loadDailyAdjustmentsBatch({
      branchId,
      empIds,
      businessDate,
      transaction,
      timezone,installedSchemaOnly:strict,
    });

    return {
      windowsMap,
      overridesMap,
      freelanceUnlocks,
      attendanceMap: attendanceBundle.attendanceMap,
      dayOffEmpIds,
      absentEmpIds: attendanceBundle.absentEmpIds,
      timezone,
      dailyAdjustmentsMap,
      branchDayHours: await loadBranchDayHours(db, branchId, businessDate,strict),
    };
  }

  const [
    windowsMap,
    overridesMap,
    freelanceUnlocks,
    attendanceBundle,
    dayOffEmpIds,
    settings,
  ] = await Promise.all([
    empIds.length
      ? loadWorkingWindowsBatch(db, empIds, dayOfWeek, {
          branchId: branchId ?? undefined,
          workDate: businessDate,
        })
      : Promise.resolve(emptyWindows),
    empIds.length
      ? loadBookingOverridesForDate(db, empIds, businessDate)
      : Promise.resolve(emptyOverrides),
    loadFreelanceBookingUnlocks(empIds, businessDate),
    loadAttendanceAndAbsentBatch(db, empIds, businessDate),
    loadDayOffEmpIdsBatch(db, empIds, businessDate),
    scopedTimezone?Promise.resolve({timezone:scopedTimezone}):getGlobalTimingDefaults(),
  ]);

  const timezone = settings.timezone || SALON_TZ;
  const [dailyAdjustmentsMap, branchDayHours] = await Promise.all([
    loadDailyAdjustmentsBatch({
      branchId,
      empIds,
      businessDate,
      timezone,
    }),
    loadBranchDayHours(db, branchId, businessDate),
  ]);

  return {
    windowsMap,
    overridesMap,
    freelanceUnlocks,
    attendanceMap: attendanceBundle.attendanceMap,
    dayOffEmpIds,
    absentEmpIds: attendanceBundle.absentEmpIds,
    timezone,
    dailyAdjustmentsMap: dailyAdjustmentsMap.size ? dailyAdjustmentsMap : emptyAdj,
    branchDayHours,
  };
}
