#!/usr/bin/env npx tsx
/**
 * CUT STORE first drafts, on the VPS, through the app's own admin API as a real admin user over
 * loopback (same bridge as scripts/cut-club/mystery-box-setup-admin.ts), so every check a browser
 * save runs still runs (admin access, retail product only, one page per product, valid link).
 *
 *   --mode=plan                     read only: the store's tenant, admin users, active retail products
 *                                   and which already have a store page; prints the drafts it would add.
 *   --mode=apply --run-as=<UserID>  adds one DRAFT page per active retail product with a price that has
 *                                   no store page yet. Never publishes, never changes an existing page.
 *
 * Owner, 2026-12-28 21:10Z: "جهّزها" (prepare the 32 product pages as drafts for review).
 * Product names, prices and links only in the output; no customer data.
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
const STORE_BRANCHES = [1, 3];
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3).trim();
const fail = (m: string): never => { console.error(`STOP: ${m}`); process.exit(2); };

async function main() {
  const mode = arg('mode');
  if (mode !== 'plan' && mode !== 'apply') fail('mode must be plan or apply');
  const { getPool, closePool, sql } = await import('../../src/lib/db');
  const { buildDraftListing } = await import('../../src/lib/commerce/draftListings');
  try {
    const pool = await getPool();
    const t = await pool.request().input('ids', sql.NVarChar(50), STORE_BRANCHES.join(',')).query(`
      SELECT DISTINCT TenantId FROM dbo.Location WHERE Status=N'active' AND LegacyBranchId IN (SELECT CAST(value AS int) FROM STRING_SPLIT(@ids, ','))`);
    if (t.recordset.length !== 1) fail(`expected one tenant for the store branches, found ${t.recordset.length}`);
    const tenantId = String(t.recordset[0].TenantId);
    const ready = await pool.request().query(`SELECT CASE WHEN OBJECT_ID(N'dbo.TblCommerceProduct', N'U') IS NULL THEN 0 ELSE 1 END AS Ready`);
    if (Number(ready.recordset[0]?.Ready) !== 1) fail('store tables are missing');
    const pros = await pool.request().input('t', sql.UniqueIdentifier, tenantId).query(`
      SELECT p.ProID, ISNULL(NULLIF(LTRIM(RTRIM(p.ProNameAr)),N''),p.ProName) AS Name, p.Brand, c.CatName, p.ImageUrl, p.SPrice1 AS Price,
        (SELECT TOP 1 v.CommerceProductID FROM dbo.TblCommerceVariant v WHERE v.ProID=p.ProID) AS ListedIn
      FROM dbo.TblPro p LEFT JOIN dbo.TblCat c ON c.CatID=p.CatID
      WHERE p.TenantId=@t AND ISNULL(p.isDeleted,0)=0 AND ISNULL(p.SPrice1,0)>0
        AND (LOWER(ISNULL(c.CatType,N''))=N'pro' OR LOWER(ISNULL(p.ProType,N'')) IN (N'pro',N'product'))
      ORDER BY c.CatName, Name`);
    const rows = pros.recordset as Array<{ ProID: number; Name: string; Brand: string | null; CatName: string | null; ImageUrl: string | null; Price: number; ListedIn: number | null }>;
    const todo = rows.filter((r) => r.ListedIn == null);
    const drafts = todo.map((r, i) => buildDraftListing({ proId: Number(r.ProID), name: String(r.Name), brand: r.Brand, catName: r.CatName, imageUrl: r.ImageUrl, price: Number(r.Price) }, (i + 1) * 10));
    console.log(`Tenant ${tenantId}. Active retail products with a price: ${rows.length}; already in the store: ${rows.length - todo.length}; drafts to add: ${drafts.length}`);
    for (const [i, d] of drafts.entries()) {
      console.log(`  ${d.variants[0].proId} | ${d.slug} | ${d.categoryKey} | ${d.titleAr} | ${d.variants[0].sizeLabelAr ?? '-'} | ${Number(todo[i].Price)} EGP | image=${d.media.length ? 'yes' : 'NO'}`);
    }
    if (mode === 'plan') {
      const admins = await pool.request().query(`
        SELECT TOP 10 UserID, UserName FROM dbo.TblUser WHERE UserLevel=N'admin' AND ISNULL(isDeleted,0)=0 ORDER BY UserID`);
      console.log(`Admin users (${admins.recordset.length}):`);
      for (const a of admins.recordset as Array<{ UserID: number; UserName: string }>) console.log(`  user ${a.UserID} | ${a.UserName}`);
      return;
    }
    const runAs = Number(arg('run-as'));
    if (!Number.isSafeInteger(runAs) || runAs < 1) fail('run-as must be a user id');
    const { resolveServiceIdentity, mintServiceSessionCookie } = await import('../../src/modules/agent-tools/service/identity');
    const who = await resolveServiceIdentity({ runAsUserId: runAs, branchId: STORE_BRANCHES[0], tenantId });
    if (!who.ok) return fail(`identity refused: ${who.code}`);
    if (who.identity.userLevel !== 'admin') fail('run-as user is not an admin');
    const cookie = mintServiceSessionCookie({ identity: who.identity, tenantId: who.tenantId, membershipId: who.membershipId, branchId: who.branchId, branchCode: who.branchCode });
    console.log(`Acting as admin user ${who.identity.userId} (${who.identity.userName})`);
    let created = 0, failed = 0;
    for (const d of drafts) {
      const res = await fetch(`${ORIGIN}/api/admin/commerce/products`, {
        method: 'POST', redirect: 'manual', cache: 'no-store', body: JSON.stringify(d),
        headers: { cookie, accept: 'application/json', 'content-type': 'application/json', origin: ORIGIN, 'x-agent-service-caller': 'cut-store-drafts' },
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; id?: number; error?: string; code?: string } | null;
      if (res.status === 201 && data?.ok && Number.isSafeInteger(data.id)) { created++; console.log(`CREATED draft ${data.id} ${d.slug}`); }
      else { failed++; console.log(`FAILED ${d.slug} ${res.status} ${data?.code ?? ''}`); }
    }
    const check = await pool.request().input('t', sql.UniqueIdentifier, tenantId).query(`
      SELECT Status, COUNT(*) AS N FROM dbo.TblCommerceProduct WHERE TenantId=@t GROUP BY Status`);
    console.log(`Store pages now: ${JSON.stringify(check.recordset)}`);
    console.log(`Done: created=${created} failed=${failed}`);
    if (failed) process.exit(3);
  } finally {
    await closePool().catch(() => undefined);
  }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
