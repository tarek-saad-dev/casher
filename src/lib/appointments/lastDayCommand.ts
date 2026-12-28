/**
 * «آخر يوم ليه»: a barber leaves. After the chosen date he takes no bookings at
 * any branch. This only ends his branch assignments (EffectiveTo) and stops his
 * later one-day transfers; the employee record, attendance and pay stay with HR.
 * Every booking after that date is listed before confirming and then flagged
 * in «حجوزات تحتاج إجراء». Undo puts every row back as it was.
 */
import 'server-only';
import { createHash } from 'node:crypto';
import { getPool, sql } from '@/lib/db';
import { resolveEmployeeDayPlansBatch } from '@/lib/availability/resolveEmployeeDayPlan';
import { markBookingsActionRequired } from '@/lib/booking/affectedBookings';
import { normalizeBookingTimes } from '@/lib/bookingDateTime';
import { ACTIVE_BOOKING_BLOCK_STATUSES } from '@/lib/scheduleIntervals';
import { getCairoBusinessDate, SALON_TZ } from '@/lib/businessDate';
import { salonDateTimeToMs } from '@/lib/publicBookingHelpers';
import { invalidateEmployeeScheduleCaches } from '@/lib/hr/scheduleAvailabilityInvalidation';
import { AppointmentCommandError, COMMAND_LABEL_AR, type AppointmentCommand } from '@/lib/appointments/appointmentCommands';

type Db = Awaited<ReturnType<typeof getPool>>;
type LastDay = Extract<AppointmentCommand, { kind: 'last_day' }>;

export const LAST_DAY_REASON = 'LAST_DAY_PASSED';

type AssignmentRow = { id: number; branchId: number; effectiveFrom: string; effectiveTo: string | null };
type TransferRow = { id: number; workDate: string; toBranchId: number };

export type LastDaySnapshot = {
  assignments: Array<AssignmentRow & { action: 'end' | 'deactivate' }>;
  transfers: TransferRow[];
};

