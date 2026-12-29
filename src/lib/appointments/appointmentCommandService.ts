/**
 * Appointments screen — server side of the commands.
 *
 * preview: the day before and after, computed with the real day-plan builder,
 *          and every booking, hold and queue ticket the change would leave
 *          outside working time.
 * apply:   writes through the existing services (one daily adjustment, or one
 *          branch-day row), refuses if the preview changed since the user saw
 *          it, flags affected bookings for the existing follow-up drawer, and
 *          records the change in the shared change log when its table exists.
 *          No customer message is sent from here.
 * undo:    cancels what a logged change wrote.
 */
import 'server-only';
import { createHash } from 'node:crypto';
import { getPool, sql } from '@/lib/db';
import {
  loadEmployeeDayPlanInputsBatch,
  resolveEmployeeDayPlansBatch,
  type EmployeeDayPlan,
  type EmployeeDayPlanBatchInputs,
} from '@/lib/availability/resolveEmployeeDayPlan';
import {
  createDailyAdjustment,
  cancelDailyAdjustment,
  DailyAdjustmentServiceError,
} from '@/lib/availability/dailyAdjustmentService';
import { markBookingsActionRequired } from '@/lib/booking/affectedBookings';
import { normalizeBookingTimes } from '@/lib/bookingDateTime';
import { ACTIVE_BOOKING_BLOCK_STATUSES } from '@/lib/scheduleIntervals';
import { listBookableEmployeeIdsForBranch } from '@/lib/branch/bookingQueueOwnership';
import { getCairoBusinessDate, SALON_TZ } from '@/lib/businessDate';
import { salonDateTimeToMs } from '@/lib/publicBookingHelpers';
import type { BranchDayHours } from '@/lib/availability/branchDayHours';
import { applyLastDay, prepareLastDay, undoLastDay } from '@/lib/appointments/lastDayCommand';
import { getBranchById } from '@/lib/branch/repository';
import { loadEmployeeDayPlanInputsBatch as loadInputsForBranch } from '@/lib/availability/loadEmployeeDayPlanInputsBatch';
import { splitDayTransferPlanningEnabled, splitDayTravelBufferMinutes } from '@/lib/availability/splitDayTransferPlanning';
import {
  cancelTemporaryBranchTransfer,
  createTemporaryBranchTransfer,
  previewTemporaryBranchTransfer,
} from '@/lib/hr/temporaryBranchTransfer';
import {
  AppointmentCommandError,
  COMMAND_LABEL_AR,
  findAffectedOccupancy,
  planAdjustmentForCommand,
  simulateDayPlan,
  splitDayPlan,
  type AppointmentCommand,
  type SplitDayCommand,
  type EmployeeCommand,
  type OccupiedInterval,
  type PlannedAdjustment,
} from '@/lib/appointments/appointmentCommands';

type Db = Awaited<ReturnType<typeof getPool>>;

type Env = Record<string, string | undefined>;

export function appointmentsPanelEnabled(env: Env = process.env): boolean {
  return env.APPOINTMENTS_PANEL_ENABLED === 'true';
}

function nextDate(d: string): string {
  const x = new Date(`${d}T12:00:00Z`);
  x.setUTCDate(x.getUTCDate() + 1);
  return x.toISOString().slice(0, 10);
}

export type PlanSummary = {
  isWorking: boolean;
  windows: Array<{ start: string; end: string; endDayOffset: 0 | 1 }>;
  /** Closed periods inside the working windows (a «بريك»), in salon time. */
  breaks?: Array<{ start: string; end: string; endDayOffset: 0 | 1 }>;
  reasonCode: string | null;
};

const salonClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: SALON_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function salonHhmm(ms: number): { date: string; hhmm: string } {
  const parts = salonClock.formatToParts(new Date(ms));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  const hh = get('hour') === '24' ? '00' : get('hour');
  return { date: `${get('year')}-${get('month')}-${get('day')}`, hhmm: `${hh}:${get('minute')}` };
}

/** Reason code of the time a split day spends at the other branch (not a break). */
export const SPLIT_DAY_AWAY = 'SPLIT_DAY_AWAY';

/** The blocked intervals that fall inside a working window, as salon-time windows. */
export function breaksForPlan(plan: Pick<EmployeeDayPlan, 'businessDate' | 'effectiveWindows' | 'effSched'>): NonNullable<PlanSummary['breaks']> {
  const blocks = plan.effSched?.blockedIntervals ?? [];
  if (!blocks.length || !plan.effectiveWindows.length) return [];
  const out: NonNullable<PlanSummary['breaks']> = [];
  for (const b of [...blocks].sort((x, y) => x.startMs - y.startMs)) {
    if (String(b.reason ?? '').includes(SPLIT_DAY_AWAY)) continue;
    for (const w of plan.effectiveWindows) {
      const startMs = Math.max(b.startMs, w.startMs);
      const endMs = Math.min(b.endMs, w.endMs);
      if (endMs <= startMs) continue;
      const end = salonHhmm(endMs);
      out.push({
        start: salonHhmm(startMs).hhmm,
        end: end.hhmm,
        endDayOffset: end.date > plan.businessDate ? 1 : 0,
      });
    }
  }
  return out;
}

function summarize(plan: EmployeeDayPlan): PlanSummary {
  const breaks = plan.isWorking ? breaksForPlan(plan) : [];
  return {
    isWorking: plan.isWorking,
    windows: plan.effectiveWindows.map((w) => ({ start: w.start, end: w.end, endDayOffset: w.endDayOffset })),
    ...(breaks.length ? { breaks } : {}),
    reasonCode: plan.denyReasonCode,
  };
}

export type AffectedItem = {
  kind: OccupiedInterval['kind'];
  id: number;
  code: string | null;
  empId: number;
  empName: string | null;
  startIso: string;
  endIso: string;
  customerName: string | null;
  inService: boolean;
};

