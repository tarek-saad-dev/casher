/**
 * Operations drag-and-drop booking reschedule — server-side validation and commit.
 * Reuses evaluateBookingSlotAt + scheduleIntegrity transactional guard.
 */

import { sql, getPool } from '@/lib/db';
import {
  evaluateBookingSlotAt,
  BOOKING_SLOT_REASON_AR,
  type BookingSlotReasonCode,
} from '@/lib/bookingAvailabilityEngine';
import {
  createCairoDateTime,
  calculateEndTime,
  formatTimeArabic,
  normalizeBookingTimes,
  sqlTimeToHhmm,
  sqlDateToYyyyMmDd,
  SALON_TZ,
} from '@/lib/bookingDateTime';
import {
  assertEmployeeIntervalAvailable,
  acquireScheduleLocksSorted,
  getEmployeeBusyIntervals,
  ScheduleConflictError,
} from '@/lib/scheduleIntegrity';
import { findEarliestAvailableInterval } from '@/lib/scheduleIntervals';
import { slotBlockedByOverride } from '@/lib/scheduleOverrides';
import { salonDateTimeToMs, getGlobalTimingDefaults } from '@/lib/publicBookingHelpers';
import { getDefaultDuration } from '@/lib/queueEstimateEngine';
import { resolveEmployeeDayPlan } from '@/lib/availability/resolveEmployeeDayPlan';
import type { DayPlanWindow } from '@/lib/availability/resolveEmployeeDayPlan';
import {
  findWindowContainingInterval,
  normalizeEffectiveWindows,
  outerDisplayBounds,
} from '@/lib/availability/effectiveWindows';
import {
  validateEmployeeSupportsServices,
  buildUnsupportedServicesMessage,
  type UnsupportedService,
} from '@/lib/employeeServiceEligibility';
import type { SchedulingPortHooks } from '@/apps/booking/internal/schedulingPortAdapter';
import {
  bridgeAcquireEmpIntervalLock,
  bridgeAssertEmployeeFree,
  bridgePublishRescheduledEvent,
} from '@/lib/booking/schedulingPortLegacyBridge';

/** dbo.Bookings.Notes column limit (see db/migrations/queue-booking-system.sql) */
export const BOOKING_NOTES_MAX_LENGTH = 500;

/** Dev-only diagnostics for the booking-move flow. Enable with DEBUG_BOOKING_MOVE=1. */
const DEBUG_BOOKING_MOVE = process.env.DEBUG_BOOKING_MOVE === '1';

export const RESCHEDULABLE_BOOKING_STATUSES = new Set([
  'confirmed',
  'arrived',
  'queued',
]);

export interface LoadedBookingForReschedule {
  bookingId: number;
  bookingCode: string | null;
  clientId: number | null;
  clientName: string | null;
  assignedEmpId: number;
  empName: string | null;
  bookingDate: string;
  startTime: string;
  endTime: string | null;
  status: string;
  notes: string | null;
  durationMinutes: number;
  startAt: Date;
  endAt: Date;
  serviceIds: number[];
  /** Booking's branch when present — used for day-plan resolution. */
  branchId: number | null;
}

export interface BookingMoveValidationResult {
  valid: boolean;
  targetEmpId?: number;
  targetEmpName?: string;
  newStartAt?: string;
  newEndAt?: string;
  durationMinutes?: number;
  code?: string;
  message?: string;
  details?: {
    employeeId?: number;
    employeeName?: string;
    unsupportedServices?: UnsupportedService[];
  };
  conflict?: {
    type: 'booking' | 'queue' | 'break' | 'shift' | 'block';
    startAt?: string;
    endAt?: string;
    reference?: string;
  };
  nextAvailable?: {
    startAt: string;
    endAt: string;
  };
}

function msToHhmm(ms: number, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(ms));
  const h = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const m = parts.find((p) => p.type === 'minute')?.value ?? '00';
  return `${h}:${m}`;
}

function nextDate(dateStr: string): string {
  const d = new Date(`${dateStr}T12:00:00`);
  d.setDate(d.getDate() + 1);
  return d.toISOString().split('T')[0];
}

export function isBookingReschedulable(status: string): boolean {
  return RESCHEDULABLE_BOOKING_STATUSES.has(status.toLowerCase());
}

export async function loadBookingForReschedule(
  bookingId: number,
  scopedCanonical=false,
): Promise<LoadedBookingForReschedule | null> {
  const db = await getPool();

  const bkRes = await db.request()
    .input('id', sql.Int, bookingId)
    .query(`
      SELECT
        b.BookingID, b.BookingCode, b.ClientID, b.AssignedEmpID,
        b.BookingDate, b.StartTime, b.EndTime, b.Status, b.Notes,
        b.BranchID,${scopedCanonical?'b.PublicWorkDate,b.PublicDayOffset,b.AbsoluteStartUtc,b.AbsoluteEndUtc,':''}
        c.[Name] AS ClientName, e.EmpName
      FROM [dbo].[Bookings] b
      LEFT JOIN [dbo].[TblClient] c ON c.ClientID = b.ClientID
      LEFT JOIN [dbo].[TblEmp] e ON e.EmpID = b.AssignedEmpID
      WHERE b.BookingID = @id
    `);

  if (!bkRes.recordset.length) return null;

  const booking = bkRes.recordset[0];
  const svcRes = await db.request()
    .input('id', sql.Int, bookingId)
    .query(`
      SELECT ProID, DurationMinutes
      FROM [dbo].[BookingServices]
      WHERE BookingID = @id
      ORDER BY BookingServiceID
    `);

  const services = svcRes.recordset;
  if(scopedCanonical){
    const {readScopedCanonicalBookingInterval}=await import('@/lib/booking/arrivalDuration');
    const interval=readScopedCanonicalBookingInterval(booking);
    if(!interval||!services.length||services.some((s:{DurationMinutes:number|null})=>!Number.isSafeInteger(s.DurationMinutes)||Number(s.DurationMinutes)<=0)||services.reduce((sum:number,s:{DurationMinutes:number})=>sum+s.DurationMinutes,0)!==interval.durationMinutes)throw Error('SCOPED_CLAIMS_UNPROVEN');
    return {bookingId,bookingCode:booking.BookingCode??null,clientId:booking.ClientID??null,clientName:booking.ClientName??null,assignedEmpId:booking.AssignedEmpID,empName:booking.EmpName??null,
      bookingDate:sqlDateToYyyyMmDd(booking.PublicWorkDate),startTime:sqlTimeToHhmm(booking.StartTime),endTime:sqlTimeToHhmm(booking.EndTime),status:booking.Status,notes:booking.Notes??null,
      durationMinutes:interval.durationMinutes,startAt:new Date(interval.startMs),endAt:new Date(interval.endMs),serviceIds:services.map((s:{ProID:number})=>s.ProID).filter(Boolean),branchId:Number(booking.BranchID)};
  }
  const defaultDur = await getDefaultDuration(db);
  const totalDuration = services.reduce(
    (sum: number, s: { DurationMinutes: number | null }) =>
      sum + (s.DurationMinutes || defaultDur),
    0,
  ) || defaultDur;

  const bookingDate = sqlDateToYyyyMmDd(booking.BookingDate);
  const normalized = normalizeBookingTimes(
    bookingDate,
    booking.StartTime,
    booking.EndTime,
    totalDuration,
    bookingId,
  );

  return {
    bookingId,
    bookingCode: booking.BookingCode ?? null,
    clientId: booking.ClientID ?? null,
    clientName: booking.ClientName ?? null,
    assignedEmpId: booking.AssignedEmpID,
    empName: booking.EmpName ?? null,
    bookingDate,
    startTime: sqlTimeToHhmm(booking.StartTime),
    endTime: booking.EndTime ? sqlTimeToHhmm(booking.EndTime) : normalized.endTimeDisplay,
    status: booking.Status,
    notes: booking.Notes ?? null,
    durationMinutes: normalized.durationMinutes,
    startAt: new Date(normalized.startDateTimeCairo),
    endAt: new Date(normalized.endDateTimeCairo),
    serviceIds: services.map((s: { ProID: number }) => s.ProID).filter(Boolean),
    branchId:
      booking.BranchID != null && Number.isFinite(Number(booking.BranchID))
        ? Number(booking.BranchID)
        : null,
  };
}

