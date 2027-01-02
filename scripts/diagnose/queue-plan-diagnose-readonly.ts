#!/usr/bin/env npx tsx
/** Read only: what the Operations board lane word says now for each barber, both branches. */
import path from 'path';
import Module from 'module';
import dotenv from 'dotenv';
dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });
dotenv.config({ path: path.join(__dirname, '..', '..', '.env.local'), override: true });
const m = Module as unknown as { _load: (r: string, p: unknown, i: boolean) => unknown };
const o = m._load;
m._load = function (r: string, p: unknown, i: boolean) { if (r === 'server-only') return {}; return o.call(m, r, p, i); };
async function main() {
  const { closePool } = await import('../../src/lib/db');
  const { getCairoBusinessDate } = await import('../../src/lib/businessDate');
  const { loadFlowBoardForBranch } = await import('../../src/lib/operations/loadFlowBoardForBranch');
  const { getLaneAvailability } = await import('../../src/lib/operations/barberLaneAvailability');
  try {
    const today = getCairoBusinessDate();
    console.log('Now', new Date().toISOString(), today);
    for (const branchId of [1, 3]) {
      const board = await loadFlowBoardForBranch({ branchId, dateStr: today, presenceMode: 'present' } as never);
      for (const b of board.barbers) {
        const word = getLaneAvailability({ nowMs: Date.now(), shiftStartAt: b.shiftStartAt, shiftEndAt: b.shiftEndAt, nextAvailableAt: b.nextAvailableAt, waitingCount: b.waitingCount, inServiceCount: b.inServiceCount, timeline: b.timeline });
        console.log(`b${branchId} ${b.empId} ${String(b.empName).split(' ')[0]} status=${b.status} ${b.workStart}-${b.workEnd} shift=${b.shiftStartAt}..${b.shiftEndAt} items=${b.timeline.length} wait=${b.waitingCount} word=${word?.label ?? '(none)'}`);
      }
    }
  } finally { await closePool(); }
}
main().catch((e) => { console.error(e); process.exit(1); });