export type AppointmentPreview = {
  command: AppointmentCommand;
  labelAr: string;
  branchId: number;
  date: string;
  employees: Array<{ empId: number; empName: string | null; before: PlanSummary; after: PlanSummary }>;
  affected: AffectedItem[];
  /** Hash of before/after/affected. apply refuses when it no longer matches. */
  previewToken: string;
};

async function loadOccupancy(db: Db, args: {
  branchId: number;
  empIds: number[];
  date: string;
}): Promise<OccupiedInterval[]> {
  if (!args.empIds.length) return [];
  const ids = args.empIds.filter((n) => Number.isInteger(n) && n > 0).join(',');
  const statuses = ACTIVE_BOOKING_BLOCK_STATUSES.map((s) => `'${s}'`).join(',');
  const out: OccupiedInterval[] = [];
  // Bookings on the business date, plus the night after (up to the 04:00 cutoff).
  const b = await db
    .request()
    .input('branchId', sql.Int, args.branchId)
    .input('d', sql.Date, args.date)
    .input('n', sql.Date, nextDate(args.date))
    .query(`
      SELECT b.BookingID, b.BookingCode, b.AssignedEmpID, b.BookingDate, b.StartTime, b.EndTime,
        c.Name AS ClientName,
        ISNULL((SELECT SUM(bs.DurationMinutes) FROM dbo.BookingServices bs WHERE bs.BookingID = b.BookingID), 0) AS TotalDuration
      FROM dbo.Bookings b
      LEFT JOIN dbo.TblClient c ON c.ClientID = b.ClientID
      WHERE b.BranchID = @branchId
        AND b.AssignedEmpID IN (${ids})
        AND b.BookingDate IN (@d, @n)
        AND LOWER(b.Status) IN (${statuses})
    `);
  // The operating day runs from 04:00 to 04:00 the next morning, salon time.
  const dayStart = salonDateTimeToMs(args.date, '04:00', SALON_TZ);
  const cutoff = salonDateTimeToMs(nextDate(args.date), '04:00', SALON_TZ);
  for (const r of b.recordset as Array<Record<string, unknown>>) {
    const t = normalizeBookingTimes(r.BookingDate, r.StartTime, r.EndTime, Number(r.TotalDuration) || 30, Number(r.BookingID));
    const startMs = new Date(t.startDateTimeCairo).getTime();
    const endMs = new Date(t.endDateTimeCairo).getTime();
    if (startMs < dayStart || startMs >= cutoff) continue;
    out.push({
      kind: 'booking',
      id: Number(r.BookingID),
      code: r.BookingCode != null ? String(r.BookingCode) : null,
      empId: Number(r.AssignedEmpID),
      startMs,
      endMs,
      customerName: r.ClientName != null ? String(r.ClientName) : null,
    });
  }
  // Active holds (customers in the middle of booking).
  try {
    const h = await db
      .request()
      .input('branchId', sql.Int, args.branchId)
      .input('d', sql.Date, args.date)
      .query(`
        IF OBJECT_ID(N'dbo.TblBookingHold', N'U') IS NOT NULL
          SELECT HoldID, EmpID, StartAt, EndAt FROM dbo.TblBookingHold
          WHERE BranchID = @branchId AND BusinessDate = @d AND Status = N'active'
            AND ExpiresAt > SYSUTCDATETIME() AND EmpID IN (${ids})
      `);
    for (const r of (h.recordset ?? []) as Array<Record<string, unknown>>) {
      out.push({
        kind: 'hold',
        id: Number(r.HoldID),
        code: null,
        empId: Number(r.EmpID),
        startMs: new Date(r.StartAt as string).getTime(),
        endMs: new Date(r.EndAt as string).getTime(),
        customerName: null,
      });
    }
  } catch {
    /* optional */
  }
  // Live queue tickets only matter today.
  if (args.date === getCairoBusinessDate()) {
    try {
      const q = await db
        .request()
        .input('branchId', sql.Int, args.branchId)
        .input('d', sql.Date, args.date)
        .query(`
          SELECT QueueTicketID, TicketCode, EmpID, Status,
            CASE WHEN COL_LENGTH('dbo.QueueTickets','EstimatedStartTime') IS NOT NULL THEN EstimatedStartTime ELSE NULL END AS EstimatedStartTime,
            ServiceStartedAt
          FROM dbo.QueueTickets
          WHERE BranchID = @branchId AND QueueDate = @d AND EmpID IN (${ids})
            AND LOWER(Status) IN ('waiting','called','in_service')
        `);
      for (const r of q.recordset as Array<Record<string, unknown>>) {
        const at = (r.ServiceStartedAt ?? r.EstimatedStartTime) as string | null;
        const startMs = at ? new Date(at).getTime() : Date.now();
        out.push({
          kind: 'queue',
          id: Number(r.QueueTicketID),
          code: r.TicketCode != null ? String(r.TicketCode) : null,
          empId: Number(r.EmpID),
          startMs,
          endMs: startMs + 30 * 60_000,
          customerName: null,
          inService: String(r.Status).toLowerCase() === 'in_service',
        });
      }
    } catch {
      /* optional */
    }
  }
  return out;
}

async function loadEmpNames(db: Db, empIds: number[]): Promise<Map<number, string>> {
  const map = new Map<number, string>();
  if (!empIds.length) return map;
  const r = await db.request().query(
    `SELECT EmpID, EmpName FROM dbo.TblEmp WHERE EmpID IN (${empIds.filter((n) => Number.isInteger(n)).join(',')})`,
  );
  for (const row of r.recordset as Array<{ EmpID: number; EmpName: string }>) {
    map.set(Number(row.EmpID), String(row.EmpName ?? ''));
  }
  return map;
}