/**
 * Canonical day-plan shift bounds (Phase 2).
 * Uses resolveEmployeeDayPlan — no local override apply / TblEmpWorkSchedule probe.
 */
async function getBarberShiftBounds(
  empId: number,
  operationalDate: string,
  branchId: number | null,
  timezone: string,
): Promise<{
  shiftStartMs: number;
  shiftEndMs: number;
  effSched: NonNullable<Awaited<ReturnType<typeof resolveEmployeeDayPlan>>['effSched']>;
  denyReasonCode: string | null;
  baseScheduleSource: string;
  isWorking: boolean;
  effectiveWindows: DayPlanWindow[];
}> {
  const plan = await resolveEmployeeDayPlan({
    empId,
    businessDate: operationalDate,
    branchId,
    source: 'operations',
  });

  if (!plan.isWorking || !plan.effSched) {
    return {
      shiftStartMs: 0,
      shiftEndMs: 0,
      effSched: plan.effSched ?? {
        isWorking: false,
        start: '00:00',
        end: '00:00',
        blockedIntervals: [],
        appliedOverride: null,
      },
      denyReasonCode: plan.denyReasonCode,
      baseScheduleSource: plan.baseScheduleSource,
      isWorking: false,
      effectiveWindows: [],
    };
  }

  const windows = normalizeEffectiveWindows(plan.effectiveWindows);
  const outer = outerDisplayBounds(windows);
  const shiftStartMs =
    outer?.startMs ?? salonDateTimeToMs(operationalDate, plan.effSched.start, timezone);
  const shiftEndMs =
    outer?.endMs
    ?? (plan.isOvernight
      ? salonDateTimeToMs(nextDate(operationalDate), plan.effSched.end, timezone)
      : salonDateTimeToMs(operationalDate, plan.effSched.end, timezone));

  return {
    shiftStartMs,
    shiftEndMs,
    effSched: plan.effSched,
    denyReasonCode: null,
    baseScheduleSource: plan.baseScheduleSource,
    isWorking: true,
    effectiveWindows: windows,
  };
}

function dayPlanDenyToMoveCode(
  deny: string | null,
  baseScheduleSource: string,
  empName: string,
): {
  code: string;
  message: string;
} {
  if (
    deny === 'SCHEDULE_NOT_CONFIGURED'
    || deny === 'FREELANCER_NOT_PLANNED'
    || baseScheduleSource === 'NONE'
  ) {
    return {
      code: 'NO_SCHEDULE',
      message: 'لا يوجد جدول عمل أسبوعي لهذا الموظف',
    };
  }
  if (deny === 'EMPLOYEE_ABSENT') {
    return {
      code: 'OUTSIDE_SHIFT',
      message: 'الحلاق غائب في هذا اليوم',
    };
  }
  if (deny === 'EMPLOYEE_OFF_DAY') {
    return {
      code: 'OUTSIDE_SHIFT',
      message: 'الحلاق في إجازة في هذا اليوم',
    };
  }
  return {
    code: 'OUTSIDE_SHIFT',
    message: `لا يمكن نقل الموعد خارج وقت عمل ${empName || 'الحلاق'}`,
  };
}

/** Append audit line without exceeding dbo.Bookings.Notes NVARCHAR(500). */
export function mergeBookingNotes(
  existing: string | null,
  auditLine: string,
  maxLen = BOOKING_NOTES_MAX_LENGTH,
): string {
  if (!existing?.trim()) {
    return auditLine.length <= maxLen ? auditLine : auditLine.slice(0, maxLen);
  }

  const merged = `${existing.trim()}\n${auditLine}`;
  if (merged.length <= maxLen) return merged;

  // Keep the latest audit line; trim older content from the start.
  if (auditLine.length >= maxLen) {
    return auditLine.slice(0, maxLen);
  }

  const separator = '\n';
  const budget = maxLen - auditLine.length - separator.length;
  const trimmedExisting = existing.trim().slice(-Math.max(0, budget));
  return trimmedExisting
    ? `${trimmedExisting}${separator}${auditLine}`
    : auditLine;
}

function reasonToMessage(
  code: BookingSlotReasonCode | undefined,
  conflict?: BookingMoveValidationResult['conflict'],
): string {
  if (code === 'booking_conflict') {
    return conflict?.reference
      ? `الفترة تتداخل مع حجز ${conflict.reference}`
      : BOOKING_SLOT_REASON_AR.booking_conflict;
  }
  if (code === 'queue_conflict') {
    return conflict?.reference
      ? `الفترة تتداخل مع دور ${conflict.reference}`
      : BOOKING_SLOT_REASON_AR.queue_conflict;
  }
  if (code === 'break') return BOOKING_SLOT_REASON_AR.break;
  if (code === 'outside_working_hours' || code === 'insufficient_continuous_time') {
    return 'خارج وقت العمل';
  }
  return code ? BOOKING_SLOT_REASON_AR[code] : 'الفترة غير متاحة';
}

type EligibilityResult =
  | { ok: true; empName: string }
  | {
      ok: false;
      code: string;
      message: string;
      employeeName?: string;
      unsupportedServices?: UnsupportedService[];
    };

/**
 * Dev-only structured diagnostics for the booking-move flow.
 * Never logs customer private data (no client name / mobile / notes).
 */
/** Dev-only structured diagnostics for the booking-move flow. */
function logMoveDiagnostics(info: {
  bookingId: number;
  targetEmployeeId: number;
  targetEmployeeName: string | null;
  requiredServiceIds: number[];
  assignedServiceIds: number[] | null;
  unsupportedServiceIds: number[];
  scheduleStatus: string;
  overrideStatus: string;
  conflictStatus: string;
}): void {
  console.log('[booking-move diagnostics]', JSON.stringify(info));
}

/**
 * Verify the target barber exists, is active, is a barber, and can perform every
 * booking service. Schedule / shift eligibility is validated separately by the
 * caller so failures surface in the correct priority order.
 */
export async function validateTargetBarberEligibility(args: {
  targetEmpId: number;
  serviceIds: number[];
}): Promise<EligibilityResult> {
  const { targetEmpId, serviceIds } = args;
  const db = await getPool();

  const empRes = await db.request()
    .input('id', sql.Int, targetEmpId)
    .query(`
      SELECT EmpID, EmpName, ISNULL(isActive, 1) AS isActive, Job
      FROM [dbo].[TblEmp]
      WHERE EmpID = @id
    `);

  const emp = empRes.recordset[0];
  if (!emp) {
    return { ok: false, code: 'BARBER_NOT_FOUND', message: 'الصنايعي غير موجود' };
  }
  if (!emp.isActive) {
    return {
      ok: false,
      code: 'BARBER_INACTIVE',
      message: `${emp.EmpName ?? 'الصنايعي'} غير نشط`,
      employeeName: emp.EmpName ?? undefined,
    };
  }

  const job = (emp.Job ?? '').toString();
  const isBarber = ['حلاق', 'مساعد', 'Barber', 'barber'].includes(job);
  if (!isBarber) {
    return {
      ok: false,
      code: 'NOT_BARBER',
      message: `${emp.EmpName ?? 'الموظف'} ليس صنايعي`,
      employeeName: emp.EmpName ?? undefined,
    };
  }

  // Service compatibility — single shared rule used by every booking flow.
  const support = await validateEmployeeSupportsServices({
    employeeId: targetEmpId,
    serviceIds,
  });
  if (!support.valid) {
    return {
      ok: false,
      code: 'EMPLOYEE_SERVICE_UNSUPPORTED',
      message: buildUnsupportedServicesMessage(emp.EmpName, support.unsupportedServices),
      employeeName: emp.EmpName ?? undefined,
      unsupportedServices: support.unsupportedServices,
    };
  }

  return { ok: true, empName: emp.EmpName ?? '' };
}

