#!/usr/bin/env npx tsx
/**
 * Re-prices the CUT CLUB reward catalog and the mystery box through the app's own admin API, as a real admin
 * user, over loopback on the VPS (same bridge as reward-catalog-setup-admin.ts). Only prices change: stock,
 * prizes, chances, names, expiry and vouchers already bought stay as they are.
 *
 *   --mode=plan  --run-as=<UserID>   read only: prints each reward's price now and the new price
 *   --mode=apply --run-as=<UserID>   sets the new prices, then reads them back
 *
 * A reward whose price today is neither the old approved price nor the new one was changed by hand in the admin
 * store, so the script stops before any change and leaves it to the owner.
 *
 * Owner, 2026-12-30 05:07Z: "أطبّق الاتنين" (task: rewards priced in coins should be hard and expensive), about
 * 2.5x the 2026-12-24 catalog, so a customer gets back about 4% of what he spends instead of about 10%.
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

type Price = { coins: number; gems: number };
export const NEW_REWARD_PRICES: ReadonlyArray<{ code: string; old: Price; next: Price }> = [
  { code: 'CAT-20-HAIRCUT', old: { coins: 40, gems: 0 }, next: { coins: 100, gems: 0 } },
  { code: 'CAT-20-HAIRBEARD', old: { coins: 55, gems: 0 }, next: { coins: 130, gems: 0 } },
  { code: 'CAT-25-HAIRBEARD-GEM', old: { coins: 0, gems: 1 }, next: { coins: 50, gems: 1 } },
  { code: 'CAT-50-HAIRCUT', old: { coins: 95, gems: 0 }, next: { coins: 250, gems: 0 } },
  { code: 'CAT-50-HAIRBEARD', old: { coins: 130, gems: 0 }, next: { coins: 320, gems: 0 } },
  { code: 'CAT-FREE-HAIRBEARD', old: { coins: 150, gems: 1 }, next: { coins: 450, gems: 2 } },
  { code: 'CAT-30-PROTEIN', old: { coins: 150, gems: 1 }, next: { coins: 400, gems: 2 } },
  { code: 'CAT-50-PROTEIN', old: { coins: 250, gems: 2 }, next: { coins: 700, gems: 3 } },
  { code: 'CAT-FREE-PROTEIN', old: { coins: 400, gems: 5 }, next: { coins: 1200, gems: 6 } },
];
export const NEW_BOX_PRICE = { nameAr: 'صندوق المفاجأة', old: 60, next: 120 };

const ORIGIN = 'http://localhost:3000';
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3).trim();
function fail(message: string): never { console.error(`STOP: ${message}`); process.exit(1); }
const same = (a: Price, b: Price) => a.coins === b.coins && a.gems === b.gems;

async function main() {
  const mode = arg('mode');
  if (mode !== 'plan' && mode !== 'apply') fail('mode must be plan or apply');
  const runAs = Number(arg('run-as'));
  if (!Number.isSafeInteger(runAs) || runAs < 1) fail('run-as must be a user id');
  const { getPool, closePool, sql } = await import('../../src/lib/db');
  try {
    const pool = await getPool();
    const tenantId = String(process.env.CUT_CLUB_AUTH_TENANT_ID ?? '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(tenantId)) fail('CUT_CLUB_AUTH_TENANT_ID is not set');
    const branch = await pool.request().input('tenant', sql.UniqueIdentifier, tenantId).query(
      `SELECT TOP(1) LegacyBranchId FROM dbo.Location WHERE TenantId=@tenant AND Status=N'active' AND LegacyBranchId IS NOT NULL ORDER BY LegacyBranchId;`);
    const branchId = Number(branch.recordset[0]?.LegacyBranchId);
    if (!Number.isSafeInteger(branchId) || branchId < 1) fail('no active branch for the tenant');
    const { resolveServiceIdentity, mintServiceSessionCookie } = await import('../../src/modules/agent-tools/service/identity');
    const who = await resolveServiceIdentity({ runAsUserId: runAs, branchId, tenantId });
    if (!who.ok) fail(`identity refused: ${who.code}`);
    if (who.identity.userLevel !== 'admin') fail('run-as user is not an admin');
    const cookie = mintServiceSessionCookie({ identity: who.identity, tenantId: who.tenantId, membershipId: who.membershipId, branchId: who.branchId, branchCode: who.branchCode });
    console.log(`Acting as admin user ${who.identity.userId} in branch ${branchId}, mode ${mode}`);
    const call = async (method: 'GET' | 'PATCH', url: string, body?: unknown) => {
      const res = await fetch(ORIGIN + url, {
        method, redirect: 'manual', cache: 'no-store',
        headers: { cookie, accept: 'application/json', origin: ORIGIN, 'x-agent-service-caller': 'reward-prices',
          ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose JSON read back from our own admin API, checked field by field
      return { status: res.status, data: (await res.json().catch(() => null)) as Record<string, any> | null };
    };

    const list = await call('GET', '/api/admin/store/items');
    if (list.status !== 200 || !Array.isArray(list.data?.items)) fail(`read store items returned ${list.status}`);
    if (list.data?.pricingV2Enabled !== true) fail('rewards v2 must be on');
    const items = list.data!.items as Array<{ itemId: number; code: string; priceCoins: number; priceGems?: number; stockQuantity: number; isActive: boolean }>;
    const todo: Array<{ itemId: number; code: string; next: Price }> = [];
    for (const p of NEW_REWARD_PRICES) {
      const it = items.find((i) => i.code === p.code);
      if (!it) fail(`${p.code} is not in the store`);
      const now = { coins: Number(it.priceCoins), gems: Number(it.priceGems ?? 0) };
      const state = same(now, p.next) ? 'already new' : same(now, p.old) ? 'will change' : 'CHANGED BY HAND';
      console.log(`item ${it.itemId} ${p.code}: now ${now.coins}c+${now.gems}g -> ${p.next.coins}c+${p.next.gems}g | stock ${it.stockQuantity} | ${it.isActive ? 'active' : 'hidden'} | ${state}`);
      if (state === 'CHANGED BY HAND') fail(`${p.code} price was changed in the admin store; nothing was changed`);
      if (state === 'will change') todo.push({ itemId: it.itemId, code: p.code, next: p.next });
    }
    const view = await call('GET', '/api/admin/cut-club/mystery-box');
    if (view.status !== 200 || view.data?.schemaReady !== true) fail(`read boxes returned ${view.status}`);
    const boxes = view.data!.boxes as Array<{ id: number; nameAr: string; nameEn: string; descriptionAr: string; priceCoins: number; stockQuantity: number;
      isActive: boolean; expiresAfterDays: number | null; prizes: Array<{ rewardItemId: number; weight: number }> }>;
    const box = boxes.find((b) => b.nameAr === NEW_BOX_PRICE.nameAr);
    if (!box) fail('mystery box not found');
    const boxState = box.priceCoins === NEW_BOX_PRICE.next ? 'already new' : box.priceCoins === NEW_BOX_PRICE.old ? 'will change' : 'CHANGED BY HAND';
    console.log(`box ${box.id}: now ${box.priceCoins}c -> ${NEW_BOX_PRICE.next}c | ${box.stockQuantity} boxes | ${box.prizes.length} prizes | ${boxState}`);
    if (boxState === 'CHANGED BY HAND') fail('box price was changed in the admin page; nothing was changed');
    if (mode === 'plan') { console.log(`PLAN: ${todo.length} rewards and ${boxState === 'will change' ? 1 : 0} box would change`); return; }

    for (const t of todo) {
      const r = await call('PATCH', `/api/admin/store/items/${t.itemId}`, { priceCoins: t.next.coins, priceGems: t.next.gems });
      if (r.status !== 200 || r.data?.ok !== true) fail(`${t.code} returned ${r.status} ${JSON.stringify(r.data)}`);
      console.log(`UPDATED item ${t.itemId} ${t.code} ${t.next.coins}c+${t.next.gems}g`);
    }
    if (boxState === 'will change') {
      const r = await call('PATCH', `/api/admin/cut-club/mystery-box/${box.id}`, {
        nameAr: box.nameAr, nameEn: box.nameEn, descriptionAr: box.descriptionAr, priceCoins: NEW_BOX_PRICE.next,
        stockQuantity: box.stockQuantity, expiresAfterDays: box.expiresAfterDays ?? undefined, isActive: box.isActive,
        prizes: box.prizes.map((p) => ({ rewardItemId: p.rewardItemId, weight: p.weight })) });
      if (r.status !== 200 || r.data?.ok !== true) fail(`box returned ${r.status} ${JSON.stringify(r.data)}`);
      console.log(`UPDATED box ${box.id} ${NEW_BOX_PRICE.next}c`);
    }
    const codes = [...NEW_REWARD_PRICES.map((p) => p.code)];
    const back = await pool.request().query<{ ItemID: number; Code: string; ItemType: string; PriceCoins: number; PriceGems: number; StockQuantity: number }>(`
      SELECT ItemID, Code, ItemType, PriceCoins, PriceGems, StockQuantity FROM dbo.TblLoyaltyStoreItem
      WHERE Code IN (${codes.map((c) => `N'${c.replace(/'/g, "''")}'`).join(',')}) OR ItemID=${Number(box.id)} ORDER BY ItemID`);
    let ok = true;
    for (const r of back.recordset) {
      const want = r.ItemID === box.id ? { coins: NEW_BOX_PRICE.next, gems: 0 } : NEW_REWARD_PRICES.find((p) => p.code === r.Code)!.next;
      const good = Number(r.PriceCoins) === want.coins && Number(r.PriceGems) === want.gems;
      if (!good) ok = false;
      console.log(`  item ${r.ItemID} ${r.Code} | ${Number(r.PriceCoins)}c + ${r.PriceGems}g | stock ${r.StockQuantity} | ${good ? 'OK' : 'WRONG'}`);
    }
    if (!ok || back.recordset.length !== NEW_REWARD_PRICES.length + 1) fail('read back does not match');
    console.log('REWARD_PRICES PASS');
  } finally {
    await closePool().catch(() => undefined);
  }
}
if (process.argv[1]?.endsWith('reward-prices-admin.ts'))
  main().catch((err) => { console.error(err instanceof Error ? err.message : err); process.exit(1); });