const hhmm = (v: unknown): string | null => {
  if (v == null) return null;
  if (v instanceof Date) return v.toISOString().slice(11, 16);
  const m = String(v).match(/^(\d{2}):(\d{2})/);
  return m ? `${m[1]}:${m[2]}` : null;
};

/**
 * «جاي يوم إجازته»: the barber's own saved hours (TblEmp defaults), and only
 * when those are missing the branch's regular hours.
 */
async function ownHoursWindow(db: Db, empId: number, branchId: number): Promise<{ start: string; end: string }> {
  const r = await db
    .request()
    .input('e', sql.Int, empId)
    .input('b', sql.Int, branchId)
    .query(`
      SELECT
        (SELECT DefaultCheckInTime FROM dbo.TblEmp WHERE EmpID = @e) AS EmpIn,
        (SELECT DefaultCheckOutTime FROM dbo.TblEmp WHERE EmpID = @e) AS EmpOut,
        (SELECT DefaultOpenTime FROM dbo.TblBranch WHERE BranchID = @b) AS BrOpen,
        (SELECT DefaultCloseTime FROM dbo.TblBranch WHERE BranchID = @b) AS BrClose
    `);
  const row = (r.recordset[0] ?? {}) as Record<string, unknown>;
  const s = hhmm(row.EmpIn), e = hhmm(row.EmpOut);
  if (s && e && s !== e) return { start: s, end: e };
  const bs = hhmm(row.BrOpen), be = hhmm(row.BrClose);
  if (bs && be && bs !== be) return { start: bs, end: be };
  throw new AppointmentCommandError('INVALID_WINDOW', 'مفيش ساعات محفوظة للحلاق ده، اكتب الوقت', 400);
}

async function branchDayHoursTableExists(db: Db): Promise<boolean> {
  const r = await db.request().query(
    `SELECT CASE WHEN OBJECT_ID(N'dbo.TblBranchExceptionalHours', N'U') IS NULL THEN 0 ELSE 1 END AS ok`,
  );
  return Number(r.recordset[0]?.ok) === 1;
}

function tokenFor(p: Omit<AppointmentPreview, 'previewToken'>): string {
  return createHash('sha256')
    .update(JSON.stringify({ e: p.employees, a: p.affected.map((x) => [x.kind, x.id, x.startIso, x.endIso]) }))
    .digest('hex')
    .slice(0, 32);
}

type Prepared = {
  preview: AppointmentPreview;
  adjustment: PlannedAdjustment | null;
  branchDayHours: BranchDayHours | null;
  affectedRaw: OccupiedInterval[];
};

async function prepare(rawCmd: AppointmentCommand, branchId: number): Promise<Prepared> {
  if (rawCmd.date < getCairoBusinessDate()) {
    throw new AppointmentCommandError('PAST_DATE', 'مينفعش تغيّر يوم فات');
  }
  const db = await getPool();
  let cmd: AppointmentCommand = rawCmd;
  if (cmd.kind === 'extra_work' && cmd.useOwnHours && !cmd.windows.length) {
    cmd = { ...cmd, windows: [await ownHoursWindow(db, cmd.empId, branchId)] };
  }

  let empIds: number[];
  if (cmd.kind === 'branch_day') {
    empIds = await listBookableEmployeeIdsForBranch(branchId, cmd.date);
  } else {
    empIds = [cmd.empId];
  }

  const inputs: EmployeeDayPlanBatchInputs = await loadEmployeeDayPlanInputsBatch({
    branchId,
    empIds,
    businessDate: cmd.date,
  });

  let adjustment: PlannedAdjustment | null = null;
  let branchDayHours: BranchDayHours | null = null;
  if (cmd.kind === 'branch_day') {
    branchDayHours = cmd.closed
      ? { isClosed: true, openTime: null, closeTime: null, endDayOffset: 0 }
      : {
          isClosed: false,
          openTime: cmd.open ?? null,
          closeTime: cmd.close ?? null,
          endDayOffset: cmd.endDayOffset ?? ((cmd.close ?? '') <= (cmd.open ?? '') ? 1 : 0),
        };
  }

  const names = await loadEmpNames(db, empIds);
  const employees: AppointmentPreview['employees'] = [];
  const afterPlans = new Map<number, EmployeeDayPlan>();
  for (const empId of empIds) {
    const before = simulateDayPlan({ inputs, empId, branchId, businessDate: cmd.date });
    if (cmd.kind !== 'branch_day') {
      adjustment = planAdjustmentForCommand(cmd as EmployeeCommand, before, inputs.timezone);
    }
    const after = simulateDayPlan({
      inputs,
      empId,
      branchId,
      businessDate: cmd.date,
      adjustment,
      ...(branchDayHours ? { branchDayHours } : {}),
    });
    afterPlans.set(empId, after);
    employees.push({ empId, empName: names.get(empId) ?? null, before: summarize(before), after: summarize(after) });
  }

  const occupied = await loadOccupancy(db, { branchId, empIds, date: cmd.date });
  const affectedRaw: OccupiedInterval[] = [];
  for (const empId of empIds) {
    const after = afterPlans.get(empId)!;
    affectedRaw.push(...findAffectedOccupancy(after, occupied.filter((o) => o.empId === empId)));
  }
  const affected: AffectedItem[] = affectedRaw.map((o) => ({
    kind: o.kind,
    id: o.id,
    code: o.code,
    empId: o.empId,
    empName: names.get(o.empId) ?? null,
    startIso: new Date(o.startMs).toISOString(),
    endIso: new Date(o.endMs).toISOString(),
    customerName: o.customerName,
    inService: !!o.inService,
  }));

  const base = {
    command: cmd,
    labelAr: COMMAND_LABEL_AR[cmd.kind],
    branchId,
    date: cmd.date,
    employees,
    affected,
  };
  return { preview: { ...base, previewToken: tokenFor(base) }, adjustment, branchDayHours, affectedRaw };
}