export async function validateBookingMove(args: {
  bookingId: number;
  newStartAt: string;
  operationalDate: string;
  targetEmpId?: number;
  /** Optional destination branch (WhatsApp management / ops). */
  targetBranchId?: number | null;
  scopedCanonical?:boolean;
}): Promise<BookingMoveValidationResult> {
  const { bookingId, newStartAt, operationalDate, targetEmpId, targetBranchId } = args;
  const booking = await loadBookingForReschedule(bookingId,args.scopedCanonical===true);

  if (!booking) {
    return { valid: false, code: 'NOT_FOUND', message: 'حجز غير موجود' };
  }

  if (!isBookingReschedulable(booking.status)&&!(args.scopedCanonical===true&&String(booking.status).toLowerCase()==='rescheduled')) {
    return {
      valid: false,
      code: 'NOT_EDITABLE',
      message: 'لا يمكن نقل هذا الموعد في حالته الحالية',
    };
  }

  const settings = await getGlobalTimingDefaults();
  const timezone = settings.timezone || SALON_TZ;
  const now = new Date();
  const nowMs = now.getTime();

  const proposedStart = new Date(newStartAt);
  if (Number.isNaN(proposedStart.getTime())) {
    return { valid: false, code: 'INVALID_TIME', message: 'وقت غير صالح' };
  }

  const durationMinutes = booking.durationMinutes;
  const proposedEnd = calculateEndTime(proposedStart, durationMinutes);
  const effectiveEmpId = targetEmpId ?? booking.assignedEmpId;

  const eligibility = await validateTargetBarberEligibility({
    targetEmpId: effectiveEmpId,
    serviceIds: booking.serviceIds,
  });
  if (!eligibility.ok) {
    if (DEBUG_BOOKING_MOVE) {
      logMoveDiagnostics({
        bookingId,
        targetEmployeeId: effectiveEmpId,
        targetEmployeeName: eligibility.employeeName ?? null,
        requiredServiceIds: booking.serviceIds,
        assignedServiceIds: null,
        unsupportedServiceIds:
          eligibility.unsupportedServices?.map((s) => s.serviceId) ?? [],
        scheduleStatus: 'not_checked',
        overrideStatus: 'not_checked',
        conflictStatus: 'not_checked',
      });
    }
    return {
      valid: false,
      code: eligibility.code,
      message: eligibility.message,
      details: {
        employeeId: effectiveEmpId,
        employeeName: eligibility.employeeName,
        unsupportedServices: eligibility.unsupportedServices,
      },
    };
  }

  const branchId =
    targetBranchId != null && Number.isFinite(Number(targetBranchId))
      ? Number(targetBranchId)
      : booking.branchId;
  const shift = await getBarberShiftBounds(
    effectiveEmpId,
    operationalDate,
    branchId,
    timezone,
  );
  if (!shift.isWorking || !shift.effSched.isWorking || !shift.effectiveWindows.length) {
    const mapped = dayPlanDenyToMoveCode(
      shift.denyReasonCode,
      shift.baseScheduleSource,
      eligibility.empName,
    );
    return {
      valid: false,
      code: mapped.code,
      message: mapped.message,
      details: { employeeId: effectiveEmpId, employeeName: eligibility.empName },
    };
  }

  // Gap / cross-window rejection before conflict checks.
  if (
    !findWindowContainingInterval({
      windows: shift.effectiveWindows,
      startMs: proposedStart.getTime(),
      endMs: proposedEnd.getTime(),
    })
  ) {
    return {
      valid: false,
      code: 'OUTSIDE_SHIFT',
      message: 'خارج وقت العمل',
      details: { employeeId: effectiveEmpId, employeeName: eligibility.empName },
    };
  }

  const effSched = shift.effSched;
  const overrideBlockReason = slotBlockedByOverride(
    proposedStart.getTime(),
    proposedEnd.getTime(),
    effSched,
  );
  const overrideBlock = !!overrideBlockReason;

  const busy = await getEmployeeBusyIntervals({
    empId: effectiveEmpId,
    operationalDate,
    now,
    excludeBookingId: bookingId,
    branchId,
    schedule: {
      shiftStartMs: shift.shiftStartMs,
      shiftEndMs: shift.shiftEndMs,
      effSched,
      isWorking: true,
      effectiveWindows: shift.effectiveWindows,
    },
  });

  const evaluation = evaluateBookingSlotAt(
    proposedStart.getTime(),
    durationMinutes,
    busy,
    {
      shiftStartMs: shift.shiftStartMs,
      shiftEndMs: shift.shiftEndMs,
      effectiveWindows: shift.effectiveWindows,
      nowMs,
      minNoticeMs: 0,
      overrideBlock,
      overrideBlockReason,
    },
  );

  if (DEBUG_BOOKING_MOVE) {
    logMoveDiagnostics({
      bookingId,
      targetEmployeeId: effectiveEmpId,
      targetEmployeeName: eligibility.empName ?? null,
      requiredServiceIds: booking.serviceIds,
      assignedServiceIds: booking.serviceIds,
      unsupportedServiceIds: [],
      scheduleStatus: 'ok',
      overrideStatus: overrideBlock ? 'blocked' : 'ok',
      conflictStatus: evaluation.available ? 'none' : (evaluation.reasonCode ?? 'conflict'),
    });
  }

  if (evaluation.available) {
    return {
      valid: true,
      targetEmpId: effectiveEmpId,
      targetEmpName: eligibility.empName,
      newStartAt: proposedStart.toISOString(),
      newEndAt: proposedEnd.toISOString(),
      durationMinutes,
    };
  }

  let conflict: BookingMoveValidationResult['conflict'];
  if (evaluation.reasonCode === 'booking_conflict' || evaluation.reasonCode === 'queue_conflict') {
    const overlapping = busy.find((iv) =>
      proposedStart < iv.end && proposedEnd > iv.start,
    );
    if (overlapping) {
      conflict = {
        type: overlapping.source,
        startAt: overlapping.start.toISOString(),
        endAt: overlapping.end.toISOString(),
        reference: overlapping.ticketCode ?? overlapping.label ?? String(overlapping.id),
      };
    }
  } else if (evaluation.reasonCode === 'break') {
    conflict = { type: 'break' };
  } else if (
    evaluation.reasonCode === 'outside_working_hours'
    || evaluation.reasonCode === 'insufficient_continuous_time'
  ) {
    conflict = { type: 'shift' };
  }

  const nextStart = findEarliestAvailableInterval({
    busyIntervals: busy,
    candidateStart: proposedStart,
    durationMinutes,
  });
  const nextAvailable = nextStart
    ? {
        startAt: nextStart.toISOString(),
        endAt: calculateEndTime(nextStart, durationMinutes).toISOString(),
      }
    : undefined;

  return {
    valid: false,
    code: 'SCHEDULE_CONFLICT',
    message: reasonToMessage(evaluation.reasonCode, conflict),
    conflict,
    nextAvailable,
    durationMinutes,
  };
}

/**
 * Shared row mutation stage of canonical rescheduling. Every caller must first
 * hold the booking and canonical scheduling locks, prove eligibility and
 * atomically secure the resulting slot claims. Does not start or commit a tx.
 */
