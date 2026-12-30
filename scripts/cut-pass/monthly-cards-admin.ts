#!/usr/bin/env npx tsx
/**
 * CUT PASS monthly cards, on the VPS (cut-pass-switch.yml), through the app's own admin APIs as a real
 * admin user over loopback, so every check a browser save runs still runs.
 *
 *   --mode=plan    read only: the five monthly cards with their services, list value, price and saving,
 *                  and the old cards that apply would stop selling. Prints nothing about customers.
 *   --mode=apply   --run-as=<UserID>
 *                  Adds each monthly card (its catalog service with no duration, so it is never bookable
 *                  online, then the card, then ACTIVE). Skips a card whose name already exists.
 *                  Then stops selling the old starter cards: card PAUSED and its catalog service removed,
 *                  so the cashier can't sell a card that no longer issues. Cards customers already bought
 *                  keep working until they end.
 *
 * Owner, 2026-12-30 05:02Z, with his table of five monthly packages: "اعتمد ان دول يبقو الكروت".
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

const ORIGIN = 'http://localhost:3000';
const BRANCHES = [1, 3];
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3).trim();
const fail = (m: string): never => { console.error(`STOP: ${m}`); process.exit(2); };
const id = (name: string) => { const n = Number(arg(name)); if (!Number.isSafeInteger(n) || n < 1) fail(`--${name} must be an id`); return n; };

const CARD_CATEGORY = 8; // Hair & Beard Cut, where the starter cards' services live
const VALIDITY_DAYS = 30; // "باقات شهرية"
const RETIRE = ['PASS شعر ×4', 'PASS شعر ودقن ×4', 'PASS شعر ودقن ×8'];
// Services by catalog id and the name it must still have, so a renamed service stops the run.
const S = {
  hair: [9, 'حلاقة شعر'], beard: [10, 'دقن'], skin: [11, 'تنظيف بشرة عادي'], skinClassic: [29, 'تنظيف بشرة كلاسيكي'],
  faceMask: [39, 'ماسك وش'], blowDry: [23, 'سشوار'], oilBath: [22, 'حمام زيت'],
} as const;
type Key = keyof typeof S;
const CARDS: Array<{ nameAr: string; nameEn: string; price: number; items: Array<[Key, number]> }> = [
  { nameAr: 'PASS المظبوط', nameEn: 'CUT PASS Mazboot', price: 750, items: [['hair', 2], ['beard', 4], ['skin', 1]] },
  { nameAr: 'PASS الدقن', nameEn: 'CUT PASS Beard', price: 520, items: [['hair', 1], ['beard', 4], ['faceMask', 1]] },
  { nameAr: 'PASS الشعر', nameEn: 'CUT PASS Hair', price: 580, items: [['hair', 2], ['skin', 1], ['blowDry', 1]] },
  { nameAr: 'PASS السكين كير', nameEn: 'CUT PASS Skin Care', price: 820, items: [['hair', 2], ['beard', 2], ['skin', 2], ['faceMask', 2]] },
  { nameAr: 'PASS الكامل', nameEn: 'CUT PASS Complete', price: 1050, items: [['hair', 2], ['beard', 4], ['skinClassic', 1], ['oilBath', 1], ['blowDry', 2]] },
];

type Svc = { ProID: number; Name: string; Price: number; CatID: number | null; CatName: string | null; Kind: string; Duration: number | null };

async function main() {
  const mode = arg('mode');
  if (mode !== 'plan' && mode !== 'apply') fail('mode must be plan or apply');
  const { getPool, closePool, sql } = await import('../../src/lib/db');
  try {
    const pool = await getPool();
    const t = await pool.request().query(`
      SELECT DISTINCT TenantId FROM dbo.Location WHERE Status=N'active' AND LegacyBranchId IN (${BRANCHES.join(',')})`);
    if (t.recordset.length !== 1) fail(`expected one tenant for branches ${BRANCHES.join(',')}, found ${t.recordset.length}`);
    const tenantId = String(t.recordset[0].TenantId);
    const ready = await pool.request().query(`SELECT CASE WHEN OBJECT_ID(N'dbo.TblPassProductItem',N'U') IS NULL THEN 0 ELSE 1 END AS Ready`);
    if (Number(ready.recordset[0]?.Ready) !== 1) fail('CUT PASS tables are missing');
    const svcRows = await pool.request().input('t', sql.UniqueIdentifier, tenantId).query(`
      SELECT p.ProID, ISNULL(NULLIF(LTRIM(RTRIM(p.ProNameAr)),N''),p.ProName) AS Name, ISNULL(p.SPrice1,0) AS Price,
        p.CatID, c.CatName, LOWER(ISNULL(NULLIF(p.ProType,N''),ISNULL(c.CatType,N''))) AS Kind, p.DurationMinutes AS Duration
      FROM dbo.TblPro p LEFT JOIN dbo.TblCat c ON c.CatID=p.CatID AND c.TenantId=p.TenantId
      WHERE p.TenantId=@t AND ISNULL(p.isDeleted,0)=0
      ORDER BY c.CatName, Name`);
    const services = (svcRows.recordset as Svc[]).filter((s) => !['pro', 'product'].includes(String(s.Kind)));
    const existing = await pool.request().input('t', sql.UniqueIdentifier, tenantId).query(`
      SELECT PassProductID, NameAr, Status, SaleProID FROM dbo.TblPassProduct WHERE TenantId=@t ORDER BY PassProductID`);
    const existingCards = existing.recordset as Array<{ PassProductID: number; NameAr: string; Status: string; SaleProID: number }>;
    console.log(`Tenant ${tenantId}. CUT_PASS_ENABLED=${process.env.CUT_PASS_ENABLED ?? '(not set, off)'}`);
    console.log(`Cards defined: ${existingCards.length}`);
    for (const c of existingCards) console.log(`  card #${c.PassProductID} | ${c.NameAr} | ${c.Status} | sale service ${c.SaleProID}`);

    const byId = new Map(services.map((s) => [Number(s.ProID), s]));
    for (const [key, [pid, name]] of Object.entries(S)) {
      const s = byId.get(pid);
      if (!s) fail(`${key} ${pid} is not an active service of this tenant`);
      if (s!.Name !== name) fail(`service ${pid} is now called "${s!.Name}", expected "${name}"`);
    }
    console.log(`Monthly cards (${VALIDITY_DAYS} days, both branches):`);
    for (const c of CARDS) {
      const value = c.items.reduce((sum, [k, q]) => sum + q * Number(byId.get(S[k][0])!.Price), 0);
      const parts = c.items.map(([k, q]) => `${q}× ${S[k][1]}`).join(' + ');
      console.log(`  ${c.nameAr} | ${parts} | list value ${value} EGP | price ${c.price} EGP | saving ${value - c.price} EGP (${Math.round((1 - c.price / value) * 100)}%)` +
        (existingCards.some((e) => e.NameAr === c.nameAr && e.Status !== 'ARCHIVED') ? ' | already defined' : ''));
    }
    const retire = existingCards.filter((e) => RETIRE.includes(e.NameAr) && e.Status !== 'ARCHIVED');
    console.log(`Old cards to stop selling: ${retire.map((r) => `#${r.PassProductID} ${r.NameAr} (${r.Status}, service ${r.SaleProID})`).join(', ') || 'none'}`);
    if (mode === 'plan') return;

    const runAs = id('run-as');
    const { resolveServiceIdentity, mintServiceSessionCookie } = await import('../../src/modules/agent-tools/service/identity');
    const who = await resolveServiceIdentity({ runAsUserId: runAs, branchId: BRANCHES[0], tenantId });
    if (!who.ok) return fail(`identity refused: ${who.code}`);
    if (who.identity.userLevel !== 'admin') fail('run-as user is not an admin');
    const cookie = mintServiceSessionCookie({ identity: who.identity, tenantId: who.tenantId, membershipId: who.membershipId, branchId: who.branchId, branchCode: who.branchCode });
    console.log(`Acting as admin user ${who.identity.userId} (${who.identity.userName})`);
    const call = async (method: string, url: string, body?: unknown) => {
      const res = await fetch(`${ORIGIN}${url}`, {
        method, redirect: 'manual', cache: 'no-store', ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: { cookie, accept: 'application/json', 'content-type': 'application/json', origin: ORIGIN, 'x-agent-service-caller': 'cut-pass-monthly-cards' },
      });
      const data = await res.json().catch(() => ({})) as Record<string, unknown>;
      if (!res.ok) fail(`${method} ${url} answered ${res.status}: ${String(data.error ?? '')}`);
      return data;
    };

    for (const c of CARDS) {
      if (existingCards.some((e) => e.NameAr === c.nameAr && e.Status !== 'ARCHIVED')) { console.log(`skip ${c.nameAr}: already defined`); continue; }
      const sale = services.find((s) => s.Name === c.nameAr);
      let saleProId: number;
      if (sale) {
        if (Number(sale.Price) !== c.price) fail(`service ${sale.ProID} ${c.nameAr} already exists at ${Number(sale.Price)} EGP, not ${c.price}`);
        saleProId = Number(sale.ProID);
        console.log(`reuse service ${saleProId} ${c.nameAr}`);
      } else {
        const svc = await call('POST', '/api/services', { ProName: c.nameEn, ProNameAr: c.nameAr, SPrice1: c.price, Bonus: 0, CatID: CARD_CATEGORY, isActive: true, ProType: 'serv' });
        saleProId = Number(svc.ProID);
        if (!Number.isSafeInteger(saleProId) || saleProId < 1) fail(`service for ${c.nameAr} was not created`);
        console.log(`added service ${saleProId} ${c.nameAr} at ${c.price} EGP in category ${CARD_CATEGORY}`);
      }
      const made = await call('POST', '/api/admin/cut-club/passes', {
        nameAr: c.nameAr, nameEn: c.nameEn, saleProId, validityDays: VALIDITY_DAYS, branchId: null,
        notesAr: 'باقة شهرية: الخدمات كلها جوه السعر', items: c.items.map(([k, q]) => ({ proId: S[k][0], qty: q, isBonus: false })),
      });
      const passId = Number((made.product as Record<string, unknown> | undefined)?.id ?? made.id ?? made.passProductId);
      if (!Number.isSafeInteger(passId) || passId < 1) fail(`card ${c.nameAr} saved but no id came back: ${JSON.stringify(made).slice(0, 200)}`);
      await call('PATCH', `/api/admin/cut-club/passes/${passId}`, { status: 'ACTIVE' });
      console.log(`card #${passId} ${c.nameAr} | ${c.price} EGP | ${VALIDITY_DAYS} days | both branches | ACTIVE`);
    }
    for (const r of retire) {
      if (r.Status !== 'PAUSED') await call('PATCH', `/api/admin/cut-club/passes/${r.PassProductID}`, { status: 'PAUSED' });
      if (byId.has(r.SaleProID)) await call('DELETE', `/api/services/${r.SaleProID}`);
      console.log(`stopped selling #${r.PassProductID} ${r.NameAr}: card PAUSED, service ${r.SaleProID} removed`);
    }
    const after = await pool.request().input('t', sql.UniqueIdentifier, tenantId).query(`
      SELECT pp.PassProductID, pp.NameAr, pp.Status, ISNULL(p.SPrice1,0) AS Price, ISNULL(p.isDeleted,0) AS Gone,
        (SELECT COUNT(*) FROM dbo.TblPassProductItem i WHERE i.PassProductID=pp.PassProductID) AS Lines
      FROM dbo.TblPassProduct pp LEFT JOIN dbo.TblPro p ON p.ProID=pp.SaleProID AND p.TenantId=pp.TenantId
      WHERE pp.TenantId=@t ORDER BY pp.PassProductID`);
    console.log('Cards now:');
    for (const r of after.recordset as Array<{ PassProductID: number; NameAr: string; Status: string; Price: number; Gone: number; Lines: number }>)
      console.log(`  #${r.PassProductID} ${r.NameAr} | ${r.Status} | ${r.Price} EGP | ${r.Lines} lines${Number(r.Gone) ? ' | service removed' : ''}`);
  } finally {
    await closePool().catch(() => undefined);
  }
}

main().catch((e) => { console.error('monthly cards failed:', e instanceof Error ? e.message : e); process.exit(1); });