export async function previewAppointmentCommand(args: {
  command: AppointmentCommand;
  branchId: number;
}): Promise<AppointmentPreview> {
  if (args.command.kind === 'last_day') return (await prepareLastDay(args.command, args.branchId)).preview;
  if (args.command.kind === 'split_day') return (await prepareSplitDay(args.command, args.branchId)).preview;
  return (await prepare(args.command, args.branchId)).preview;
}

export type AppointmentApplyResult = {
  ok: true;
  preview: AppointmentPreview;
  adjustmentId: number | null;
  branchDayHoursId: number | null;
  changeId: number | null;
  markedBookings: number;
};

async function insertBranchDayHours(db: Db, args: {
  branchId: number;
  date: string;
  hours: BranchDayHours;
  reason: string | null;
  actorUserId: number;
}): Promise<number> {
  const tx = new sql.Transaction(db);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    await tx
      .request()
      .input('b', sql.Int, args.branchId)
      .input('d', sql.Date, args.date)
      .input('actor', sql.Int, args.actorUserId)
      .query(`
        UPDATE dbo.TblBranchExceptionalHours WITH (UPDLOCK, HOLDLOCK)
        SET IsActive = 0, CancelledAt = SYSUTCDATETIME(), CancelledByUserID = @actor
        WHERE BranchID = @b AND BusinessDate = @d AND IsActive = 1
      `);
    const ins = await tx
      .request()
      .input('b', sql.Int, args.branchId)
      .input('d', sql.Date, args.date)
      .input('closed', sql.Bit, args.hours.isClosed ? 1 : 0)
      .input('open', sql.VarChar(5), args.hours.openTime)
      .input('close', sql.VarChar(5), args.hours.closeTime)
      .input('off', sql.TinyInt, args.hours.endDayOffset)
      .input('reason', sql.NVarChar(300), args.reason)
      .input('actor', sql.Int, args.actorUserId)
      .query(`
        INSERT INTO dbo.TblBranchExceptionalHours
          (BranchID, BusinessDate, IsClosed, OpenTime, CloseTime, EndDayOffset, ReasonText, IsActive, CreatedByUserID)
        OUTPUT INSERTED.ExceptionID
        VALUES (@b, @d, @closed,
          CASE WHEN @open IS NULL THEN NULL ELSE CAST(@open AS time) END,
          CASE WHEN @close IS NULL THEN NULL ELSE CAST(@close AS time) END,
          @off, @reason, 1, @actor)
      `);
    await tx.commit();
    return Number(ins.recordset[0]?.ExceptionID);
  } catch (err) {
    try { await tx.rollback(); } catch { /* ignore */ }
    throw err;
  }
}

async function changeLogTableExists(db: Db): Promise<boolean> {
  const r = await db.request().query(
    `SELECT CASE WHEN OBJECT_ID(N'dbo.TblAppointmentChangeLog', N'U') IS NULL THEN 0 ELSE 1 END AS ok`,
  );
  return Number(r.recordset[0]?.ok) === 1;
}

async function writeChangeLog(db: Db, args: {
  preview: AppointmentPreview;
  refTable: 'TblEmpDailyAdjustment' | 'TblBranchExceptionalHours' | 'TblEmpTemporaryBranchTransfer';
  refId: number;
  actorUserId: number;
  /** Replaces the after snapshot (split day keeps the ids it wrote here). */
  after?: unknown;
}): Promise<number | null> {
  if (!(await changeLogTableExists(db))) return null;
  const cmd = args.preview.command;
  const r = await db
    .request()
    .input('branchId', sql.Int, args.preview.branchId)
    .input('empId', sql.Int, cmd.kind === 'branch_day' ? null : cmd.empId)
    .input('date', sql.Date, args.preview.date)
    .input('kind', sql.VarChar(32), cmd.kind)
    .input('command', sql.NVarChar(sql.MAX), JSON.stringify(cmd))
    .input('before', sql.NVarChar(sql.MAX), JSON.stringify(args.preview.employees.map((e) => ({ empId: e.empId, ...e.before }))))
    .input('after', sql.NVarChar(sql.MAX), JSON.stringify(args.after ?? args.preview.employees.map((e) => ({ empId: e.empId, ...e.after }))))
    .input('affected', sql.Int, args.preview.affected.length)
    .input('refTable', sql.VarChar(64), args.refTable)
    .input('refId', sql.BigInt, args.refId)
    .input('actor', sql.Int, args.actorUserId)
    .query(`
      INSERT INTO dbo.TblAppointmentChangeLog
        (BranchID, EmpID, BusinessDate, CommandKind, CommandJson, BeforeJson, AfterJson, AffectedCount, RefTable, RefID, CreatedByUserID)
      OUTPUT INSERTED.ChangeID
      VALUES (@branchId, @empId, @date, @kind, @command, @before, @after, @affected, @refTable, @refId, @actor)
    `);
  return Number(r.recordset[0]?.ChangeID) || null;
}