async function writeCanonicalBookingMoveInTx(
  transaction: import('mssql').Transaction,
  input: {
    bookingId: number; effectiveEmpId: number; bookingDateForRow: string;
    startTimeStr: string; endTimeStr: string; mergedNotes: string;
    proposedStart: Date; proposedEnd: Date; operationalDate: string;
    publicDayOffset: 0 | 1; effectiveBranchId: number | null; isCrossBarber: boolean; markRescheduled?:boolean;
  },
) {
  const { bookingId, effectiveEmpId, bookingDateForRow, startTimeStr, endTimeStr, mergedNotes,
    proposedStart, proposedEnd, operationalDate, publicDayOffset, effectiveBranchId, isCrossBarber,markRescheduled } = input;
  await transaction.request()
    .input('id', sql.Int, bookingId)
    .input('empId', sql.Int, effectiveEmpId)
    .input('bDate', sql.Date, bookingDateForRow)
    .input('sTime', sql.VarChar, startTimeStr)
    .input('eTime', sql.VarChar, endTimeStr)
    .input('notes', sql.NVarChar, mergedNotes)
    .input('absStart', sql.DateTime2, proposedStart)
    .input('absEnd', sql.DateTime2, proposedEnd)
    .input('workDate', sql.Date, operationalDate)
    .input('dayOffset', sql.TinyInt, publicDayOffset)
    .input('branchId', sql.Int, effectiveBranchId)
    .query(`
      UPDATE [dbo].[Bookings]
      SET AssignedEmpID = @empId,
          BookingDate = @bDate,
          StartTime = @sTime,
          EndTime = @eTime,
          Notes = @notes,
          AbsoluteStartUtc = @absStart,
          AbsoluteEndUtc = @absEnd,
          PublicWorkDate = @workDate,
          PublicDayOffset = @dayOffset,
          BranchID = COALESCE(@branchId, BranchID),
          UpdatedAt = GETDATE()${markRescheduled?", Status=N'rescheduled'":""}
      WHERE BookingID = @id
    `);

  if (isCrossBarber) {
    await transaction.request()
      .input('id', sql.Int, bookingId)
      .input('empId', sql.Int, effectiveEmpId)
      .query(`
        UPDATE [dbo].[BookingServices]
        SET EmpID = @empId
        WHERE BookingID = @id
      `);
  }


}

