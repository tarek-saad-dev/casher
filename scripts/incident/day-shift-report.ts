#!/usr/bin/env npx tsx
/** Read only, ids and statuses only (no customer data). Rerun after product target re-enable. Invoice 12288 day/shift ownership and open days/shifts. */
import path from 'path';
import Module from 'module';
import dotenv from 'dotenv';
dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });
dotenv.config({ path: path.join(__dirname, '..', '..', '.env.local'), override: true });
const m = Module as unknown as { _load: (r: string, p: unknown, i: boolean) => unknown };
const orig = m._load;
m._load = function (r: string, p: unknown, i: boolean) { if (r === 'server-only') return {}; return orig.call(m, r, p, i); };
async function main() {
  const { getPool, closePool } = await import('../../src/lib/db');
  try {
    const pool = await getPool();
    const p = (q: string) => pool.request().query(q).then((r: { recordset: unknown }) => r.recordset as Record<string, unknown>[]);
    const show = (t: string, rows: Record<string, unknown>[]) => { console.log('== ' + t); for (const r of rows) console.log('  ' + JSON.stringify(r)); };
    show('invoices >= 12286', await p(`SELECT invID, invType, BranchID, CONVERT(varchar(10),invDate,23) AS invDate, invTime, BusinessDayID, ShiftMoveID, UserID FROM dbo.TblinvServHead WHERE invID>=12286 ORDER BY invID`));
    show('days referenced', await p(`SELECT d.ID, d.BranchID, CONVERT(varchar(10),d.NewDay,23) AS NewDay, d.Status FROM dbo.TblNewDay d WHERE d.ID IN (SELECT BusinessDayID FROM dbo.TblinvServHead WHERE invID>=12286) OR (d.BranchID IN (1,3) AND d.Status=1) OR d.ID IN (SELECT TOP 4 ID FROM dbo.TblNewDay WHERE BranchID IN (1,3) ORDER BY ID DESC)`));
    show('shifts referenced', await p(`SELECT sm.ID, sm.BranchID, sm.BusinessDayID, sm.UserID, sm.Status FROM dbo.TblShiftMove sm WHERE sm.ID IN (SELECT ShiftMoveID FROM dbo.TblinvServHead WHERE invID>=12286) OR (sm.BranchID IN (1,3) AND sm.Status=1)`));
    show('cash moves for 12288', await p(`SELECT ID, BranchID, BusinessDayID, ShiftMoveID, inOut, GrandTolal, ISNULL(IsReversed,0) AS IsReversed, ReversalOfCashMoveId FROM dbo.TblCashMove WHERE (invID=12288 AND invType=N'مبيعات') OR ReversalOfCashMoveId IN (SELECT ID FROM dbo.TblCashMove WHERE invID=12288 AND invType=N'مبيعات')`));
    show('edit differences since 2026-12-25 18:20Z', await p(`SELECT CONVERT(varchar(16),r.CreatedAt,120) AS AtUtc, c.BranchID, c.GrandTolal, SUBSTRING(r.SourceRef,21,20) AS Invoice FROM dbo.TreasuryMovementRegistry r JOIN dbo.TblCashMove c ON c.ID=r.CashMoveId WHERE r.SourceRef LIKE N'pos-correction-diff:%' AND r.CreatedAt>='2026-12-25T18:20:00' ORDER BY r.CreatedAt`));
    show('edit audit outcomes since 2026-12-25 18:20Z', await p(`SELECT CASE WHEN ErrorMessage LIKE N'%رجّع للعميل%' OR ErrorMessage LIKE N'%حصّل من العميل%' THEN N'asked-confirm' ELSE ISNULL(Status,N'?') END AS Outcome, COUNT(*) AS N FROM dbo.TblSensitiveActionAuditLog WHERE ActionType=N'edit_invoice' AND CreatedAt>='2026-12-25T18:20:00' GROUP BY CASE WHEN ErrorMessage LIKE N'%رجّع للعميل%' OR ErrorMessage LIKE N'%حصّل من العميل%' THEN N'asked-confirm' ELSE ISNULL(Status,N'?') END`).catch((e: Error) => [{ error: e.message.slice(0, 120) }]));
    show('detail ProType for invoices >= 12286', await p(`SELECT invID, ProType, COUNT(*) AS N FROM dbo.TblinvServDetail WHERE invID>=12286 GROUP BY invID, ProType ORDER BY invID`));
    show('today sales by branch', await p(`SELECT BranchID, COUNT(*) AS N FROM dbo.TblinvServHead WHERE invType=N'مبيعات' AND invDate=CONVERT(date,'2026-12-25') GROUP BY BranchID`));
  } finally { await closePool(); }
}
main().catch((e) => { console.error('Report failed: ' + (e instanceof Error ? e.message.slice(0, 300) : 'error')); process.exit(1); });