export async function applyAppointmentCommand(args: {
  command: AppointmentCommand;
  branchId: number;
  actorUserId: number;
  previewToken: string;
}): Promise<AppointmentApplyResult> {
  if (args.command.kind === 'last_day') {
    const r = await applyLastDay({ cmd: args.command, branchId: args.branchId, actorUserId: args.actorUserId, previewToken: args.previewToken });
    return { ok: true, preview: r.preview, adjustmentId: null, branchDayHoursId: null, changeId: r.changeId, markedBookings: r.markedBookings };
  }
  if (args.command.kind === 'split_day') {
    return applySplitDay({ cmd: args.command, branchId: args.branchId, actorUserId: args.actorUserId, previewToken: args.previewToken });
  }
  const prepared = await prepare(args.command, args.branchId);
  if (prepared.preview.previewToken !== args.previewToken) {
    throw new AppointmentCommandError(
      'CHANGED_SINCE_PREVIEW',
      'فيه حاجة اتغيرت من ساعة ما فتحت المراجعة. راجع تاني قبل التأكيد.',
      409,
    );
  }
  const db = await getPool();
  const cmd = args.command;
  let adjustmentId: number | null = null;
  let branchDayHoursId: number | null = null;

  if (cmd.kind === 'branch_day') {
    if (!(await branchDayHoursTableExists(db))) {
      throw new AppointmentCommandError(
        'BRANCH_DAY_HOURS_UNAVAILABLE',
        'ساعات الفرع ليوم معين محتاجة تحديث قاعدة البيانات الأول',
        409,
      );
    }
    branchDayHoursId = await insertBranchDayHours(db, {
      branchId: args.branchId,
      date: cmd.date,
      hours: prepared.branchDayHours!,
      reason: cmd.note ?? null,
      actorUserId: args.actorUserId,
    });
    void import('@/lib/booking/cache/hotCacheInvalidateBestEffort')
      .then((m) => m.notifyHotBranchHours({ branchId: args.branchId, businessDates: [cmd.date], reason: 'appointments_branch_day' }))
      .catch(() => undefined);
  } else {
    const adj = prepared.adjustment!;
    try {
      const created = await createDailyAdjustment({
        branchId: args.branchId,
        empId: cmd.empId,
        businessDate: cmd.date,
        adjustmentType: adj.adjustmentType,
        reasonCode: adj.reasonCode,
        reasonText: adj.reasonText,
        source: 'operations',
        windows: adj.windows,
        createdBy: args.actorUserId,
      });
      adjustmentId = created.adjustmentId;
    } catch (err) {
      if (err instanceof DailyAdjustmentServiceError && err.code === 'EMPLOYEE_NOT_ASSIGNED') {
        throw new AppointmentCommandError('EMPLOYEE_NOT_ASSIGNED', err.message, 400);
      }
      throw err;
    }
  }

  // Flag affected bookings for the follow-up drawer; nothing is sent to customers here.
  let markedBookings = 0;
  const byEmp = new Map<number, number[]>();
  for (const a of prepared.affectedRaw) {
    if (a.kind !== 'booking') continue;
    byEmp.set(a.empId, [...(byEmp.get(a.empId) ?? []), a.id]);
  }
  for (const [empId, bookingIds] of byEmp) {
    markedBookings += await markBookingsActionRequired({
      bookingIds,
      reasonCode: cmd.kind === 'mark_out' ? 'EMPLOYEE_ABSENT' : cmd.kind === 'branch_day' ? 'BRANCH_CLOSED' : 'SCHEDULE_CHANGED',
      sourceEvent: `appointments:${cmd.kind}`,
      branchId: args.branchId,
      empId,
      businessDate: cmd.date,
    });
  }

  const changeId = await writeChangeLog(db, {
    preview: prepared.preview,
    refTable: branchDayHoursId != null ? 'TblBranchExceptionalHours' : 'TblEmpDailyAdjustment',
    refId: (branchDayHoursId ?? adjustmentId)!,
    actorUserId: args.actorUserId,
  });

  return { ok: true, preview: prepared.preview, adjustmentId, branchDayHoursId, changeId, markedBookings };
}

export async function undoAppointmentChange(args: {
  changeId: number;
  branchId: number;
  actorUserId: number;
}): Promise<{ ok: true }> {
  const db = await getPool();
  if (!(await changeLogTableExists(db))) {
    throw new AppointmentCommandError('INVALID_COMMAND', 'السجل مش متاح لسه', 409);
  }
  const r = await db
    .request()
    .input('id', sql.BigInt, args.changeId)
    .input('b', sql.Int, args.branchId)
    .query(`
      SELECT ChangeID, EmpID, CommandKind, BeforeJson, AfterJson, RefTable, RefID, BusinessDate, UndoneAt
      FROM dbo.TblAppointmentChangeLog WHERE ChangeID = @id AND BranchID = @b
    `);
  const row = r.recordset[0] as Record<string, unknown> | undefined;
  if (!row) throw new AppointmentCommandError('INVALID_COMMAND', 'التغيير ده مش موجود', 404);
  if (row.UndoneAt) throw new AppointmentCommandError('INVALID_COMMAND', 'التغيير ده اتلغى قبل كده', 409);
  const businessDate = String(row.BusinessDate instanceof Date ? (row.BusinessDate as Date).toISOString() : row.BusinessDate).slice(0, 10);
  if (businessDate < getCairoBusinessDate()) {
    throw new AppointmentCommandError('PAST_DATE', 'مينفعش تتراجع عن يوم فات');
  }
  if (row.CommandKind === 'last_day') {
    await undoLastDay(db, { empId: Number(row.EmpID), lastDate: businessDate, beforeJson: String(row.BeforeJson ?? '{}') });
  } else if (row.CommandKind === 'split_day') {
    await undoSplitDay(db, {
      branchId: args.branchId,
      empId: Number(row.EmpID),
      businessDate,
      transferId: Number(row.RefID),
      afterJson: String(row.AfterJson ?? '{}'),
      actorUserId: args.actorUserId,
    });
  } else if (row.RefTable === 'TblEmpDailyAdjustment') {
    await cancelDailyAdjustment({ branchId: args.branchId, adjustmentId: Number(row.RefID), cancelledBy: args.actorUserId });
  } else if (row.RefTable === 'TblBranchExceptionalHours') {
    await db
      .request()
      .input('id', sql.BigInt, Number(row.RefID))
      .input('b', sql.Int, args.branchId)
      .input('actor', sql.Int, args.actorUserId)
      .query(`
        UPDATE dbo.TblBranchExceptionalHours
        SET IsActive = 0, CancelledAt = SYSUTCDATETIME(), CancelledByUserID = @actor
        WHERE ExceptionID = @id AND BranchID = @b AND IsActive = 1
      `);
    void import('@/lib/booking/cache/hotCacheInvalidateBestEffort')
      .then((m) => m.notifyHotBranchHours({ branchId: args.branchId, businessDates: [businessDate], reason: 'appointments_branch_day_undo' }))
      .catch(() => undefined);
  }
  await db
    .request()
    .input('id', sql.BigInt, args.changeId)
    .input('actor', sql.Int, args.actorUserId)
    .query(`UPDATE dbo.TblAppointmentChangeLog SET UndoneAt = SYSUTCDATETIME(), UndoneByUserID = @actor WHERE ChangeID = @id AND UndoneAt IS NULL`);
  return { ok: true };
}