export async function rescheduleBookingMove(args: {
  bookingId: number;
  newStartAt: string;
  operationalDate: string;
  source: string;
  userId: number;
  targetEmpId?: number;
  targetBranchId?: number | null;
  /** Skip post-commit customer WhatsApp template (e.g. AI chat already confirms). */
  skipCustomerWhatsApp?: boolean;
  schedulingPortHooks?: SchedulingPortHooks;
  useExtractedEventDelivery?: boolean;
  scopedAffectedActor?: import('@/lib/booking/claims/scopedAffectedActor').ScopedAffectedStaffActor;
}): Promise<{
  bookingId: number;
  oldStartAt: string;
  oldEndAt: string;
  oldEmpId: number;
  oldEmpName: string | null;
  newStartAt: string;
  newEndAt: string;
  newEmpId: number;
  newEmpName: string | null;
  durationMinutes: number;
  customerName: string | null;
}> {
  const {
    bookingId,
    newStartAt,
    operationalDate,
    source,
    userId,
    targetEmpId,
    targetBranchId,
    skipCustomerWhatsApp,
    schedulingPortHooks,
    useExtractedEventDelivery,
    scopedAffectedActor,
  } = args;

  const {cutScopedClaimsRequested}=await import('@/lib/booking/claims/cutScopedClaimsPolicy');
  const scopedCanonical=cutScopedClaimsRequested(schedulingPortHooks?.tenantId);
  const preCheck = await validateBookingMove({
    bookingId,
    newStartAt,
    operationalDate,
    targetEmpId,
    targetBranchId,scopedCanonical,
  });
  if (!preCheck.valid || !preCheck.newStartAt || !preCheck.newEndAt) {
    const err = new ScheduleConflictError(
      preCheck.message ?? 'الفترة غير متاحة',
      {
        type: preCheck.conflict?.type === 'queue' ? 'queue' : 'booking',
        id: 0,
        startAt: preCheck.conflict?.startAt ?? '',
        endAt: preCheck.conflict?.endAt ?? '',
        reference: preCheck.conflict?.reference,
      },
    );
    // Preserve the precise failure code so the client can render the exact reason.
    if (preCheck.code) err.code = preCheck.code;
    throw err;
  }

  const db = await getPool();
  const transaction = new sql.Transaction(db);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);

  try {
    const booking = await loadBookingForReschedule(bookingId,scopedCanonical);
    if (!booking) {
      await transaction.rollback();
      throw new Error('حجز غير موجود');
    }

    // A cashier-assigned extra service has its own employee reservation.
    // Moving the original booking without moving that reservation would
    // silently invalidate the promised extra service. Require cashier review.
    const transferred = await transaction.request()
      .input('bookingId', sql.Int, bookingId)
      .query(
        "IF OBJECT_ID(N'dbo.TblBookingAddonTransferRequest',N'U') IS NOT NULL " +
        "SELECT TOP 1 RequestID FROM dbo.TblBookingAddonTransferRequest " +
        "WHERE BookingID=@bookingId AND Status=N'assigned'"
      );
    if (transferred.recordset?.length) {
      await transaction.rollback();
      throw new ScheduleConflictError(
        'الحجز عليه خدمة إضافية محجوزة مع موظف آخر — راجع الكاشير قبل تغيير الموعد',
        { type: 'booking', id: bookingId,
          startAt: booking.startAt.toISOString(), endAt: booking.endAt.toISOString() },
      );
    }

    if (!isBookingReschedulable(booking.status)&&!(scopedCanonical&&String(booking.status).toLowerCase()==='rescheduled')) {
      await transaction.rollback();
      throw new ScheduleConflictError('لا يمكن نقل هذا الموعد في حالته الحالية', {
        type: 'booking',
        id: bookingId,
        startAt: booking.startAt.toISOString(),
        endAt: booking.endAt.toISOString(),
      });
    }

    const proposedStart = new Date(newStartAt);
    const durationMinutes = booking.durationMinutes;
    const proposedEnd = calculateEndTime(proposedStart, durationMinutes);
    const effectiveEmpId = targetEmpId ?? booking.assignedEmpId;
    const isCrossBarber = effectiveEmpId !== booking.assignedEmpId;
    const effectiveBranchId =
      targetBranchId != null && Number.isFinite(Number(targetBranchId))
        ? Number(targetBranchId)
        : booking.branchId;
    const branchChanged =
      effectiveBranchId != null &&
      booking.branchId != null &&
      effectiveBranchId !== booking.branchId;

    const {resolveCutScopedClaimModeInTx,assertExactScopedBookingClaimsInTx}=await import('@/lib/booking/claims/cutScopedClaimsPolicy');
    const sourceBinding={tenantId:schedulingPortHooks?.tenantId??null,branchId:Number(booking.branchId??0),empId:booking.assignedEmpId};
    const targetBinding={tenantId:schedulingPortHooks?.tenantId??null,branchId:Number(effectiveBranchId??0),empId:effectiveEmpId};
    const sourceMode=await resolveCutScopedClaimModeInTx(transaction,sourceBinding);
    const targetMode=await resolveCutScopedClaimModeInTx(transaction,targetBinding);
    if(sourceMode!==targetMode)throw Error('SCOPED_CLAIMS_UNPROVEN');
    const scopedMoveMode=sourceMode==='cut_enforce';
    let scopedOwner:string|null|undefined;
    if(scopedMoveMode){
      if(source==='operations_affected'||source==='operations_affected_bulk'||source==='staff_patch_reschedule'||source==='operations_staff_reschedule'){
        if(!scopedAffectedActor||!schedulingPortHooks||schedulingPortHooks.tenantId.toLowerCase()!==scopedAffectedActor.tenantId.toLowerCase()||effectiveBranchId!==scopedAffectedActor.branchId)throw Error('SCOPED_AFFECTED_ACTOR_UNPROVEN');
        const {assertScopedAffectedActorInTx}=await import('@/lib/booking/claims/scopedAffectedActor');
        const actor=await assertScopedAffectedActorInTx(transaction,{bookingId,actor:scopedAffectedActor,userId});
        if(!actor.handled||actor.branchId!==sourceBinding.branchId||actor.empId!==sourceBinding.empId)throw Error('SCOPED_AFFECTED_ACTOR_UNPROVEN');
      }
      const r=await transaction.request().input('id',sql.Int,bookingId).query<{
        BranchID:number;AssignedEmpID:number;Status:string;AbsoluteStartUtc:Date;AbsoluteEndUtc:Date;BookingDate:Date;StartTime:Date;EndTime:Date;PublicWorkDate:Date;PublicDayOffset:number;QueueTicketID:number|null;ConvertedInvID:number|null;ConvertedInvType:string|null;
      }>('SELECT BranchID,AssignedEmpID,Status,AbsoluteStartUtc,AbsoluteEndUtc,BookingDate,StartTime,EndTime,PublicWorkDate,PublicDayOffset,QueueTicketID,ConvertedInvID,ConvertedInvType FROM dbo.Bookings WITH(UPDLOCK,HOLDLOCK) WHERE BookingID=@id');
      const locked=r.recordset[0];
      if(r.recordset.length!==1||!locked||locked.BranchID!==sourceBinding.branchId||locked.AssignedEmpID!==sourceBinding.empId||
        String(locked.Status).toLowerCase()!==String(booking.status).toLowerCase()||
        !locked.AbsoluteStartUtc||!locked.AbsoluteEndUtc||
        new Date(locked.AbsoluteStartUtc).getTime()!==booking.startAt.getTime()||
        new Date(locked.AbsoluteEndUtc).getTime()!==booking.endAt.getTime())throw Error('SCOPED_CLAIMS_UNPROVEN');
      const {readScopedCanonicalBookingInterval}=await import('@/lib/booking/arrivalDuration');
      const interval=readScopedCanonicalBookingInterval(locked);
      if(!interval||interval.durationMinutes!==durationMinutes||locked.QueueTicketID!==null||locked.ConvertedInvID!==null||locked.ConvertedInvType!==null)throw Error('SCOPED_CLAIMS_UNPROVEN');
      const deps=await transaction.request().input('id',sql.Int,bookingId).query<{Blocked:number}>(`SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.QueueTickets WITH(HOLDLOCK) WHERE BookingID=@id AND Status NOT IN(N'cancelled',N'skipped',N'done',N'no_show'))
       OR EXISTS(SELECT 1 FROM dbo.TblBookingCashierHandoff WITH(HOLDLOCK) WHERE BookingID=@id AND Status IN(N'pending',N'loaded',N'charged'))
       OR EXISTS(SELECT 1 FROM dbo.TblBookingAddonTransferRequest WITH(HOLDLOCK) WHERE BookingID=@id AND Status IN(N'pending',N'assigned'))
       OR EXISTS(SELECT 1 FROM dbo.BookingOfferRedemption WITH(HOLDLOCK) WHERE BookingID=@id) THEN 1 ELSE 0 END Blocked`);
      if(deps.recordset.length!==1||deps.recordset[0]?.Blocked!==0)throw Error('SCOPED_CLAIMS_UNPROVEN');
      scopedOwner=await assertExactScopedBookingClaimsInTx(transaction,{...sourceBinding,bookingId,startAt:booking.startAt,endAt:booking.endAt});
      if((source==='operations_staff_reschedule'||(source==='staff_patch_reschedule'&&String(locked.Status).toLowerCase()==='rescheduled'))&&!isCrossBarber&&!branchChanged&&proposedStart.getTime()===interval.startMs&&proposedEnd.getTime()===interval.endMs){
        await transaction.commit();
        return {bookingId,oldStartAt:booking.startAt.toISOString(),oldEndAt:booking.endAt.toISOString(),oldEmpId:booking.assignedEmpId,oldEmpName:booking.empName,
          newStartAt:booking.startAt.toISOString(),newEndAt:booking.endAt.toISOString(),newEmpId:booking.assignedEmpId,newEmpName:booking.empName,durationMinutes,customerName:booking.clientName};
      }
    }
    // Public create takes booking:emp (then the tenant lock) before
    // operations-schedule. On the port path, take that interval lock first so
    // a concurrent create and this move queue instead of deadlocking.
    // Flag-off reschedule still takes only the schedule lock, matching main.
    if (schedulingPortHooks) {
      await bridgeAcquireEmpIntervalLock(
        { schedulingPortHooks },
        transaction,
        effectiveEmpId,
        proposedStart.getTime(),
        proposedEnd.getTime(),
      );
    }

    await acquireScheduleLocksSorted(
      transaction,
      [booking.assignedEmpId, effectiveEmpId],
      operationalDate,
    );

    // Authoritative service-compatibility re-check inside the transaction — the
    // pre-validation may be stale if services or the target barber changed. Uses
    // the same shared rule as every other flow.
    const support = await validateEmployeeSupportsServices({
      employeeId: effectiveEmpId,
      serviceIds: booking.serviceIds,
      transaction,
    });
    if (!support.valid) {
      await transaction.rollback();
      const empNameRes = await db.request()
        .input('id', sql.Int, effectiveEmpId)
        .query(`SELECT EmpName FROM [dbo].[TblEmp] WHERE EmpID = @id`);
      const empName = empNameRes.recordset[0]?.EmpName ?? null;
      const err = new ScheduleConflictError(
        buildUnsupportedServicesMessage(empName, support.unsupportedServices),
        { type: 'booking', id: bookingId, startAt: '', endAt: '' },
      );
      err.code = 'EMPLOYEE_SERVICE_UNSUPPORTED';
      throw err;
    }

    await bridgeAssertEmployeeFree(
      { schedulingPortHooks },
      transaction,
      {
        employeeId: effectiveEmpId,
        startMs: proposedStart.getTime(),
        endMs: proposedEnd.getTime(),
        operationalDate,
        excludeBookingId: bookingId,
        branchId: effectiveBranchId ?? undefined,
        ...(scopedMoveMode?{installedSchemaOnly:true}:{}),
      },
    );

    // B6 dual-guard: secure NEW claims then release OLD-only (same TX) before row update.
    {
      const {
        claimTxFromBookingTransaction,
        enforceAtomicRescheduleInTx,
        isSlotClaimConflictError,
      } = await import('@/lib/booking/claims/slotClaimIntegration');
      try {
        if(scopedMoveMode){
          const {txAtomicRescheduleClaims}=await import('@/lib/booking/claims/slotClaimOps');
          await txAtomicRescheduleClaims(claimTxFromBookingTransaction(transaction),{
            bookingId,empId:effectiveEmpId,branchId:targetBinding.branchId,newStartAt:proposedStart,newEndAt:proposedEnd,ownerKey:scopedOwner,
          });
        }else await enforceAtomicRescheduleInTx(
          claimTxFromBookingTransaction(transaction),
          {
            bookingId,
            empId: effectiveEmpId,
            branchId: effectiveBranchId ?? 0,
            newStartAt: proposedStart,
            newEndAt: proposedEnd,
          },
        );
      } catch (claimErr) {
        if (isSlotClaimConflictError(claimErr)) {
          await transaction.rollback();
          throw new ScheduleConflictError('الفترة غير متاحة', {
            type: 'booking',
            id: bookingId,
            startAt: proposedStart.toISOString(),
            endAt: proposedEnd.toISOString(),
          });
        }
        throw claimErr;
      }
    }

    const settings = scopedMoveMode?await getGlobalTimingDefaults({transaction,installedSchemaOnly:true,strictBranchId:Number(effectiveBranchId)}):await getGlobalTimingDefaults();
    if(scopedMoveMode&&settings.timezone!==SALON_TZ)throw Error('SCOPED_CLAIMS_UNPROVEN');
    const timezone = settings.timezone || SALON_TZ;
    const startTimeStr = `${msToHhmm(proposedStart.getTime(), timezone)}:00`;
    const endTimeStr = `${msToHhmm(proposedEnd.getTime(), timezone)}:00`;

    let bookingDateForRow = sqlDateToYyyyMmDd(
      createCairoDateTime(operationalDate, msToHhmm(proposedStart.getTime(), timezone)),
    );

    // Absolute SoT from BusinessDate model (not display-only fields).
    let publicDayOffset: 0 | 1 = bookingDateForRow === operationalDate ? 0 : 1;
    try {
      const { createBookingInterval } = await import(
        '@/lib/booking/domain/BookingInterval'
      );
      const absInterval = createBookingInterval({
        businessDate: operationalDate,
        startAtMs: proposedStart.getTime(),
        endAtMs: proposedEnd.getTime(),
        timeZone: timezone,
      });
      publicDayOffset = absInterval.legacyDayOffset;
    } catch {
      if(scopedMoveMode)throw Error('SCOPED_CLAIMS_UNPROVEN');
      /* fallback above */
    }

    if(scopedMoveMode){
      const {getCairoCalendarDate}=await import('@/lib/businessDate');
      const {shiftBusinessDate,businessDateTimeToEpochMs}=await import('@/lib/booking/domain/BusinessDate');
      bookingDateForRow=getCairoCalendarDate(proposedStart);
      if(bookingDateForRow!==shiftBusinessDate(operationalDate,publicDayOffset)||
        businessDateTimeToEpochMs({businessDate:operationalDate,clockTimeHhmm:startTimeStr.slice(0,5),calendarDayOffset:publicDayOffset,timeZone:timezone})!==proposedStart.getTime()||
        !([publicDayOffset,1] as const).some(offset=>businessDateTimeToEpochMs({businessDate:operationalDate,clockTimeHhmm:endTimeStr.slice(0,5),calendarDayOffset:offset,timeZone:timezone})===proposedEnd.getTime()))throw Error('SCOPED_CLAIMS_UNPROVEN');
    }

    const oldStartDisplay = formatTimeArabic(booking.startAt);
    const newStartDisplay = formatTimeArabic(proposedStart);
    let newEmpName = booking.empName;
    if (isCrossBarber) {
      const nameRes = await transaction.request()
        .input('id', sql.Int, effectiveEmpId)
        .query(`SELECT EmpName FROM [dbo].[TblEmp] WHERE EmpID = @id`);
      newEmpName = nameRes.recordset[0]?.EmpName ?? null;
    }

    const auditNote =
      source === 'whatsapp_ai_management'
        ? `تعديل واتساب AI: ${oldStartDisplay}→${newStartDisplay}${isCrossBarber ? ` (${booking.empName ?? booking.assignedEmpId}→${newEmpName ?? effectiveEmpId})` : ''}${branchChanged ? ' [فرع]' : ''}`
        : source === 'operations_cut_paste'
          ? `قص/لصق: ${oldStartDisplay}→${newStartDisplay}${isCrossBarber ? ` (${booking.empName ?? booking.assignedEmpId}→${newEmpName ?? effectiveEmpId})` : ''} (م${userId})`
          : `تعديل وقت بالسحب: ${oldStartDisplay}→${newStartDisplay} (م${userId})`;
    const mergedNotes = mergeBookingNotes(booking.notes, auditNote);

    await writeCanonicalBookingMoveInTx(transaction, {
      bookingId, effectiveEmpId, bookingDateForRow, startTimeStr, endTimeStr, mergedNotes,
      proposedStart, proposedEnd, operationalDate, publicDayOffset, effectiveBranchId, isCrossBarber,markRescheduled:scopedMoveMode&&source==='staff_patch_reschedule',
    });

    if(scopedMoveMode)await assertExactScopedBookingClaimsInTx(transaction,{...targetBinding,bookingId,startAt:proposedStart,endAt:proposedEnd});
    if (useExtractedEventDelivery) {
      await bridgePublishRescheduledEvent(
        { schedulingPortHooks },
        transaction,
        {
          bookingId,
          bookingCode: booking.bookingCode,
          idempotencyKey: `booking.rescheduled:${bookingId}:${proposedStart.toISOString()}`,
        },
      );
    }

    await transaction.commit();

    try {
      const { shadowAtomicReschedule } = await import(
        '@/lib/booking/claims/slotClaimIntegration'
      );
      if(!scopedMoveMode)await shadowAtomicReschedule({
        bookingId,
        empId: effectiveEmpId,
        branchId: effectiveBranchId ?? 0,
        oldStartAt: booking.startAt,
        oldEndAt: booking.endAt,
        newStartAt: proposedStart,
        newEndAt: proposedEnd,
        businessDate: operationalDate,
      });
    } catch {
      /* shadow-safe */
    }

    try {
      const { invalidateOnBookingRescheduled } = await import(
        '@/lib/booking/cache/HotAvailabilityInvalidation'
      );
      await invalidateOnBookingRescheduled({
        employeeId: effectiveEmpId,
        oldEmployeeId: booking.assignedEmpId,
        oldBusinessDate: booking.bookingDate,
        newBusinessDate: operationalDate,
        oldBranchId: booking.branchId,
        newBranchId: effectiveBranchId,
      });
    } catch {
      /* hot cache optional */
    }

    if (!skipCustomerWhatsApp) {
    try {
      const { scheduleBookingEventWhatsApp } = await import(
        '@/lib/booking/bookingEventWhatsApp'
      );
      const { loadBookingCustomerContact } = await import(
        '@/lib/booking/bookingCustomerContact'
      );
      const contact = await loadBookingCustomerContact(bookingId);
      const dateStr = bookingDateForRow;
      const timeStr = msToHhmm(proposedStart.getTime(), timezone);
      await scheduleBookingEventWhatsApp({
        bookingId,
        bookingCode: contact?.bookingCode ?? booking.bookingCode ?? `BK-${bookingId}`,
        eventType: 'move',
        eventVersion: `${proposedStart.toISOString()}:${effectiveEmpId}`,
        phone: contact?.phone ?? null,
        customerName: contact?.customerName ?? booking.clientName,
        bookingDate: dateStr,
        bookingTime: timeStr,
        barberName: newEmpName,
        branchName: contact?.branchName ?? null,
        servicesSummary: contact?.servicesSummary ?? null,
      });
    } catch {
      /* notify best-effort; move already committed */
    }
    }

    return {
      bookingId,
      oldStartAt: booking.startAt.toISOString(),
      oldEndAt: booking.endAt.toISOString(),
      oldEmpId: booking.assignedEmpId,
      oldEmpName: booking.empName,
      newStartAt: proposedStart.toISOString(),
      newEndAt: proposedEnd.toISOString(),
      newEmpId: effectiveEmpId,
      newEmpName,
      durationMinutes,
      customerName: booking.clientName,
    };
  } catch (err) {
    try {
      await transaction.rollback();
    } catch {
      /* ignore */
    }
    throw err;
  }
}

