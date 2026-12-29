#!/usr/bin/env npx tsx
/**
 * CUT STORE launch, on the VPS, through the app's own admin API as a real admin user over loopback
 * (same bridge as draft-listings-admin.ts), so every check a browser save runs still runs.
 *
 *   --mode=plan                     read only: each DRAFT page, the title it gets, image yes/no, the
 *                                   cashier price and the stock on hand per store branch, and the store
 *                                   switch's current value.
 *   --mode=apply --run-as=<UserID>  saves every DRAFT page again as PUBLISHED (publishInputFromRecord):
 *                                   same content, short titles for four long names, ONIX on three pages
 *                                   with no brand. Prices stay the cashier's. Pages not in DRAFT are untouched.
 *
 * Owner, 2026-12-29 01:53Z: "المتجر اطلقه على طول وحط فيه المنتجات بتاعتنا".
 * Product names, prices and stock counts only in the output; no customer data.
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
  const { readListing } = await import('../../src/lib/commerce/admin.service');
  const { publishInputFromRecord } = await import('../../src/lib/commerce/publishListings');
  try {
    const pool = await getPool();
    const t = await pool.request().query(`
      SELECT DISTINCT TenantId FROM dbo.Location WHERE Status=N'active' AND LegacyBranchId IN (${STORE_BRANCHES.join(',')})`);
    if (t.recordset.length !== 1) fail(`expected one tenant for the store branches, found ${t.recordset.length}`);
    const tenantId = String(t.recordset[0].TenantId);
    console.log(`Tenant ${tenantId}. CUT_STORE_ENABLED=${process.env.CUT_STORE_ENABLED ?? '(not set = off)'}`);
    const pages = await pool.request().input('t', sql.UniqueIdentifier, tenantId).query(`
      SELECT CommerceProductID AS Id, Status FROM dbo.TblCommerceProduct WHERE TenantId=@t ORDER BY SortOrder, CommerceProductID`);
    const all = pages.recordset as Array<{ Id: number; Status: string }>;
    const drafts = all.filter((p) => p.Status === 'DRAFT');
    console.log(`Store pages: ${all.length}; DRAFT: ${drafts.length}`);
    const stock = await pool.request().input('t', sql.UniqueIdentifier, tenantId).query(`
      SELECT b.ProID, b.BranchID, CAST(b.QtyOnHand AS DECIMAL(18,2)) AS Qty, p.SPrice1 AS Price
      FROM dbo.TblBranchInventory b JOIN dbo.TblPro p ON p.ProID=b.ProID
      WHERE p.TenantId=@t AND b.BranchID IN (${STORE_BRANCHES.join(',')})`).catch(() => ({ recordset: [] as Array<Record<string, unknown>> }));
    const qty = new Map<string, number>();
    for (const r of stock.recordset as Array<{ ProID: number; BranchID: number; Qty: number }>) qty.set(`${r.ProID}:${r.BranchID}`, Number(r.Qty));
    const bodies: Array<{ id: number; body: ReturnType<typeof publishInputFromRecord> }> = [];
    for (const d of drafts) {
      const rec = await readListing(tenantId, Number(d.Id));
      if (!rec) { console.log(`  page ${d.Id}: missing, skipped`); continue; }
      const body = publishInputFromRecord(rec as never);
      bodies.push({ id: Number(d.Id), body });
      const proId = body.variants[0]?.proId;
      const onHand = STORE_BRANCHES.map((b) => `B${b}=${qty.get(`${proId}:${b}`) ?? 0}`).join(' ');
      console.log(`  page ${d.Id} | pro ${proId} | ${body.titleAr} | brand=${body.brand ?? '-'} | size=${body.variants[0]?.sizeLabelAr ?? '-'} | image=${body.media.length ? 'yes' : 'NO'} | ${onHand}`);
    }
    if (mode === 'plan') return;
    const runAs = Number(arg('run-as'));
    if (!Number.isSafeInteger(runAs) || runAs < 1) fail('run-as must be a user id');
    const { resolveServiceIdentity, mintServiceSessionCookie } = await import('../../src/modules/agent-tools/service/identity');
    const who = await resolveServiceIdentity({ runAsUserId: runAs, branchId: STORE_BRANCHES[0], tenantId });
    if (!who.ok) return fail(`identity refused: ${who.code}`);
    if (who.identity.userLevel !== 'admin') fail('run-as user is not an admin');
    const cookie = mintServiceSessionCookie({ identity: who.identity, tenantId: who.tenantId, membershipId: who.membershipId, branchId: who.branchId, branchCode: who.branchCode });
    console.log(`Acting as admin user ${who.identity.userId} (${who.identity.userName})`);
    let published = 0, failed = 0;
    for (const { id, body } of bodies) {
      const res = await fetch(`${ORIGIN}/api/admin/commerce/products/${id}`, {
        method: 'PUT', redirect: 'manual', cache: 'no-store', body: JSON.stringify(body),
        headers: { cookie, accept: 'application/json', 'content-type': 'application/json', origin: ORIGIN, 'x-agent-service-caller': 'cut-store-publish' },
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; code?: string } | null;
      if (res.status === 200 && data?.ok) { published++; console.log(`PUBLISHED page ${id} ${body.slug}`); }
      else { failed++; console.log(`FAILED page ${id} ${body.slug} ${res.status} ${data?.code ?? ''}`); }
    }
    const check = await pool.request().input('t', sql.UniqueIdentifier, tenantId).query(`
      SELECT Status, COUNT(*) AS N FROM dbo.TblCommerceProduct WHERE TenantId=@t GROUP BY Status`);
    console.log(`Store pages now: ${JSON.stringify(check.recordset)}`);
    console.log(`Done: published=${published} failed=${failed}`);
    if (failed) process.exit(3);
  } finally {
    await closePool().catch(() => undefined);
  }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