function addDays(d: string, n: number): string {
  const x = new Date(`${d}T12:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}

const iso = (v: unknown): string | null =>
  v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);

async function loadSnapshot(db: Db, empId: number, lastDate: string): Promise<LastDaySnapshot> {
  const a = await db
    .request()
    .input('e', sql.Int, empId)
    .input('d', sql.Date, lastDate)
    .query(`
      SELECT ID, BranchID, EffectiveFrom, EffectiveTo
      FROM dbo.TblEmpBranchAssignment
      WHERE EmpID = @e AND IsActive = 1 AND (EffectiveTo IS NULL OR EffectiveTo > @d)
      ORDER BY ID
    `);
  const assignments = (a.recordset as Array<Record<string, unknown>>).map((r) => {
    const effectiveFrom = iso(r.EffectiveFrom)!;
    return {
      id: Number(r.ID),
      branchId: Number(r.BranchID),
      effectiveFrom,
      effectiveTo: iso(r.EffectiveTo),
      action: (effectiveFrom > lastDate ? 'deactivate' : 'end') as 'end' | 'deactivate',
    };
  });
  let transfers: TransferRow[] = [];
  try {
    const t = await db
      .request()
      .input('e', sql.Int, empId)
      .input('d', sql.Date, lastDate)
      .query(`
        SELECT TransferID, WorkDate, ToBranchID FROM dbo.TblEmpTemporaryBranchTransfer
        WHERE EmpID = @e AND IsActive = 1 AND WorkDate > @d ORDER BY TransferID
      `);
    transfers = (t.recordset as Array<Record<string, unknown>>).map((r) => ({
      id: Number(r.TransferID),
      workDate: iso(r.WorkDate)!,
      toBranchId: Number(r.ToBranchID),
    }));
  } catch {
    /* optional table */
  }
  return { assignments, transfers };
}

type FutureBooking = {
  id: number;
  code: string | null;
  branchId: number;
  bookingDate: string;
  startMs: number;
  endMs: number;
  customerName: string | null;
};

/** Every active booking that starts after the last working day ends (04:00 the morning after). */
async function loadFutureBookings(db: Db, empId: number, lastDate: string): Promise<FutureBooking[]> {
  const statuses = ACTIVE_BOOKING_BLOCK_STATUSES.map((s) => `'${s}'`).join(',');
  const r = await db
    .request()
    .input('e', sql.Int, empId)
    .input('n', sql.Date, addDays(lastDate, 1))
    .query(`
      SELECT TOP 300 b.BookingID, b.BookingCode, b.BranchID, b.BookingDate, b.StartTime, b.EndTime,
        c.Name AS ClientName,
        ISNULL((SELECT SUM(bs.DurationMinutes) FROM dbo.BookingServices bs WHERE bs.BookingID = b.BookingID), 0) AS TotalDuration
      FROM dbo.Bookings b
      LEFT JOIN dbo.TblClient c ON c.ClientID = b.ClientID
      WHERE b.AssignedEmpID = @e AND b.BookingDate >= @n AND LOWER(b.Status) IN (${statuses})
      ORDER BY b.BookingDate, b.StartTime
    `);
  const cutoff = salonDateTimeToMs(addDays(lastDate, 1), '04:00', SALON_TZ);
  const out: FutureBooking[] = [];
  for (const row of r.recordset as Array<Record<string, unknown>>) {
    const t = normalizeBookingTimes(row.BookingDate, row.StartTime, row.EndTime, Number(row.TotalDuration) || 30, Number(row.BookingID));
    const startMs = new Date(t.startDateTimeCairo).getTime();
    if (startMs < cutoff) continue; // still part of the last working night
    out.push({
      id: Number(row.BookingID),
      code: row.BookingCode != null ? String(row.BookingCode) : null,
      branchId: Number(row.BranchID),
      bookingDate: iso(row.BookingDate)!,
      startMs,
      endMs: new Date(t.endDateTimeCairo).getTime(),
      customerName: row.ClientName != null ? String(row.ClientName) : null,
    });
  }
  return out;
}

export type LastDayPrepared = {
  preview: {
    command: LastDay;
    labelAr: string;
    branchId: number;
    date: string;
    employees: Array<{
      empId: number;
      empName: string | null;
      before: { isWorking: boolean; windows: Array<{ start: string; end: string; endDayOffset: 0 | 1 }>; reasonCode: string | null };
      after: { isWorking: boolean; windows: Array<{ start: string; end: string; endDayOffset: 0 | 1 }>; reasonCode: string | null };
    }>;
    affected: Array<{
      kind: 'booking';
      id: number;
      code: string | null;
      empId: number;
      empName: string | null;
      startIso: string;
      endIso: string;
      customerName: string | null;
      inService: boolean;
    }>;
    previewToken: string;
  };
  snapshot: LastDaySnapshot;
  bookings: FutureBooking[];
};

export async function prepareLastDay(cmd: LastDay, branchId: number): Promise<LastDayPrepared> {
  if (cmd.date < getCairoBusinessDate()) {
    throw new AppointmentCommandError('PAST_DATE', 'مينفعش تختار يوم فات');
  }
  const db = await getPool();
  const snapshot = await loadSnapshot(db, cmd.empId, cmd.date);
  if (!snapshot.assignments.length) {
    throw new AppointmentCommandError('EMPLOYEE_NOT_ASSIGNED', 'الحلاق ده مش مسجل في أي فرع بعد اليوم ده', 400);
  }
  const nextDay = addDays(cmd.date, 1);
  const plans = await resolveEmployeeDayPlansBatch({ branchId, empIds: [cmd.empId], businessDate: nextDay, source: 'operations' });
  const nameRow = await db.request().input('e', sql.Int, cmd.empId).query(`SELECT EmpName FROM dbo.TblEmp WHERE EmpID = @e`);
  const bookings: FutureBooking[] = await loadFutureBookings(db, cmd.empId, cmd.date);
  const plan = plans.get(cmd.empId);
  const nameRec = (nameRow.recordset as Array<{ EmpName: unknown }>)[0];
  const empName = nameRec?.EmpName != null ? String(nameRec.EmpName) : null;
  const before = {
    isWorking: !!plan?.isWorking,
    windows: (plan?.effectiveWindows ?? []).map((w: { start: string; end: string; endDayOffset: 0 | 1 }) => ({ start: w.start, end: w.end, endDayOffset: w.endDayOffset })),
    reasonCode: plan?.denyReasonCode ?? null,
  };
  const after = { isWorking: false, windows: [] as Array<{ start: string; end: string; endDayOffset: 0 | 1 }>, reasonCode: LAST_DAY_REASON };
  const affected = bookings.map((b) => ({
    kind: 'booking' as const,
    id: b.id,
    code: b.code,
    empId: cmd.empId,
    empName,
    startIso: new Date(b.startMs).toISOString(),
    endIso: new Date(b.endMs).toISOString(),
    customerName: b.customerName,
    inService: false,
  }));
  const previewToken = createHash('sha256')
    .update(JSON.stringify({ s: snapshot, a: affected.map((x) => [x.id, x.startIso]) }))
    .digest('hex')
    .slice(0, 32);
  return {
    preview: { command: cmd, labelAr: COMMAND_LABEL_AR.last_day, branchId, date: cmd.date, employees: [{ empId: cmd.empId, empName, before, after }], affected, previewToken },
    snapshot,
    bookings,
  };
}

function invalidateAhead(empId: number, fromDate: string, branchIds: number[]) {
  // The booking site looks 14 days ahead; refresh a month to be safe.
  for (let i = 0; i < 31; i++) {
    invalidateEmployeeScheduleCaches({ empId, workDate: addDays(fromDate, i), branchIds });
  }
}

export async function applyLastDay(args: {
  cmd: LastDay;
  branchId: number;
  actorUserId: number;
  previewToken: string;
}): Promise<{ changeId: number; markedBookings: number; preview: LastDayPrepared['preview'] }> {
  const prepared = await prepareLastDay(args.cmd, args.branchId);
  if (prepared.preview.previewToken !== args.previewToken) {
    throw new AppointmentCommandError('CHANGED_SINCE_PREVIEW', 'فيه حاجة اتغيرت من ساعة ما فتحت المراجعة. راجع تاني قبل التأكيد.', 409);
  }
  const db = await getPool();
  const exists = await db.request().query(
    `SELECT CASE WHEN OBJECT_ID(N'dbo.TblAppointmentChangeLog', N'U') IS NULL THEN 0 ELSE 1 END AS ok`,
  );
  if (Number(exists.recordset[0]?.ok) !== 1) {
    throw new AppointmentCommandError('INVALID_COMMAND', 'السجل مش متاح لسه', 409);
  }
  const { snapshot } = prepared;
  const tx = new sql.Transaction(db);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  let changeId: number;
  try {
    for (const a of snapshot.assignments) {
      const req = tx.request().input('id', sql.Int, a.id).input('d', sql.Date, args.cmd.date);
      const r = a.action === 'end'
        ? await req.query(`UPDATE dbo.TblEmpBranchAssignment SET EffectiveTo = @d WHERE ID = @id AND IsActive = 1 AND (EffectiveTo IS NULL OR EffectiveTo > @d)`)
        : await req.query(`UPDATE dbo.TblEmpBranchAssignment SET IsActive = 0 WHERE ID = @id AND IsActive = 1`);
      if (r.rowsAffected[0] !== 1) {
        throw new AppointmentCommandError('CHANGED_SINCE_PREVIEW', 'فروع الحلاق اتغيرت. راجع تاني قبل التأكيد.', 409);
      }
    }
    for (const t of snapshot.transfers) {
      await tx.request().input('id', sql.BigInt, t.id).query(`UPDATE dbo.TblEmpTemporaryBranchTransfer SET IsActive = 0 WHERE TransferID = @id AND IsActive = 1`);
    }
    const ins = await tx
      .request()
      .input('branchId', sql.Int, args.branchId)
      .input('empId', sql.Int, args.cmd.empId)
      .input('date', sql.Date, args.cmd.date)
      .input('command', sql.NVarChar(sql.MAX), JSON.stringify(args.cmd))
      .input('before', sql.NVarChar(sql.MAX), JSON.stringify(snapshot))
      .input('after', sql.NVarChar(sql.MAX), JSON.stringify(prepared.preview.employees.map((e) => ({ empId: e.empId, ...e.after }))))
      .input('affected', sql.Int, prepared.bookings.length)
      .input('refId', sql.BigInt, args.cmd.empId)
      .input('actor', sql.Int, args.actorUserId)
      .query(`
        INSERT INTO dbo.TblAppointmentChangeLog
          (BranchID, EmpID, BusinessDate, CommandKind, CommandJson, BeforeJson, AfterJson, AffectedCount, RefTable, RefID, CreatedByUserID)
        OUTPUT INSERTED.ChangeID
        VALUES (@branchId, @empId, @date, 'last_day', @command, @before, @after, @affected, 'TblEmpBranchAssignment', @refId, @actor)
      `);
    changeId = Number(ins.recordset[0]?.ChangeID);
    await tx.commit();
  } catch (err) {
    try { await tx.rollback(); } catch { /* ignore */ }
    throw err;
  }

  const groups = new Map<string, { branchId: number; date: string; ids: number[] }>();
  for (const b of prepared.bookings) {
    const key = `${b.branchId}|${b.bookingDate}`;
    const g = groups.get(key) ?? { branchId: b.branchId, date: b.bookingDate, ids: [] };
    g.ids.push(b.id);
    groups.set(key, g);
  }
  let markedBookings = 0;
  for (const g of groups.values()) {
    markedBookings += await markBookingsActionRequired({
      bookingIds: g.ids,
      reasonCode: 'SCHEDULE_CHANGED',
      sourceEvent: 'appointments:last_day',
      branchId: g.branchId,
      empId: args.cmd.empId,
      businessDate: g.date,
    });
  }
  invalidateAhead(args.cmd.empId, addDays(args.cmd.date, 1), [...new Set(snapshot.assignments.map((a) => a.branchId))]);
  return { changeId, markedBookings, preview: prepared.preview };
}

/** Put every assignment and transfer back as it was, unless HR changed it since. */
export async function undoLastDay(db: Db, args: { empId: number; lastDate: string; beforeJson: string }): Promise<void> {
  const snap = JSON.parse(args.beforeJson) as LastDaySnapshot;
  const tx = new sql.Transaction(db);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    for (const a of snap.assignments ?? []) {
      const req = tx.request().input('id', sql.Int, a.id).input('d', sql.Date, args.lastDate);
      if (a.action === 'end') {
        await req
          .input('to', sql.Date, a.effectiveTo)
          .query(`UPDATE dbo.TblEmpBranchAssignment SET EffectiveTo = @to WHERE ID = @id AND IsActive = 1 AND EffectiveTo = @d`);
      } else {
        await req.query(`UPDATE dbo.TblEmpBranchAssignment SET IsActive = 1 WHERE ID = @id AND IsActive = 0`);
      }
    }
    for (const t of snap.transfers ?? []) {
      await tx.request().input('id', sql.BigInt, t.id).query(`UPDATE dbo.TblEmpTemporaryBranchTransfer SET IsActive = 1 WHERE TransferID = @id AND IsActive = 0`);
    }
    await tx.commit();
  } catch (err) {
    try { await tx.rollback(); } catch { /* ignore */ }
    throw err;
  }
  invalidateAhead(args.empId, addDays(args.lastDate, 1), [...new Set((snap.assignments ?? []).map((a) => a.branchId))]);
}