/**
 * Narrow member-only canonical move in a caller-owned SERIALIZABLE transaction.
 * Internal draft; caller must authenticate offer server-side and commit/rollback
 * the same transaction. No route invokes this until real acceptance passes.
 */
type MemberMoveOffer=import('@/lib/booking/memberRescheduleGuard').MemberMoveEvidence['approvedOffer'];
type AdmittedMemberMoveSource=Awaited<ReturnType<typeof import('@/lib/booking/memberRescheduleAdmission').admitMemberRescheduleSource>>;
async function assertMemberSchedulingSchemaAndEntitlement(transaction:import('mssql').Transaction,member:import('@/lib/booking/memberBookingCancellationGuard').MemberCancellationBinding){
  const {isBookingSlotClaimsEnforced}=await import('@/lib/booking/claims/BookingSlotClaimFlags');
  const {assertMemberMoveInstalledSchema}=await import('@/lib/booking/memberRescheduleInstalledSchema');
  const {listTenantApps,installedAppCodes}=await import('@/platform/apps/tenantApps');
  const {cutScopedClaimsRequested}=await import('@/lib/booking/claims/cutScopedClaimsPolicy');
  if(!isBookingSlotClaimsEnforced()&&!cutScopedClaimsRequested(member.tenantId))throw Error('SCHEDULING_UNPROVEN');
  await assertMemberMoveInstalledSchema(transaction);
  if(!installedAppCodes(await listTenantApps(member.tenantId,{executor:transaction,forUpdate:true})).includes('booking'))throw Error('SCHEDULING_UNPROVEN');
}
async function assertMemberSchedulingReady(transaction:import('mssql').Transaction,member:import('@/lib/booking/memberBookingCancellationGuard').MemberCancellationBinding,hooks:SchedulingPortHooks){
  if(!hooks||hooks.tenantId.toLowerCase()!==member.tenantId.toLowerCase())throw Error('SCHEDULING_UNPROVEN');
  await assertMemberSchedulingSchemaAndEntitlement(transaction,member);
}
async function assertExactMemberBookingClaims(
  claimTx:import('@/lib/booking/claims/BookingSlotClaimStore').SlotClaimStoreTx,
  booking:AdmittedMemberMoveSource['booking'],startMs:number,endMs:number,
){
  const {absoluteSlotStartsForInterval}=await import('@/lib/booking/claims/slotClaimMath');
  const expected=absoluteSlotStartsForInterval({startAt:new Date(startMs),endAt:new Date(endMs)});
  const actual=await claimTx.listByBookingId(booking.bookingId);
  if(!expected.length||actual.length!==expected.length||
     new Set(actual.map(x=>x.absoluteSlotStartUtcMs)).size!==expected.length||
     actual.some(x=>x.bookingId!==booking.bookingId||x.empId!==booking.employeeId||
        x.branchId!==booking.branchId||x.claimType!=='BOOKING'||x.holdToken!==null||
        x.expiresAtUtcMs!==null||!expected.includes(x.absoluteSlotStartUtcMs)))throw Error('CLAIMS_UNPROVEN');
  const ownerKey=actual[0].ownerKey;
  if(actual.some(x=>x.ownerKey!==ownerKey))throw Error('CLAIMS_UNPROVEN');
  return ownerKey;
}
/**
 * One bounded read-only member booking capability proof. This is NOT a free
 * slot promise. Caller must use a dedicated SERIALIZABLE transaction and
 * rollback it (including on query error); never use to authorize a mutation.
 */