// ── «يومه بين الفرعين» ───────────────────────────────────────────────────────
/**
 * One trip in a day: he works at the home branch, goes to another branch for
 * a few hours, and may come back. Written as two daily adjustments at home
 * (the day's span, and the trip closed) plus one timed transfer, the same
 * transfer the transfer dialog saves, so attendance, payroll and booking all
 * follow it. One active transfer per barber per day: a second trip in the same
 * day is refused.
 */
const SPLIT_ALLOWED_TRANSFER_BLOCKERS = new Set([
  // Bookings at home are checked here, hour by hour, and listed in the review.
  'TEMPORARY_TRANSFER_HAS_SOURCE_BOOKINGS',
  // The transfer adds the destination assignment itself.
  'EMPLOYEE_NOT_ASSIGNED_TO_BRANCH',
  // A setup note only: every active barber can do every active service
  // (employeeServiceEligibility), so the other branch still books him.
  'EMPLOYEE_BOOKING_SERVICES_REQUIRED',
]);

type SplitPrepared = {
  preview: AppointmentPreview;
  span: PlannedAdjustment;
  trip: PlannedAdjustment;
  affectedRaw: OccupiedInterval[];
  forceSoftBlockers: boolean;
};

async function prepareSplitDay(cmd: SplitDayCommand, homeBranchId: number): Promise<SplitPrepared> {
  if (cmd.date < getCairoBusinessDate()) {
    throw new AppointmentCommandError('PAST_DATE', 'مينفعش تغيّر يوم فات');
  }
  if (cmd.toBranchId === homeBranchId) {
    throw new AppointmentCommandError('INVALID_COMMAND', 'اختار الفرع التاني');
  }
  if (!splitDayTransferPlanningEnabled()) {
    throw new AppointmentCommandError('TRANSFER_BLOCKED', 'تقسيم اليوم بين الفرعين محتاج تشغيل حجز النقل بالساعات الأول', 409);
  }
  const db = await getPool();
  const [home, dest, names, destRoster, homeInputs, destInputs] = await Promise.all([
    getBranchById(homeBranchId),
    getBranchById(cmd.toBranchId),
    loadEmpNames(db, [cmd.empId]),
    listBookableEmployeeIdsForBranch(cmd.toBranchId, cmd.date),
    loadInputsForBranch({ branchId: homeBranchId, empIds: [cmd.empId], businessDate: cmd.date }),
    loadInputsForBranch({ branchId: cmd.toBranchId, empIds: [cmd.empId], businessDate: cmd.date }),
  ]);
  if (!dest || !dest.isActive) throw new AppointmentCommandError('INVALID_COMMAND', 'الفرع التاني مش متاح');
  const tz = homeInputs.timezone;
  const plan = splitDayPlan({
    businessDate: cmd.date,
    home: cmd.home,
    away: cmd.away,
    bufferMinutes: splitDayTravelBufferMinutes(),
    timezone: tz,
  });
  const reasonText = cmd.note ?? null;
  const span: PlannedAdjustment = { adjustmentType: 'REPLACE_WINDOWS', windows: [plan.span], reasonCode: 'SPLIT_DAY_HOURS', reasonText };
  // No note on the trip, so the day line can tell it from a break.
  const trip: PlannedAdjustment = { adjustmentType: 'BLOCK_WINDOW', windows: [plan.trip], reasonCode: SPLIT_DAY_AWAY, reasonText: null };

  // The transfer service decides the source branch and what blocks the move.
  const transfer = await previewTemporaryBranchTransfer({
    empId: cmd.empId,
    workDate: cmd.date,
    toBranchId: cmd.toBranchId,
    startTime: cmd.away.start,
    endTime: cmd.away.end,
    hintFromBranchId: homeBranchId,
    callerHasSourceAccess: true,
    callerHasDestinationAccess: true,
  });
  if (transfer.sourceBranch && transfer.sourceBranch.branchId !== homeBranchId) {
    throw new AppointmentCommandError(
      'TRANSFER_BLOCKED',
      `جدوله الأساسي النهارده في ${transfer.sourceBranch.branchName}، اعمل التقسيم من هناك`,
      409,
    );
  }
  const hard = transfer.blockers.filter((b) => !SPLIT_ALLOWED_TRANSFER_BLOCKERS.has(b.code));
  if (hard.length) throw new AppointmentCommandError('TRANSFER_BLOCKED', hard[0].message, 409);
  if (transfer.activeTransfer) {
    throw new AppointmentCommandError(
      'TRANSFER_BLOCKED',
      'عنده نقل تاني متسجل في اليوم ده. ألغيه الأول من «انقل» وبعدين قسّم اليوم.',
      409,
    );
  }

  const homeBefore = simulateDayPlan({ inputs: homeInputs, empId: cmd.empId, branchId: homeBranchId, businessDate: cmd.date });
  const homeAfter = simulateDayPlan({
    inputs: homeInputs,
    empId: cmd.empId,
    branchId: homeBranchId,
    businessDate: cmd.date,
    moreAdjustments: [span, trip],
    // Same as the schedule loader with split-day planning: a timed transfer away
    // is carved from a worked day here.
    patchWindowsRow: (row) =>
      row?.isWorkingDay
        ? { ...row, transferOutRanges: [...(row.transferOutRanges ?? []), { start: cmd.away.start, end: cmd.away.end }] }
        : row,
  });
  // Not on the other branch's team that day: nothing there before the trip,
  // whatever an older weekly row says.
  const onDestTeam = destRoster.includes(cmd.empId);
  const destBefore = onDestTeam
    ? simulateDayPlan({ inputs: destInputs, empId: cmd.empId, branchId: cmd.toBranchId, businessDate: cmd.date })
    : null;
  const destAfter = simulateDayPlan({
    inputs: destInputs,
    empId: cmd.empId,
    branchId: cmd.toBranchId,
    businessDate: cmd.date,
    // Same as the schedule loader: a transfer in adds its hours to a weekly day
    // here, or is the whole day here.
    patchWindowsRow: (row) =>
      row?.isWorkingDay && row.startTime && row.endTime && row.source === 'BRANCH_WEEKLY'
        ? { ...row, transferInWindows: [...(row.transferInWindows ?? []), { start: cmd.away.start, end: cmd.away.end }] }
        : { isWorkingDay: true, startTime: cmd.away.start, endTime: cmd.away.end, source: 'TEMPORARY_TRANSFER' as const },
  });

  // Sanity: the destination must open exactly the hours away.
  const destMinutes = destAfter.effectiveWindows.reduce((n, w) => n + (w.endMs - w.startMs), 0)
    - (destBefore?.isWorking ? destBefore.effectiveWindows.reduce((n, w) => n + (w.endMs - w.startMs), 0) : 0);
  const awayMinutes = plan.awayMs.endMs - plan.awayMs.startMs;
  if (!destAfter.isWorking || destMinutes <= 0 || destMinutes > awayMinutes) {
    throw new AppointmentCommandError('TRANSFER_BLOCKED', `مش قادر أفتح ساعاته في ${dest.shortName || dest.branchName} بالأوقات دي`, 409);
  }

  const occupied = await loadOccupancy(db, { branchId: homeBranchId, empIds: [cmd.empId], date: cmd.date });
  const affectedRaw = findAffectedOccupancy(homeAfter, occupied);
  const name = names.get(cmd.empId) ?? null;
  const homeName = home?.shortName || home?.branchName || 'الفرع';
  const destName = dest.shortName || dest.branchName;
  const affected: AffectedItem[] = affectedRaw.map((o) => ({
    kind: o.kind,
    id: o.id,
    code: o.code,
    empId: o.empId,
    empName: name,
    startIso: new Date(o.startMs).toISOString(),
    endIso: new Date(o.endMs).toISOString(),
    customerName: o.customerName,
    inService: !!o.inService,
  }));
  const base = {
    command: cmd,
    labelAr: `${COMMAND_LABEL_AR.split_day}: ${destName}`,
    branchId: homeBranchId,
    date: cmd.date,
    employees: [
      { empId: cmd.empId, empName: `${name ?? `#${cmd.empId}`} في ${homeName}`, before: summarize(homeBefore), after: summarize(homeAfter) },
      {
        empId: cmd.empId,
        empName: `${name ?? `#${cmd.empId}`} في ${destName}`,
        before: destBefore ? summarize(destBefore) : { isWorking: false, windows: [], reasonCode: 'NOT_ON_BRANCH_TEAM' },
        after: summarize(destAfter),
      },
    ],
    affected,
  };
  return {
    preview: { ...base, previewToken: tokenFor(base) },
    span,
    trip,
    affectedRaw,
    forceSoftBlockers: transfer.blockers.length > 0,
  };
}

async function applySplitDay(args: {
  cmd: SplitDayCommand;
  branchId: number;
  actorUserId: number;
  previewToken: string;
}): Promise<AppointmentApplyResult> {
  const prepared = await prepareSplitDay(args.cmd, args.branchId);
  if (prepared.preview.previewToken !== args.previewToken) {
    throw new AppointmentCommandError('CHANGED_SINCE_PREVIEW', 'فيه حاجة اتغيرت من ساعة ما فتحت المراجعة. راجع تاني قبل التأكيد.', 409);
  }
  const db = await getPool();
  const cmd = args.cmd;
  const written: number[] = [];
  const undoWritten = async () => {
    for (const id of written.reverse()) {
      await cancelDailyAdjustment({ branchId: args.branchId, adjustmentId: id, cancelledBy: args.actorUserId }).catch(() => undefined);
    }
  };
  let transferId: number;
  try {
    for (const adj of [prepared.span, prepared.trip]) {
      const created = await createDailyAdjustment({
        branchId: args.branchId,
        empId: cmd.empId,
        businessDate: cmd.date,
        adjustmentType: adj.adjustmentType,
        reasonCode: adj.reasonCode,
        reasonText: adj.reasonText,
        source: 'operations',
        windows: adj.windows,
        createdBy: args.actorUserId,
      });
      written.push(created.adjustmentId);
    }
    const t = await createTemporaryBranchTransfer({
      empId: cmd.empId,
      fromBranchId: args.branchId,
      toBranchId: cmd.toBranchId,
      workDate: cmd.date,
      startTime: cmd.away.start,
      endTime: cmd.away.end,
      reason: cmd.note?.trim() || 'يومه بين الفرعين (من شاشة المواعيد)',
      createdByUserId: args.actorUserId,
      callerHasSourceAccess: true,
      callerHasDestinationAccess: true,
      forceDespiteBlockers: prepared.forceSoftBlockers,
    });
    transferId = t.transferId;
  } catch (err) {
    await undoWritten();
    if (err instanceof DailyAdjustmentServiceError && err.code === 'EMPLOYEE_NOT_ASSIGNED') {
      throw new AppointmentCommandError('EMPLOYEE_NOT_ASSIGNED', err.message, 400);
    }
    const e = err as { code?: string; message?: string };
    if (e?.code && typeof e.message === 'string') throw new AppointmentCommandError('TRANSFER_BLOCKED', e.message, 409);
    throw err;
  }

  let markedBookings = 0;
  const bookingIds = prepared.affectedRaw.filter((a) => a.kind === 'booking').map((a) => a.id);
  if (bookingIds.length) {
    markedBookings = await markBookingsActionRequired({
      bookingIds,
      reasonCode: 'SCHEDULE_CHANGED',
      sourceEvent: 'appointments:split_day',
      branchId: args.branchId,
      empId: cmd.empId,
      businessDate: cmd.date,
    });
  }
  const changeId = await writeChangeLog(db, {
    preview: prepared.preview,
    refTable: 'TblEmpTemporaryBranchTransfer',
    refId: transferId,
    actorUserId: args.actorUserId,
    after: {
      adjustmentIds: written,
      transferId,
      employees: prepared.preview.employees.map((e) => ({ empId: e.empId, ...e.after })),
    },
  });
  return { ok: true, preview: prepared.preview, adjustmentId: written[0] ?? null, branchDayHoursId: null, changeId, markedBookings };
}

async function undoSplitDay(db: Db, args: {
  branchId: number;
  empId: number;
  businessDate: string;
  transferId: number;
  afterJson: string;
  actorUserId: number;
}): Promise<void> {
  let adjustmentIds: number[] = [];
  try {
    const parsed = JSON.parse(args.afterJson) as { adjustmentIds?: unknown };
    if (Array.isArray(parsed.adjustmentIds)) adjustmentIds = parsed.adjustmentIds.map(Number).filter((n) => Number.isInteger(n) && n > 0);
  } catch {
    /* keep empty */
  }
  // Cancel the transfer only while it is still the day's active one.
  const active = await db
    .request()
    .input('empId', sql.Int, args.empId)
    .input('d', sql.Date, args.businessDate)
    .query(`SELECT TOP 1 TransferID FROM dbo.TblEmpTemporaryBranchTransfer
            WHERE EmpID = @empId AND WorkDate = @d AND IsActive = 1 ORDER BY TransferID DESC`);
  if (Number(active.recordset[0]?.TransferID) === args.transferId) {
    try {
      await cancelTemporaryBranchTransfer({
        empId: args.empId,
        workDate: args.businessDate,
        reason: 'تراجع عن «يومه بين الفرعين»',
        actorUserId: args.actorUserId,
      });
    } catch (err) {
      const e = err as { message?: string };
      throw new AppointmentCommandError('TRANSFER_BLOCKED', e?.message || 'مش قادر ألغي النقل', 409);
    }
  }
  for (const id of adjustmentIds) {
    await cancelDailyAdjustment({ branchId: args.branchId, adjustmentId: id, cancelledBy: args.actorUserId });
  }
}

const OUT_REASON_AR: Record<string, string> = { absence: 'غياب', sick: 'تعبان', leave: 'إجازة' };

/** «مش جاي: تعبان», so the team list shows why without opening anything. */
function changeLabelAr(kind: string, commandJson: unknown): string {
  const base = COMMAND_LABEL_AR[kind as AppointmentCommand['kind']] ?? kind;
  if (kind !== 'mark_out' || typeof commandJson !== 'string') return base;
  try {
    const reason = (JSON.parse(commandJson) as { reason?: unknown }).reason;
    return typeof reason === 'string' && OUT_REASON_AR[reason] ? `${base}: ${OUT_REASON_AR[reason]}` : base;
  } catch {
    return base;
  }
}

/** The day as the screen shows it: every barber at the branch with plan and changes. */
export async function readAppointmentsDay(args: { branchId: number; date: string }) {
  const db = await getPool();
  const empIds = await listBookableEmployeeIdsForBranch(args.branchId, args.date);
  const [plans, names] = await Promise.all([
    resolveEmployeeDayPlansBatch({ branchId: args.branchId, empIds, businessDate: args.date, source: 'operations' }),
    loadEmpNames(db, empIds),
  ]);
  let changes: Array<Record<string, unknown>> = [];
  if (await changeLogTableExists(db)) {
    const r = await db
      .request()
      .input('b', sql.Int, args.branchId)
      .input('d', sql.Date, args.date)
      .query(`
        SELECT ChangeID, EmpID, CommandKind, CommandJson, AffectedCount, CreatedByUserID,
          CONVERT(varchar(33), CreatedAt, 127) AS CreatedAt,
          CONVERT(varchar(33), UndoneAt, 127) AS UndoneAt
        FROM dbo.TblAppointmentChangeLog
        WHERE BranchID = @b AND BusinessDate = @d
        ORDER BY ChangeID DESC
      `);
    changes = r.recordset as Array<Record<string, unknown>>;
  }
  return {
    branchId: args.branchId,
    date: args.date,
    team: empIds.map((empId) => {
      const plan = plans.get(empId);
      return {
        empId,
        empName: names.get(empId) ?? null,
        plan: plan ? summarize(plan) : null,
        /** TEMPORARY_TRANSFER when the barber works here today on a transfer. */
        scheduleSource: plan?.baseScheduleSource ?? null,
        changes: changes
          .filter((c) => Number(c.EmpID) === empId)
          .map((c) => ({
            changeId: Number(c.ChangeID),
            kind: String(c.CommandKind),
            labelAr: changeLabelAr(String(c.CommandKind), c.CommandJson),
            affectedCount: Number(c.AffectedCount) || 0,
            createdAt: c.CreatedAt ? String(c.CreatedAt) : null,
            undoneAt: c.UndoneAt ? String(c.UndoneAt) : null,
          })),
      };
    }),
    branchChanges: changes
      .filter((c) => c.EmpID == null)
      .map((c) => ({ changeId: Number(c.ChangeID), kind: String(c.CommandKind), undoneAt: c.UndoneAt ? String(c.UndoneAt) : null })),
  };
}
