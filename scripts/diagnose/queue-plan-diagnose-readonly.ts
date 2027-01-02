#!/usr/bin/env npx tsx
/**
 * Read only. Why does "إنشاء دور" refuse a barber the board shows as free?
 * For each active barber today: board day status (per branch) vs queue planner result,
 * plus the engine with and without the barber's branch. Staff ids/first names and times only.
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

async function main() {
  const { getPool, closePool } = await import('../../src/lib/db');
  const { getCairoBusinessDate } = await import('../../src/lib/businessDate');
  const { getBarbersDayStatus } = await import('../../src/lib/availabilityEngine');
  const { listAvailableBookingSlots } = await import('../../src/lib/bookingAvailabilityEngine');
  const { planQueueForBarber } = await import('../../src/lib/operationsQueuePlanCore');
  const { loadWorkingWindowsBatch } = await import('../../src/lib/availability/loadWorkingWindowsBatch');
  try {
    const pool = await getPool();
    const today = getCairoBusinessDate();
    const now = new Date();
    console.log(`Now ${now.toISOString()} business date ${today}`);
    for (const n of ['SPLIT_DAY_TRANSFER_PLANNING_ENABLED', 'BRANCH_DAY_HOURS_ENABLED', 'APPOINTMENTS_PANEL_ENABLED']) {
      console.log(`Switch ${n}: ${process.env[n] ?? '(unset)'}`);
    }
    const svc = await pool.request().query(`
      SELECT TOP 10 ProID, ProName FROM dbo.TblPro WHERE ProName LIKE N'%دقن%' OR ProName LIKE N'%Beard%' ORDER BY ProID`);
    console.log('Services like شعر ودقن:', JSON.stringify(svc.recordset));
    const pick = (svc.recordset as Array<{ ProID: number; ProName: string }>).find((r) => /شعر\s*و\s*دقن|Haircut\s*&\s*Beard/i.test(r.ProName)) ?? svc.recordset[0];
    const serviceId = Number(process.env.DIAG_SERVICE_ID || pick?.ProID);
    console.log('Using service', serviceId);
    const focus = [18, 12];
    const q = await pool.request().input('day', today).query(`
      SELECT QueueTicketID, EmpID, BranchID, Status, CreatedTime, EstimatedStartTime, ServiceStartedAt, QueueDate
      FROM dbo.QueueTickets WHERE QueueDate = @day AND EmpID IN (${focus.join(',')}) ORDER BY EmpID, QueueTicketID`);
    console.log('Queue tickets today (focus):', JSON.stringify(q.recordset));
    const bk = await pool.request().input('day', today).query(`
      SELECT BookingID, AssignedEmpID, BranchID, Status, StartTime, EndTime FROM dbo.Bookings
      WHERE BookingDate = @day AND AssignedEmpID IN (${focus.join(',')}) ORDER BY AssignedEmpID, StartTime`);
    console.log('Bookings today (focus):', JSON.stringify(bk.recordset));

    const dow = new Date(`${today}T12:00:00Z`).getDay();
    const emps = await pool.request().input('day', today).query(`
      SELECT DISTINCT a.EmpID, e.EmpName, a.BranchID, a.EffectiveFrom, a.EffectiveTo
      FROM dbo.TblEmpBranchAssignment a JOIN dbo.TblEmp e ON e.EmpID = a.EmpID
      WHERE a.IsActive = 1 AND a.EffectiveFrom <= @day AND (a.EffectiveTo IS NULL OR a.EffectiveTo >= @day)
        AND a.BranchID IN (1,3)
      ORDER BY a.EmpID`);
    const byEmp = new Map<number, { name: string; branches: number[] }>();
    for (const r of emps.recordset) {
      const x = byEmp.get(r.EmpID) ?? { name: String(r.EmpName).split(' ')[0], branches: [] };
      x.branches.push(Number(r.BranchID));
      byEmp.set(Number(r.EmpID), x);
    }
    const ids = [...byEmp.keys()];
    const statusB1 = await getBarbersDayStatus(ids, today, { isToday: true, branchId: 1 });
    const statusB3 = await getBarbersDayStatus(ids, today, { isToday: true, branchId: 3 });
    const winNone = await loadWorkingWindowsBatch(pool, ids, dow, { workDate: today });
    const win1 = await loadWorkingWindowsBatch(pool, ids, dow, { workDate: today, branchId: 1 });
    const win3 = await loadWorkingWindowsBatch(pool, ids, dow, { workDate: today, branchId: 3 });

    const xfer = await pool.request().input('day', today).query(`
      SELECT EmpID, FromBranchID, ToBranchID, StartTime, EndTime, IsActive FROM dbo.TblEmpTemporaryBranchTransfer
      WHERE WorkDate = @day`);
    console.log('Transfers today:', JSON.stringify(xfer.recordset));
    try {
      const adj = await pool.request().input('day', today).query(`
        SELECT * FROM dbo.TblEmpDailyAdjustment WHERE BusinessDate = @day`);
      console.log('Daily adjustments today:', adj.recordset.length, JSON.stringify(adj.recordset.map((r: Record<string, unknown>) => ({ EmpID: r.EmpID, BranchID: r.BranchID, Type: r.AdjustmentType ?? r.Kind ?? r.Type, Status: r.Status }))));
    } catch (e) { console.log('Daily adjustments read failed:', (e as Error).message); }
    try {
      const att = await pool.request().input('day', today).query(`
        SELECT TOP 50 * FROM dbo.TblEmpAttendance WHERE WorkDate = @day`);
      console.log('Attendance rows today:', att.recordset.length, JSON.stringify(att.recordset.map((r: Record<string, unknown>) => ({ EmpID: r.EmpID, Status: r.Status, In: r.CheckInTime ?? r.CheckIn, Out: r.CheckOutTime ?? r.CheckOut, BranchID: r.BranchID }))));
    } catch (e) { console.log('Attendance read failed:', (e as Error).message); }

    for (const id of ids) {
      const e = byEmp.get(id)!;
      const s1 = statusB1.get(id); const s3 = statusB3.get(id);
      const fmt = (s: typeof s1) => s ? `working=${s.isWorkingDay} absent=${s.isAbsent} ${s.effectiveStart}-${s.effectiveEnd} now=${s.currentAvailabilityStatus}` : 'none';
      const w = (m: Map<number, { isWorkingDay: boolean; startTime: string | null; endTime: string | null; source?: string }>) => {
        const r = m.get(id); return r ? `${r.isWorkingDay ? 'work' : 'off'} ${r.startTime}-${r.endTime} ${r.source}` : 'none';
      };
      console.log(`\nEMP ${id} ${e.name} assigned ${e.branches.join(',')}`);
      console.log(`  board status b1: ${fmt(s1)} | b3: ${fmt(s3)}`);
      console.log(`  weekly window none: ${w(winNone)} | b1: ${w(win1)} | b3: ${w(win3)}`);
      if (!(s1?.isWorkingDay || s3?.isWorkingDay)) continue;
      for (const b of [undefined, 1, 3] as const) {
        try {
          const r = await listAvailableBookingSlots({ date: today, serviceIds: [serviceId], mode: 'specific', empId: id, source: 'operations', branchId: b ?? null });
          const future = r.availableSlots.filter((x) => new Date(x.startAt).getTime() >= now.getTime());
          if (false) { const { availableSlots, ...rest } = r as unknown as Record<string, unknown> & { availableSlots: unknown[] }; console.log('  engine raw (no slots):', JSON.stringify(rest).slice(0, 3000)); }
          console.log(`  engine branch=${b ?? 'none'}: slots=${r.availableSlots.length} future=${future.length} first=${future[0]?.startAt ?? '-'} last=${future[future.length - 1]?.startAt ?? '-'} reason=${(r as { noSlotsReason?: string }).noSlotsReason ?? ''}`);
        } catch (err) { console.log(`  engine branch=${b ?? 'none'} error: ${(err as Error).message}`); }
      }
      try {
        const boardBranch = s3?.isWorkingDay && !s1?.isWorkingDay ? 3 : s1?.isWorkingDay && !s3?.isWorkingDay ? 1 : e.branches[0];
        const p = await planQueueForBarber({ empId: id, serviceIds: [serviceId], date: today, requestedFrom: now.toISOString(), branchId: boardBranch });
        console.log(`  planner (fixed, branch ${boardBranch}): available=${p.available} ${p.available ? `${p.expectedStartAt}-${p.expectedEndAt} (${p.totalDurationMinutes} min)` : p.message}`);
      } catch (err) { console.log(`  planner error: ${(err as Error).message}`); }
    }
  } finally {
    await closePool();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
