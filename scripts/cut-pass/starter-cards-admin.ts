#!/usr/bin/env npx tsx
/**
 * CUT PASS starter cards, on the VPS (cut-pass-switch.yml), through the app's own admin APIs as a
 * real admin user over loopback (same bridge as scripts/commerce/draft-listings-admin.ts), so every
 * check a browser save runs still runs.
 *
 *   --mode=plan    read only: service categories, active services with prices, admin users and the
 *                  cards already defined. Prints nothing about customers.
 *   --mode=apply   --run-as=<UserID> --hair=<ProID> --hair-beard=<ProID> --towel=<ProID> --mask=<ProID>
 *                  --cat=<CatID> --prices=<hair4>,<hairBeard4>,<hairBeard8>
 *                  For each of the three starter cards from the CUT PASS design doc: adds the catalog
 *                  service the cashier sells it as (no duration, so it never shows on the booking site),
 *                  then the card, then sets it ACTIVE. Skips a card whose name already exists.
 *                  Cards only sell or get used once CUT_PASS_ENABLED is on.
 *
 * Owner, 2026-12-29 02:22Z: "اعمل انت اول ٣ كروت".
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

    if (mode === 'plan') {
      const cats = await pool.request().input('t', sql.UniqueIdentifier, tenantId).query(`
        SELECT c.CatID, c.CatName, ISNULL(c.CatType,N'') AS CatType,
          (SELECT COUNT(*) FROM dbo.TblPro p WHERE p.CatID=c.CatID AND p.TenantId=c.TenantId AND ISNULL(p.isDeleted,0)=0) AS Items
        FROM dbo.TblCat c WHERE c.TenantId=@t ORDER BY c.CatID`);
      console.log(`Categories (${cats.recordset.length}):`);
      for (const c of cats.recordset as Array<{ CatID: number; CatName: string; CatType: string; Items: number }>) console.log(`  cat ${c.CatID} | ${c.CatName} | type ${c.CatType || '-'} | ${c.Items} items`);
      console.log(`Active services (${services.length}):`);
      for (const s of services) console.log(`  ${s.ProID} | ${s.Name} | ${Number(s.Price)} EGP | cat ${s.CatID ?? '-'} ${s.CatName ?? ''} | kind ${s.Kind || '-'} | ${s.Duration ?? '-'} min`);
      const admins = await pool.request().query(`
        SELECT TOP 10 UserID, UserName FROM dbo.TblUser WHERE UserLevel=N'admin' AND ISNULL(isDeleted,0)=0 ORDER BY UserID`);
      console.log(`Admin users (${admins.recordset.length}):`);
      for (const a of admins.recordset as Array<{ UserID: number; UserName: string }>) console.log(`  user ${a.UserID} | ${a.UserName}`);
      return;
    }

    const runAs = id('run-as');
    const hair = id('hair'), hairBeard = id('hair-beard'), towel = id('towel'), mask = id('mask'), cat = id('cat');
    const prices = String(arg('prices') ?? '').split(',').map(Number);
    if (prices.length !== 3 || prices.some((p) => !Number.isSafeInteger(p) || p < 1 || p > 100000)) fail('--prices must be three whole numbers');
    const byId = new Map(services.map((s) => [Number(s.ProID), s]));
    for (const [label, pid] of [['hair', hair], ['hair-beard', hairBeard], ['towel', towel], ['mask', mask]] as const) {
      const s = byId.get(pid);
      if (!s) fail(`${label} ${pid} is not an active service of this tenant`);
      console.log(`  ${label}: ${pid} ${s!.Name} (${Number(s!.Price)} EGP)`);
    }
    const catOk = await pool.request().input('t', sql.UniqueIdentifier, tenantId).input('c', sql.Int, cat)
      .query(`SELECT CatName, ISNULL(CatType,N'') AS CatType FROM dbo.TblCat WHERE CatID=@c AND TenantId=@t`);
    if (!catOk.recordset.length) fail(`category ${cat} not found`);
    if (['pro', 'product'].includes(String(catOk.recordset[0].CatType).toLowerCase())) fail(`category ${cat} is a product category`);

    const cards = [
      { nameAr: 'PASS شعر ×4', nameEn: 'CUT PASS Haircut x4', price: prices[0]!, validityDays: 120,
        items: [{ proId: hair, qty: 4, isBonus: false }, { proId: towel, qty: 2, isBonus: true }] },
      { nameAr: 'PASS شعر ودقن ×4', nameEn: 'CUT PASS Hair & Beard x4', price: prices[1]!, validityDays: 120,
        items: [{ proId: hairBeard, qty: 4, isBonus: false }, { proId: towel, qty: 4, isBonus: true }] },
      { nameAr: 'PASS شعر ودقن ×8', nameEn: 'CUT PASS Hair & Beard x8', price: prices[2]!, validityDays: 240,
        items: [{ proId: hairBeard, qty: 8, isBonus: false }, { proId: towel, qty: 8, isBonus: true }, { proId: mask, qty: 1, isBonus: true }] },
    ];

    const { resolveServiceIdentity, mintServiceSessionCookie } = await import('../../src/modules/agent-tools/service/identity');
    const who = await resolveServiceIdentity({ runAsUserId: runAs, branchId: BRANCHES[0], tenantId });
    if (!who.ok) return fail(`identity refused: ${who.code}`);
    if (who.identity.userLevel !== 'admin') fail('run-as user is not an admin');
    const cookie = mintServiceSessionCookie({ identity: who.identity, tenantId: who.tenantId, membershipId: who.membershipId, branchId: who.branchId, branchCode: who.branchCode });
    console.log(`Acting as admin user ${who.identity.userId} (${who.identity.userName})`);
    const call = async (method: string, url: string, body: unknown) => {
      const res = await fetch(`${ORIGIN}${url}`, {
        method, redirect: 'manual', cache: 'no-store', body: JSON.stringify(body),
        headers: { cookie, accept: 'application/json', 'content-type': 'application/json', origin: ORIGIN, 'x-agent-service-caller': 'cut-pass-starter-cards' },
      });
      const data = await res.json().catch(() => ({})) as Record<string, unknown>;
      if (!res.ok) fail(`${method} ${url} answered ${res.status}: ${String(data.error ?? '')}`);
      return data;
    };

    for (const c of cards) {
      if (existingCards.some((e) => e.NameAr === c.nameAr && e.Status !== 'ARCHIVED')) { console.log(`skip ${c.nameAr}: already defined`); continue; }
      const sale = services.find((s) => s.Name === c.nameAr);
      let saleProId: number;
      if (sale) {
        if (Number(sale.Price) !== c.price) fail(`service ${sale.ProID} ${c.nameAr} already exists at ${Number(sale.Price)} EGP, not ${c.price}`);
        saleProId = Number(sale.ProID);
        console.log(`reuse service ${saleProId} ${c.nameAr}`);
      } else {
        const svc = await call('POST', '/api/services', { ProName: c.nameEn, ProNameAr: c.nameAr, SPrice1: c.price, Bonus: 0, CatID: cat, isActive: true, ProType: 'serv' });
        saleProId = Number(svc.ProID);
        if (!Number.isSafeInteger(saleProId) || saleProId < 1) fail(`service for ${c.nameAr} was not created`);
        console.log(`added service ${saleProId} ${c.nameAr} at ${c.price} EGP in category ${cat}`);
      }
      const made = await call('POST', '/api/admin/cut-club/passes', {
        nameAr: c.nameAr, nameEn: c.nameEn, saleProId, validityDays: c.validityDays, branchId: null,
        notesAr: 'من مستند CUT PASS: الهدايا مجانية وبتخلص مع الكارت', items: c.items,
      });
      const passId = Number((made.product as Record<string, unknown> | undefined)?.id ?? made.id ?? made.passProductId);
      if (!Number.isSafeInteger(passId) || passId < 1) fail(`card ${c.nameAr} saved but no id came back: ${JSON.stringify(made).slice(0, 200)}`);
      await call('PATCH', `/api/admin/cut-club/passes/${passId}`, { status: 'ACTIVE' });
      console.log(`card #${passId} ${c.nameAr} | ${c.price} EGP | ${c.validityDays} days | both branches | ACTIVE`);
    }
    const after = await pool.request().input('t', sql.UniqueIdentifier, tenantId).query(`
      SELECT pp.PassProductID, pp.NameAr, pp.Status, ISNULL(p.SPrice1,0) AS Price,
        (SELECT COUNT(*) FROM dbo.TblPassProductItem i WHERE i.PassProductID=pp.PassProductID) AS Lines
      FROM dbo.TblPassProduct pp LEFT JOIN dbo.TblPro p ON p.ProID=pp.SaleProID AND p.TenantId=pp.TenantId
      WHERE pp.TenantId=@t ORDER BY pp.PassProductID`);
    console.log('Cards now:');
    for (const r of after.recordset as Array<{ PassProductID: number; NameAr: string; Status: string; Price: number; Lines: number }>) console.log(`  #${r.PassProductID} ${r.NameAr} | ${r.Status} | ${r.Price} EGP | ${r.Lines} lines`);
  } finally {
    await closePool().catch(() => undefined);
  }
}

main().catch((e) => { console.error('starter cards failed:', e instanceof Error ? e.message : e); process.exit(1); });
