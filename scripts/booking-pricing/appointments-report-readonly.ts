#!/usr/bin/env npx tsx
/**
 * Appointments screen (Operations), read only, on the VPS.
 *   1. For each branch with recent bookings, reads the team's day exactly as the screen does
 *      (today and tomorrow) and runs a preview of every command kind for one barber, without
 *      applying anything.
 *   2. Counts what the screen wrote since it went live: change log, daily adjustments,
 *      branch day hours, bookings flagged for follow-up.
 * Prints counts, codes and times only: no names, phones, customer or booking ids. No writes.
 */
import path from 'path';
import Module from 'module';
import dotenv from 'dotenv';

dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });
dotenv.config({ path: path.join(__dirname, '..', '..', '.env.local'), override: true });
const moduleWithLoad = Module as unknown as { _load: (request: string, parent: unknown, isMain: boolean) => unknown };
const originalModuleLoad = moduleWithLoad._load;
moduleWithLoad._load = function patchedLoad(request: string, parent: unknown, isMain: boolean) {
  if (request === 'server-only') return {};
  return originalModuleLoad.call(moduleWithLoad, request, parent, isMain);
};

const LIVE_SINCE = '2026-12-28T17:00:00';
const DEPLOYED_AT = '2026-12-29T19:45:00';

function addMinutes(hhmm: string, minutes: number): string {
  const [h, m] = hhmm.split(':').map(Number);
  const t = (((h * 60 + m + minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}

function nextDate(d: string): string {
  const x = new Date(`${d}T12:00:00Z`);
  x.setUTCDate(x.getUTCDate() + 1);
  return x.toISOString().slice(0, 10);
}

async function main() {
  const { getPool, closePool } = await import('../../src/lib/db');
  const { getCairoBusinessDate } = await import('../../src/lib/businessDate');
  const svc = await import('../../src/lib/appointments/appointmentCommandService');
  let failures = 0;
  try {
    const pool = await getPool();
    const id = await pool.request().query<{ Db: string; Compat: number }>(
      'SELECT DB_NAME() AS Db, (SELECT compatibility_level FROM sys.databases WHERE name = DB_NAME()) AS Compat');
    console.log(`Database: ${id.recordset[0]?.Db} (compatibility ${id.recordset[0]?.Compat})`);
    for (const n of ['APPOINTMENTS_PANEL_ENABLED', 'SPLIT_DAY_TRANSFER_PLANNING_ENABLED', 'BRANCH_DAY_HOURS_ENABLED']) {
      console.log(`Switch ${n}: ${process.env[n] === 'true' ? 'on' : 'off'}`);
    }
    const today = getCairoBusinessDate();
    console.log(`Cairo business date: ${today}`);

    const branches = await pool.request().query<{ BranchID: number }>(`
      SELECT DISTINCT l.LegacyBranchId AS BranchID
      FROM dbo.Location l
      WHERE EXISTS (SELECT 1 FROM dbo.Bookings b WHERE b.BranchID = l.LegacyBranchId
        AND b.BookingDate >= DATEADD(DAY, -30, CAST(GETDATE() AS DATE)))
      ORDER BY l.LegacyBranchId`);

    console.log('\n== 1. The screen, read and preview (nothing applied)');
    for (const br of branches.recordset) {
      for (const date of [today, nextDate(today)]) {
        const t0 = Date.now();
        try {
          const day = await svc.readAppointmentsDay({ branchId: br.BranchID, date });
          const ms = Date.now() - t0;
          const working = day.team.filter((m) => m.plan?.isWorking).length;
          const noPlan = day.team.filter((m) => !m.plan).length;
          const reasons: Record<string, number> = {};
          for (const m of day.team) {
            if (m.plan && !m.plan.isWorking) reasons[m.plan.reasonCode ?? 'none'] = (reasons[m.plan.reasonCode ?? 'none'] ?? 0) + 1;
          }
          const changes = day.team.reduce((s, m) => s + m.changes.length, 0) + day.branchChanges.length;
          const split = day.team.filter((m) => (m.plan?.windows.length ?? 0) > 1).length;
          const overnight = day.team.filter((m) => m.plan?.windows.some((w) => w.endDayOffset === 1)).length;
          console.log(`Branch ${br.BranchID} ${date}: team ${day.team.length}, working ${working}, not working ${day.team.length - working - noPlan} ${JSON.stringify(reasons)}, no plan ${noPlan}, split days ${split}, past midnight ${overnight}, logged changes ${changes} (${ms} ms)`);
        } catch (err) {
          failures++;
          console.log(`Branch ${br.BranchID} ${date}: READ FAILED ${(err as Error)?.message?.slice(0, 200)}`);
        }
      }

      // Previews for one working barber and one who is off, tomorrow (so no "past" or cashier limits matter).
      const date = nextDate(today);
      let day: Awaited<ReturnType<typeof svc.readAppointmentsDay>>;
      try { day = await svc.readAppointmentsDay({ branchId: br.BranchID, date }); } catch { continue; }
      const on = day.team.find((m) => m.plan?.isWorking && m.plan.windows.length);
      const off = day.team.find((m) => m.plan && !m.plan.isWorking);
      const cmds: Array<{ label: string; cmd: Parameters<typeof svc.previewAppointmentCommand>[0]['command'] }> = [];
      if (on?.plan) {
        const w = on.plan.windows[0];
        const last = on.plan.windows[on.plan.windows.length - 1];
        cmds.push({ label: 'mark_out', cmd: { kind: 'mark_out', empId: on.empId, date, reason: 'absence' } });
        cmds.push({ label: 'late_start +60', cmd: { kind: 'late_start', empId: on.empId, date, start: addMinutes(w.start, 60) } });
        cmds.push({ label: 'early_leave -60', cmd: { kind: 'early_leave', empId: on.empId, date, end: addMinutes(last.end, -60), endDayOffset: last.endDayOffset } });
        cmds.push({ label: 'block_time 1h', cmd: { kind: 'block_time', empId: on.empId, date, windows: [{ start: addMinutes(w.start, 120), end: addMinutes(w.start, 180) }] } });
        cmds.push({ label: 'set_day_hours', cmd: { kind: 'set_day_hours', empId: on.empId, date, windows: [{ start: addMinutes(w.start, 30), end: addMinutes(w.start, 300) }] } });
        cmds.push({ label: 'last_day', cmd: { kind: 'last_day', empId: on.empId, date } });
      }
      if (on?.plan) {
        const w = on.plan.windows[0];
        const last = on.plan.windows[on.plan.windows.length - 1];
        const other = branches.recordset.map((x) => x.BranchID).find((id) => id !== br.BranchID && [1, 3].includes(id));
        if (other) {
          cmds.push({ label: `split_day to ${other} (own span, away start+3h..end-2h)`, cmd: { kind: 'split_day', empId: on.empId, date, toBranchId: other, home: { start: w.start, end: last.end }, away: { start: addMinutes(w.start, 180), end: addMinutes(last.end, -120) } } });
          cmds.push({ label: `split_day to ${other} (13:00-02:00, away 16:00-00:00)`, cmd: { kind: 'split_day', empId: on.empId, date, toBranchId: other, home: { start: '13:00', end: '02:00' }, away: { start: '16:00', end: '00:00' } } });
        }
      }
      if (off) cmds.push({ label: 'extra_work own hours', cmd: { kind: 'extra_work', empId: off.empId, date, windows: [], useOwnHours: true } });
      cmds.push({ label: 'branch_day closed', cmd: { kind: 'branch_day', date, closed: true } });
      cmds.push({ label: 'branch_day other hours', cmd: { kind: 'branch_day', date, closed: false, open: '14:00', close: '23:00' } });
      for (const c of cmds) {
        const t0 = Date.now();
        try {
          const p = await svc.previewAppointmentCommand({ command: c.cmd, branchId: br.BranchID });
          const changed = p.employees.filter((e) => JSON.stringify(e.before) !== JSON.stringify(e.after)).length;
          if (c.cmd.kind === 'split_day') {
            for (const [i, e] of p.employees.entries()) {
              const fmt = (x: { isWorking: boolean; windows: Array<{ start: string; end: string }>; reasonCode: string | null }) =>
                x.isWorking ? x.windows.map((ww) => `${ww.start}-${ww.end}`).join(' + ') : `off(${x.reasonCode})`;
              console.log(`    ${i === 0 ? 'home' : 'away'}: ${fmt(e.before)}  ->  ${fmt(e.after)}`);
            }
          }
          console.log(`  preview ${c.label}: ok, ${p.employees.length} barber(s), ${changed} changed, ${p.affected.length} affected (${Date.now() - t0} ms)`);
        } catch (err) {
          const e = err as { code?: string; message?: string };
          if (e?.code) console.log(`  preview ${c.label}: refused ${e.code}${c.cmd.kind === 'split_day' ? ` (${e.message})` : ''}`);
          else { failures++; console.log(`  preview ${c.label}: FAILED ${e?.message?.slice(0, 200)}`); }
        }
      }
    }

    console.log('\n== 1b. Which branches the two-branch screen shows each user (user ids only)');
    try {
      const scope = await import('../../src/lib/appointments/appointmentsBranchScope');
      const { listActiveBranches } = await import('../../src/lib/branch/repository');
      const active = await listActiveBranches();
      console.log(`Active branches: ${active.map((b) => `${b.branchId}:${b.lifecycleStatus}`).join(', ')}`);
      const rows = await pool.request().query<{ UserID: number; BranchID: number }>(`
        SELECT a.UserID, a.BranchID
        FROM dbo.TblUserBranchAccess a JOIN dbo.TblUser u ON u.UserID = a.UserID
        WHERE a.IsActive = 1 AND a.CanOperate = 1 AND ISNULL(u.isDeleted, 0) = 0`);
      const tally: Record<string, number> = {};
      for (const r of rows.recordset) {
        const b = Number(r.BranchID);
        const list = await scope.listAppointmentsBranches(
          { userId: Number(r.UserID), branchId: b, branchCode: '', branchName: `b${b}`, shortName: null, timeZone: 'Africa/Cairo', businessDayCutoffTime: '04:00', canOperate: true, canViewReports: true, canSwitch: true },
          false,
        );
        const key = `active ${b} -> [${list.map((x) => x.branchId).join(',')}]`;
        tally[key] = (tally[key] ?? 0) + 1;
      }
      for (const [k, n] of Object.entries(tally)) console.log(`  ${k}: ${n} user(s)`);
    } catch (err) {
      failures++;
      console.log(`Branch scope FAILED ${(err as Error)?.message?.slice(0, 200)}`);
    }

    console.log('\n== 1c. Services saved for booking (assignment notes), barbers of branches 1 and 3');
    try {
      const r = await pool.request().query(`
        SELECT a.BranchID, COUNT(DISTINCT a.EmpID) AS Barbers,
          COUNT(DISTINCT CASE WHEN a.Notes LIKE N'%services:[0-9]%' THEN a.EmpID END) AS WithServices
        FROM dbo.TblEmpBranchAssignment a
        WHERE a.IsActive = 1 AND a.BranchID IN (1, 3)
          AND a.EffectiveFrom <= CAST(GETDATE() AS DATE) AND (a.EffectiveTo IS NULL OR a.EffectiveTo >= CAST(GETDATE() AS DATE))
        GROUP BY a.BranchID`);
      for (const row of r.recordset) console.log(`  ${JSON.stringify(row)}`);
      const both = await pool.request().query(`
        SELECT COUNT(*) AS N FROM (
          SELECT a.EmpID FROM dbo.TblEmpBranchAssignment a
          WHERE a.IsActive = 1 AND a.BranchID IN (1, 3) AND a.Notes LIKE N'%services:[0-9]%'
            AND a.EffectiveFrom <= CAST(GETDATE() AS DATE) AND (a.EffectiveTo IS NULL OR a.EffectiveTo >= CAST(GETDATE() AS DATE))
          GROUP BY a.EmpID) x`);
      console.log(`  barbers with services saved at 1 or 3: ${both.recordset[0]?.N}`);
    } catch (err) {
      console.log(`  services query failed ${(err as Error)?.message?.slice(0, 160)}`);
    }

    console.log(`\n== 2. Writes since ${LIVE_SINCE} UTC`);
    const q = async (label: string, text: string) => {
      try {
        const r = await pool.request().query(text);
        console.log(`${label}:`);
        if (!r.recordset.length) console.log('  none');
        for (const row of r.recordset) console.log(`  ${JSON.stringify(row)}`);
      } catch (err) {
        failures++;
        console.log(`${label}: QUERY FAILED ${(err as Error)?.message?.slice(0, 200)}`);
      }
    };
    await q('Change log by branch, kind', `
      SELECT BranchID, CommandKind, COUNT(*) AS N, SUM(CASE WHEN UndoneAt IS NULL THEN 0 ELSE 1 END) AS Undone,
        SUM(AffectedCount) AS Affected, MIN(BusinessDate) AS FirstDay, MAX(BusinessDate) AS LastDay,
        CONVERT(varchar(19), MAX(CreatedAt), 126) AS LastAtUtc
      FROM dbo.TblAppointmentChangeLog WHERE CreatedAt >= '${LIVE_SINCE}'
      GROUP BY BranchID, CommandKind ORDER BY BranchID, CommandKind`);
    await q('Daily adjustments by branch, source, type', `
      SELECT BranchID, Source, AdjustmentType, ReasonCode, COUNT(*) AS N, SUM(CASE WHEN IsActive = 1 THEN 1 ELSE 0 END) AS Active
      FROM dbo.TblEmpDailyAdjustment WHERE CreatedAt >= '${LIVE_SINCE}'
      GROUP BY BranchID, Source, AdjustmentType, ReasonCode ORDER BY BranchID, Source`);
    await q('Branch day hours rows', `
      SELECT BranchID, COUNT(*) AS N, SUM(CASE WHEN IsActive = 1 THEN 1 ELSE 0 END) AS Active
      FROM dbo.TblBranchExceptionalHours WHERE CreatedAt >= '${LIVE_SINCE}' GROUP BY BranchID`);
    await q('Bookings flagged for follow-up', `
      SELECT BranchID, SourceEvent, ReasonCode, Status, COUNT(*) AS N
      FROM dbo.TblBookingActionRequired WHERE CreatedAt >= '${LIVE_SINCE}'
      GROUP BY BranchID, SourceEvent, ReasonCode, Status ORDER BY BranchID`);
    await q('Temporary transfers created', `
      SELECT COUNT(*) AS N FROM dbo.TblEmpTemporaryBranchTransfer WHERE CreatedAt >= '${LIVE_SINCE}'`);
  } finally {
    await closePool().catch(() => undefined);
  }
  console.log(`\nFailures: ${failures}`);
  if (failures) process.exitCode = 1;
}

main().catch((err) => {
  console.error('Report failed:', (err as Error)?.message);
  process.exit(1);
});