export async function readRegularMemberRescheduleCapabilityInTx(
  transaction:import('mssql').Transaction,
  member:import('@/lib/booking/memberBookingCancellationGuard').MemberCancellationBinding,
  bookingCode:string,
  expectedBookingId?:number,
):Promise<boolean>{
  if(process.env.CUT_CLUB_MEMBER_RESCHEDULE_ENABLED!=='true')return false;
  let bounded=false,eligible=false;
  try{
    // Only borrow a dedicated transaction with the normal connection setting.
    // Restore before release; a contended row returns unknown/false, not a slow GET.
    const setting=await transaction.request().query<{LockTimeout:number}>('SELECT @@LOCK_TIMEOUT AS LockTimeout');
    if(setting.recordset.length!==1||setting.recordset[0].LockTimeout!==-1)return false;
    await transaction.request().batch('SET LOCK_TIMEOUT 250');bounded=true;
    const boundedSetting=await transaction.request().query<{LockTimeout:number}>('SELECT @@LOCK_TIMEOUT AS LockTimeout');
    if(boundedSetting.recordset[0]?.LockTimeout!==250)return false;
    const {admitMemberRescheduleSource}=await import('@/lib/booking/memberRescheduleAdmission');
    const {proveMemberRescheduleTargetPolicy}=await import('@/lib/booking/memberRescheduleTargetPolicy');
    const {claimTxFromBookingTransaction}=await import('@/lib/booking/claims/slotClaimIntegration');
    await assertMemberSchedulingSchemaAndEntitlement(transaction,member);
    const source=await admitMemberRescheduleSource(transaction,member,bookingCode),booking=source.booking;
    const {cutScopedClaimsRequested,resolveCutScopedClaimModeInTx}=await import('@/lib/booking/claims/cutScopedClaimsPolicy');
    if(cutScopedClaimsRequested(member.tenantId)&&await resolveCutScopedClaimModeInTx(transaction,{tenantId:member.tenantId,branchId:booking.branchId,empId:booking.employeeId})!=='cut_enforce')return false;
    if(expectedBookingId!=null && booking.bookingId!==expectedBookingId)return false;
    if(booking.startMs==null||booking.endMs==null||!booking.workDate||source.serviceRows.length>20)return false;
    const time=new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Cairo',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(booking.startMs));
    await proveMemberRescheduleTargetPolicy(transaction,source,booking.workDate,time,Date.now());
    await assertExactMemberBookingClaims(claimTxFromBookingTransaction(transaction),booking,booking.startMs,booking.endMs);
    eligible=true;
  }catch{eligible=false;}
  finally{if(bounded){try{
    await transaction.request().batch('SET LOCK_TIMEOUT -1');
    const restored=await transaction.request().query<{LockTimeout:number}>('SELECT @@LOCK_TIMEOUT AS LockTimeout');
    if(restored.recordset[0]?.LockTimeout!==-1)eligible=false;
  }catch{eligible=false;}}}
  return eligible;
}
async function proveNarrowMemberTargetInTx(transaction:import('mssql').Transaction,source:AdmittedMemberMoveSource,offer:MemberMoveOffer,schedulingPortHooks:SchedulingPortHooks){
  const {proveMemberRescheduleTargetPolicy}=await import('@/lib/booking/memberRescheduleTargetPolicy');
  const {evaluateMemberRescheduleGuard}=await import('@/lib/booking/memberRescheduleGuard');
  const {claimTxFromBookingTransaction}=await import('@/lib/booking/claims/slotClaimIntegration');
  const {booking,revision}=source;
  const {cutScopedClaimsRequested,resolveCutScopedClaimModeInTx}=await import('@/lib/booking/claims/cutScopedClaimsPolicy');
  const scopedMove=cutScopedClaimsRequested(source.owner.tenantId);
  if(scopedMove&&await resolveCutScopedClaimModeInTx(transaction,{tenantId:source.owner.tenantId,branchId:booking.branchId,empId:booking.employeeId})!=='cut_enforce')throw Error('SCHEDULING_UNPROVEN');
  if(booking.startMs==null||booking.endMs==null||!booking.workDate||
     offer.barberId!==booking.employeeId||offer.branchCode!==booking.branchCode)throw Error('REVIEW_REQUIRED');
  if(offer.startMs===booking.startMs)throw Error('INVALID_SLOT');
  const claimTx=claimTxFromBookingTransaction(transaction);
  const assertExactClaims=(startMs:number,endMs:number)=>assertExactMemberBookingClaims(claimTx,booking,startMs,endMs);
  // Same canonical interval and operations locks for old and new times, in stable order.
  for(const interval of [{start:booking.startMs,end:booking.endMs},{start:offer.startMs,end:offer.endMs}]
      .sort((a,b)=>a.start-b.start||a.end-b.end)){
    await bridgeAcquireEmpIntervalLock({schedulingPortHooks},transaction,booking.employeeId,interval.start,interval.end);
  }
  for(const day of [...new Set([booking.workDate,offer.workDate])].sort()){
    await acquireScheduleLocksSorted(transaction,[booking.employeeId],day);
  }
  const policy=await proveMemberRescheduleTargetPolicy(transaction,source,offer.workDate,offer.time,Date.now());
  const ownerKey=await assertExactClaims(booking.startMs,booking.endMs);
  await bridgeAssertEmployeeFree({schedulingPortHooks},transaction,{
    employeeId:booking.employeeId,startMs:offer.startMs,endMs:offer.endMs,operationalDate:offer.workDate,
    branchId:booking.branchId,excludeBookingId:booking.bookingId,installedSchemaOnly:true,
  });
  const decision=evaluateMemberRescheduleGuard({
    nowMs:Date.now(),minimumNoticeMinutes:policy.minimumNoticeMinutes,owner:source.owner,
    source:{tenantId:source.owner.tenantId,clientId:source.owner.clientId,bookingCode:booking.bookingCode,
      branchCode:booking.branchCode,status:booking.status,dateSource:'canonical',startMs:booking.startMs,endMs:booking.endMs,
      durationMinutes:revision.durationMinutes,sourceRevision:revision.sourceRevision,
      serviceTermsFingerprint:revision.serviceTermsFingerprint,financialEligibility:source.financialEligibility,
      linkedReservations:source.linkedReservations},
    target:{tenantId:source.owner.tenantId,branchCode:booking.branchCode,barberId:booking.employeeId,
      workDate:offer.workDate,time:offer.time,dayOffset:offer.dayOffset,startMs:offer.startMs,endMs:offer.endMs,
      eligibility:'confirmed',serviceTermsFingerprint:revision.serviceTermsFingerprint},
    approvedOffer:offer,
  });
  if(!decision.ok)throw Error(decision.reason);

  return {booking,revision,claimTx,assertExactClaims,ownerKey,scopedMove};
}
/** Read-only preview proof; offer is not a reservation and commit rechecks it. */
export async function previewRegularMemberBookingInTx(transaction:import('mssql').Transaction,input:{
  member:import('@/lib/booking/memberBookingCancellationGuard').MemberCancellationBinding;
  bookingCode:string;workDate:string;time:string;dayOffset:0|1;schedulingPortHooks:SchedulingPortHooks;
}):Promise<MemberMoveOffer>{
  const {admitMemberRescheduleSource}=await import('@/lib/booking/memberRescheduleAdmission');
  const {businessDateTimeToEpochMs}=await import('@/lib/booking/domain/BusinessDate');
  await assertMemberSchedulingReady(transaction,input.member,input.schedulingPortHooks);
  const source=await admitMemberRescheduleSource(transaction,input.member,input.bookingCode);
  const startMs=businessDateTimeToEpochMs({businessDate:input.workDate,clockTimeHhmm:input.time,calendarDayOffset:input.dayOffset});
  if(!Number.isFinite(startMs))throw Error('INVALID_SLOT');
  const offer:MemberMoveOffer={
    tenantId:source.owner.tenantId,accountId:source.owner.accountId,clientId:source.owner.clientId,
    bookingCode:source.booking.bookingCode,sourceRevision:source.revision.sourceRevision,
    branchCode:source.booking.branchCode,barberId:source.booking.employeeId,workDate:input.workDate,time:input.time,
    dayOffset:input.dayOffset,startMs,endMs:startMs+source.revision.durationMinutes*60000,
    serviceTermsFingerprint:source.revision.serviceTermsFingerprint,expiresAtMs:Date.now()+120000,
  };
  await proveNarrowMemberTargetInTx(transaction,source,offer,input.schedulingPortHooks);
  return offer;
}

