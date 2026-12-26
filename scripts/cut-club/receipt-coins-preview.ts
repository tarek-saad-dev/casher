#!/usr/bin/env npx tsx
/**
 * Read only, on the VPS (cut-club-receipt-coins.yml action=preview): what the after-service
 * WhatsApp receipt says today and what it will say with the CUT CLUB coins line on.
 * Uses the latest paid sales invoices that earned coins. The customer's name is replaced with
 * a sample name; no phones or client ids are printed. Sends nothing, writes nothing.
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

type TplRow = { TenantId: string; BranchID: number | null; IsActive: boolean; Version: number; Content: string };
type DetailRow = { ServiceName: string | null; EmpName: string | null };

async function main() {
  const { getPool, closePool, sql } = await import('../../src/lib/db');
  const { renderTemplate } = await import('../../src/modules/messaging/templates/renderTemplate');
  const { SALE_CUSTOMER_RECEIPT_DEFAULT_TEMPLATE } = await import('../../src/modules/messaging/templates/defaults/saleCustomerReceipt');
  const { buildSaleReceiptCoinsText } = await import('../../src/lib/cut-club/saleReceiptCoinsText');
  try {
    const pool = await getPool();
    console.log(`WHATSAPP_SALE_ENABLED=${process.env.WHATSAPP_SALE_ENABLED ?? '(not set, on by default)'}`);
    console.log(`CUT_CLUB_RECEIPT_COINS_ENABLED=${process.env.CUT_CLUB_RECEIPT_COINS_ENABLED ?? '(not set, off)'}`);

    const tpl = await pool.request().query<{ TenantId: string; BranchID: number | null; IsActive: boolean; Version: number; Content: string }>(`
      SELECT TenantId, BranchID, IsActive, Version, Content FROM dbo.TblMessageTemplate
      WHERE TemplateKey = N'sale.customer_receipt' AND Channel = N'whatsapp' ORDER BY BranchID, Version DESC`);
    console.log(`Saved sale receipt templates: ${tpl.recordset.length}`);
    for (const t of tpl.recordset) console.log(`--- template branch=${t.BranchID ?? 'all'} active=${t.IsActive} v${t.Version} ---\n${t.Content}\n--- end ---`);

    const earn = await pool.request().query<{ invID: number; invType: string; ClientID: number; TenantId: string | null; BranchID: number | null; GrandTotal: number; Earned: number; PointsAfter: number | null; CreatedAt: Date }>(`
      SELECT TOP (5) l.SourceInvID AS invID, l.SourceInvType AS invType, l.ClientID, c.TenantId, h.BranchID, h.GrandTotal,
        l.PointsDelta AS Earned, l.PointsAfter, l.CreatedAt
      FROM dbo.TblLoyaltyPointLedger l
      INNER JOIN dbo.TblClient c ON c.ClientID = l.ClientID
      INNER JOIN dbo.TblinvServHead h ON h.invID = l.SourceInvID AND h.invType = l.SourceInvType
      WHERE l.MovementType = 'EARN_SALE' AND l.PointsDelta > 0
      ORDER BY l.CreatedAt DESC, l.LedgerID DESC`);
    console.log('Latest coin-earning invoices (total -> coins earned, balance right after):');
    for (const r of earn.recordset) console.log(`  invoice ${r.invID} branch ${r.BranchID}: ${r.GrandTotal} EGP -> ${r.Earned} coins, balance ${r.PointsAfter} (${r.CreatedAt.toISOString()})`);

    const r = earn.recordset[0];
    if (!r) { console.log('No coin-earning invoice found.'); return; }
    const rows: TplRow[] = tpl.recordset as TplRow[];
    const pick = () =>
      rows.find((t: TplRow) => t.IsActive && t.TenantId === r.TenantId && t.BranchID === r.BranchID && t.Content?.trim())
      ?? rows.find((t: TplRow) => t.IsActive && t.TenantId === r.TenantId && t.BranchID == null && t.Content?.trim());
    const chosen = pick();
    const detail = await pool.request().input('inv', sql.Int, r.invID).input('t', sql.NVarChar(20), r.invType).query<{ ServiceName: string | null; EmpName: string | null }>(`
      SELECT p.ProName AS ServiceName, e.EmpName FROM dbo.TblinvServDetail d
      LEFT JOIN dbo.TblPro p ON p.ProID = d.ProID LEFT JOIN dbo.TblEmp e ON e.EmpID = d.EmpID
      WHERE d.invID = @inv AND d.invType = @t`);
    const details: DetailRow[] = detail.recordset as DetailRow[];
    const services = details.map((d: DetailRow) => d.ServiceName).filter((x: string | null): x is string => !!x);
    const employees = [...new Set(details.map((d: DetailRow) => d.EmpName).filter((x: string | null): x is string => !!x))];
    const vars = {
      customerName: 'أحمد', invoiceNumber: `INV-${r.invID}`, total: r.GrandTotal,
      employeeName: employees.join(' / ') || 'أحمد', services: services.length ? services : undefined,
    };
    const base = renderTemplate(chosen?.Content ?? SALE_CUSTOMER_RECEIPT_DEFAULT_TEMPLATE, vars);
    const coins = buildSaleReceiptCoinsText({ coinsEarned: Number(r.Earned), balance: r.PointsAfter == null ? null : Number(r.PointsAfter) });
    console.log(`Template used for this example: ${chosen ? `saved (branch ${chosen.BranchID ?? 'all'})` : 'code default'}`);
    console.log('=== message today ===\n' + base + '\n=== message with the coins line on ===\n' + (coins ? `${base.trimEnd()}\n\n${coins}` : base) + '\n=== end ===');
  } finally {
    await closePool().catch(() => undefined);
  }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