export async function moveRegularMemberBookingInTx(
  transaction: import('mssql').Transaction,
  input: {
    member: import('@/lib/booking/memberBookingCancellationGuard').MemberCancellationBinding;
    bookingCode: string; requestKey: string;
    approvedOffer: import('@/lib/booking/memberRescheduleGuard').MemberMoveEvidence['approvedOffer'];
    offerFingerprint: string;
    schedulingPortHooks: SchedulingPortHooks;
  },
) {
  const { member, bookingCode, approvedOffer: offer, requestKey, offerFingerprint, schedulingPortHooks }=input;
  const { claimMemberRescheduleReceipt }=await import('@/lib/booking/memberRescheduleReceipt');
  const { admitMemberRescheduleSource }=await import('@/lib/booking/memberRescheduleAdmission');
  const { shiftBusinessDate }=await import('@/lib/booking/domain/BusinessDate');
  const { enforceAtomicRescheduleInTx }=await import('@/lib/booking/claims/slotClaimIntegration');
  await assertMemberSchedulingReady(transaction,member,schedulingPortHooks);
  if(offer.bookingCode!==bookingCode||offer.tenantId.toLowerCase()!==member.tenantId.toLowerCase()||
     offer.accountId.toLowerCase()!==member.accountId.toLowerCase()||offer.clientId!==member.clientId)throw Error('NOT_AUTHORIZED');
  const claim=await claimMemberRescheduleReceipt(transaction,member.sessionToken,bookingCode,requestKey,{
    offerFingerprint,branchCode:offer.branchCode,barberId:offer.barberId,workDate:offer.workDate,
    dayOffset:offer.dayOffset,startMs:offer.startMs,endMs:offer.endMs,
  });
  if(claim.kind==='replay'){
    try{
      const current=await admitMemberRescheduleSource(transaction,member,bookingCode);
      const book=current.booking;
      const {cutScopedClaimsRequested,resolveCutScopedClaimModeInTx}=await import('@/lib/booking/claims/cutScopedClaimsPolicy');
      if(cutScopedClaimsRequested(member.tenantId)&&await resolveCutScopedClaimModeInTx(transaction,{tenantId:member.tenantId,branchId:book.branchId,empId:book.employeeId})!=='cut_enforce')throw Error('REPLAY_STALE');
      if(book.status!=='confirmed'||book.branchCode!==offer.branchCode||book.employeeId!==offer.barberId||
         book.workDate!==offer.workDate||book.dayOffset!==offer.dayOffset||book.startMs!==offer.startMs||
         book.endMs!==offer.endMs||current.revision.serviceTermsFingerprint!==offer.serviceTermsFingerprint)throw Error('REPLAY_STALE');
      const {claimTxFromBookingTransaction}=await import('@/lib/booking/claims/slotClaimIntegration');
      await assertExactMemberBookingClaims(claimTxFromBookingTransaction(transaction),book,offer.startMs,offer.endMs);
    }catch{throw Error('REPLAY_STALE');}
    return {receipt:claim.receipt,replay:true as const};
  }
  const source=await admitMemberRescheduleSource(transaction,member,bookingCode);
  const {booking,revision,claimTx,assertExactClaims,ownerKey,scopedMove}=await proveNarrowMemberTargetInTx(transaction,source,offer,schedulingPortHooks);
  const claimInput={bookingId:booking.bookingId,empId:booking.employeeId,branchId:booking.branchId,
    newStartAt:new Date(offer.startMs),newEndAt:new Date(offer.endMs),ownerKey};
  if(scopedMove){const {txAtomicRescheduleClaims}=await import('@/lib/booking/claims/slotClaimOps');await txAtomicRescheduleClaims(claimTx,claimInput);}
  else await enforceAtomicRescheduleInTx(claimTx,claimInput);
  if(await assertExactClaims(offer.startMs,offer.endMs)!==ownerKey)throw Error('CLAIMS_UNPROVEN');
  const notes=await transaction.request().input('id',sql.Int,booking.bookingId)
    .query<{Notes:string|null}>('SELECT Notes FROM dbo.Bookings WITH(UPDLOCK,HOLDLOCK) WHERE BookingID=@id');
  if(notes.recordset.length!==1)throw Error('REVIEW_REQUIRED');
  const hhmm=(d:Date)=>new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Cairo',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(d);
  await writeCanonicalBookingMoveInTx(transaction,{
    bookingId:booking.bookingId,effectiveEmpId:booking.employeeId,effectiveBranchId:booking.branchId,
    bookingDateForRow:shiftBusinessDate(offer.workDate,offer.dayOffset),startTimeStr:offer.time+':00',
    endTimeStr:hhmm(new Date(offer.endMs))+':00',
    mergedNotes:mergeBookingNotes(notes.recordset[0].Notes,'تعديل موعد العميل عبر حجوزاتي'),
    proposedStart:new Date(offer.startMs),proposedEnd:new Date(offer.endMs),
    operationalDate:offer.workDate,publicDayOffset:offer.dayOffset,isCrossBarber:false,
  });
  // Reprove the resulting canonical interval and retained financial state, not
  // just the requested target, before completing the same transaction receipt.
  const result=await admitMemberRescheduleSource(transaction,member,bookingCode);
  if(result.revision.serviceTermsFingerprint!==revision.serviceTermsFingerprint)throw Error('MOVE_RESULT_NOT_PROVEN');
  const receipt=await claim.complete();
  await bridgePublishRescheduledEvent({schedulingPortHooks},transaction,{
    bookingId:booking.bookingId,bookingCode:booking.bookingCode,
    idempotencyKey:'member-booking.rescheduled:'+offerFingerprint,
  });
  return {receipt,replay:false as const};
}

