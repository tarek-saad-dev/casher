#!/usr/bin/env npx tsx
/**
 * Sets up the owner-approved CUT CLUB mystery box through the app's own admin API, as a real admin
 * user, over loopback on the VPS (same bridge as referral-tree-settings-admin.ts). The routes run every
 * check they run for a browser (admin page access, validation, eligible prizes, one transaction).
 *
 *   --mode=plan                                         read only: active services, prize rewards and boxes
 *   --mode=apply --run-as=<UserID> --fade=<ProID> --hair-beard=<ProID> --protein=<ProID>
 *       create the five prize rewards (0 coins, 0 gems, never sold alone) and the box, or update them
 *       to the approved numbers if they already exist (matched by code). Nothing else can be passed in.
 *   --mode=price --run-as=<UserID>
 *       change only the box's coin price to APPROVED_BOX.priceCoins; its stock, prizes, weights, expiry
 *       and on/off stay exactly as they are now (apply would refill stock to the approved numbers).
 *
 * Owner, 2026-12-30 05:07Z: "طبّق" on the CUT CLUB store re-pricing card: box price 60 -> 150 coins
 * (1 coin ~ 0.4 EGP of discount, same rate as the new reward catalog).
 *
 * Owner, 2026-12-24 12:25Z: "نزله بالنسب دي"; 14:44Z: "أيوه شغّله" (create the prizes and box and switch it on).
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

type Service = 'fade' | 'hairBeard' | 'protein';
export const APPROVED_PRIZES: ReadonlyArray<{ code: string; nameAr: string; nameEn: string; service: Service;
  itemType: 'DISCOUNT_PERCENT' | 'FREE_SERVICE'; value: number | null; stock: number; weight: number }> = [
  { code: 'BOXP-20-FADE', nameAr: 'خصم 20% على الفيد', nameEn: '20% off a fade', service: 'fade', itemType: 'DISCOUNT_PERCENT', value: 20, stock: 40, weight: 60 },
  { code: 'BOXP-20-HAIRBEARD', nameAr: 'خصم 20% على الشعر والدقن', nameEn: '20% off hair and beard', service: 'hairBeard', itemType: 'DISCOUNT_PERCENT', value: 20, stock: 15, weight: 20 },
  { code: 'BOXP-50-FADE', nameAr: 'خصم 50% على الفيد', nameEn: '50% off a fade', service: 'fade', itemType: 'DISCOUNT_PERCENT', value: 50, stock: 10, weight: 15 },
  { code: 'BOXP-50-HAIRBEARD', nameAr: 'خصم 50% على الشعر والدقن', nameEn: '50% off hair and beard', service: 'hairBeard', itemType: 'DISCOUNT_PERCENT', value: 50, stock: 3, weight: 4 },
  { code: 'BOXP-FREE-PROTEIN', nameAr: 'بروتين مجانًا', nameEn: 'Free protein', service: 'protein', itemType: 'FREE_SERVICE', value: null, stock: 2, weight: 1 },
];
export const APPROVED_BOX = { nameAr: 'صندوق المفاجأة', nameEn: 'Mystery box',
  descriptionAr: 'افتح الصندوق بالكوينز، وكل مرة بتكسب خصم أو خدمة.', priceCoins: 150, stockQuantity: 50, expiresAfterDays: 30, isActive: true };
const PRIZE_EXPIRES_DAYS = 30;
const ORIGIN = 'http://localhost:3000';
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3).trim();
function fail(message: string): never { console.error(`STOP: ${message}`); process.exit(1); }
const id = (v: string | undefined) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null; };

async function main() {
  const mode = arg('mode');
  if (mode !== 'plan' && mode !== 'apply' && mode !== 'price') fail('mode must be plan, apply or price');
  const { getPool, closePool, sql } = await import('../../src/lib/db');
  try {
    const pool = await getPool();
    const tenantId = String(process.env.CUT_CLUB_AUTH_TENANT_ID ?? '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(tenantId)) fail('CUT_CLUB_AUTH_TENANT_ID is not set');
    const services = await pool.request().input('tenant', sql.UniqueIdentifier, tenantId).query<{ ProID: number; ProName: string | null; ProNameAr: string | null }>(`
      SELECT ProID, ProName, ProNameAr FROM dbo.TblPro WHERE TenantId=@tenant AND ISNULL(isDeleted,0)=0 AND ProType=N'serv' ORDER BY ProID`);
    if (mode === 'plan') {
      console.log(`Active services (${services.recordset.length}):`);
      for (const s of services.recordset) console.log(`  service ${s.ProID} | ${s.ProNameAr ?? ''} | ${s.ProName ?? ''}`);
      const items = await pool.request().query<{ ItemID: number; Code: string; ItemType: string; IsActive: boolean; StockQuantity: number | null; NameAr: string | null }>(`
        SELECT ItemID, Code, ItemType, IsActive, StockQuantity, NameAr FROM dbo.TblLoyaltyStoreItem
        WHERE Code LIKE N'BOXP-%' OR ItemType=N'MYSTERY_BOX' ORDER BY ItemID`);
      console.log(`Box prize rewards and boxes (${items.recordset.length}):`);
      for (const r of items.recordset) console.log(`  item ${r.ItemID} | ${r.Code} | ${r.ItemType} | ${r.IsActive ? 'active' : 'inactive'} | stock=${r.StockQuantity ?? 'NULL'} | ${r.NameAr ?? ''}`);
      return;
    }
    const runAs = id(arg('run-as'));
    const svc: Record<Service, number | null> = { fade: id(arg('fade')), hairBeard: id(arg('hair-beard')), protein: id(arg('protein')) };
    if (!runAs) fail('run-as must be a user id');
    if (mode === 'apply') for (const [k, v] of Object.entries(svc)) {
      if (!v || !services.recordset.some((s: { ProID: number }) => s.ProID === v)) fail(`${k} must be an active service id of this tenant`);
    }
    const cat = await pool.request().query<{ CategoryID: number }>(`
      SELECT TOP(1) CategoryID FROM dbo.TblLoyaltyStoreCategory ORDER BY CASE WHEN Code=N'MYSTERY' THEN 0 ELSE 1 END, CategoryID`);
    const categoryId = Number(cat.recordset[0]?.CategoryID);
    if (!Number.isSafeInteger(categoryId) || categoryId < 1) fail('no store category');
    const branch = await pool.request().input('tenant', sql.UniqueIdentifier, tenantId).query(
      `SELECT TOP(1) LegacyBranchId FROM dbo.Location WHERE TenantId=@tenant AND Status=N'active' AND LegacyBranchId IS NOT NULL ORDER BY LegacyBranchId;`);
    const branchId = Number(branch.recordset[0]?.LegacyBranchId);
    if (!Number.isSafeInteger(branchId) || branchId < 1) fail('no active branch for the tenant');
    const { resolveServiceIdentity, mintServiceSessionCookie } = await import('../../src/modules/agent-tools/service/identity');
    const who = await resolveServiceIdentity({ runAsUserId: runAs, branchId, tenantId });
    if (!who.ok) fail(`identity refused: ${who.code}`);
    if (who.identity.userLevel !== 'admin') fail('run-as user is not an admin');
    const cookie = mintServiceSessionCookie({ identity: who.identity, tenantId: who.tenantId, membershipId: who.membershipId, branchId: who.branchId, branchCode: who.branchCode });
    console.log(`Acting as admin user ${who.identity.userId} (${who.identity.userName}) in branch ${branchId}`);
    const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown) => {
      const res = await fetch(ORIGIN + url, {
        method, redirect: 'manual', cache: 'no-store',
        headers: { cookie, accept: 'application/json', origin: ORIGIN, 'x-agent-service-caller': 'mystery-box-setup',
          ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose JSON read back from our own admin API, checked field by field
      return { status: res.status, data: (await res.json().catch(() => null)) as Record<string, any> | null };
    };
    if (mode === 'price') {
      const view = await call('GET', '/api/admin/cut-club/mystery-box');
      if (view.status !== 200 || view.data?.schemaReady !== true) fail(`read boxes returned ${view.status} ${JSON.stringify(view.data)}`);
      type ViewBox = { id: number; nameAr: string; nameEn: string; descriptionAr: string; priceCoins: number; stockQuantity: number;
        isActive: boolean; expiresAfterDays: number | null; prizes: Array<{ rewardItemId: number; weight: number }> };
      const box = (view.data?.boxes as ViewBox[]).find((b) => b.nameAr === APPROVED_BOX.nameAr);
      if (!box) fail('box not found');
      if (!box.prizes.length) fail('box has no prizes');
      console.log(`Box ${box.id} before: ${box.priceCoins} coins, ${box.stockQuantity} boxes, ${box.isActive ? 'active' : 'hidden'}, ${box.prizes.length} prizes`);
      const saved = await call('PATCH', `/api/admin/cut-club/mystery-box/${box.id}`, {
        nameAr: box.nameAr, nameEn: box.nameEn, descriptionAr: box.descriptionAr, priceCoins: APPROVED_BOX.priceCoins,
        stockQuantity: box.stockQuantity, expiresAfterDays: box.expiresAfterDays ?? undefined, isActive: box.isActive,
        prizes: box.prizes.map((p) => ({ rewardItemId: p.rewardItemId, weight: p.weight })) });
      if (saved.status !== 200 || saved.data?.ok !== true) fail(`box save returned ${saved.status} ${JSON.stringify(saved.data)}`);
      const after = await call('GET', '/api/admin/cut-club/mystery-box');
      const b = (after.data?.boxes as ViewBox[] | undefined)?.find((x) => x.id === box.id);
      if (!b) fail('box not found after save');
      console.log(`Box ${b.id} after: ${b.priceCoins} coins, ${b.stockQuantity} boxes, ${b.isActive ? 'active' : 'hidden'}, ${b.prizes.length} prizes`);
      if (Number(b.priceCoins) !== APPROVED_BOX.priceCoins || b.stockQuantity !== box.stockQuantity || b.isActive !== box.isActive
        || b.prizes.length !== box.prizes.length) fail('box changed in more than its price');
      console.log('MYSTERY_BOX_PRICE PASS');
      return;
    }
    const list = await call('GET', '/api/admin/store/items');
    if (list.status !== 200 || !Array.isArray(list.data?.items)) fail(`read store items returned ${list.status}`);
    if (list.data?.prizeOnlyRewardsEnabled !== true) fail('prize-only rewards are not allowed: rewards v2 must be on');
    const prizeIds: { rewardItemId: number; weight: number }[] = [];
    for (const p of APPROVED_PRIZES) {
      const body = { code: p.code, nameAr: p.nameAr, nameEn: p.nameEn, descriptionAr: 'جايزة من صندوق المفاجأة', descriptionEn: 'Mystery box prize',
        itemType: p.itemType, priceCoins: 0, priceGems: 0, value: p.value, serviceId: svc[p.service], categoryId,
        stockQuantity: p.stock, unlimitedStock: false, expiresAfterDays: PRIZE_EXPIRES_DAYS, isActive: true, isFeatured: false, sortOrder: 0 };
      const existing = (list.data!.items as Array<{ itemId: number; code: string }>).find((i) => i.code === p.code);
      const r = existing
        ? await call('PATCH', `/api/admin/store/items/${existing.itemId}`, { nameAr: body.nameAr, nameEn: body.nameEn, itemType: body.itemType,
            priceCoins: 0, priceGems: 0, value: body.value, serviceId: body.serviceId, stockQuantity: body.stockQuantity, unlimitedStock: false,
            expiresAfterDays: PRIZE_EXPIRES_DAYS, isActive: true })
        : await call('POST', '/api/admin/store/items', body);
      const itemId = Number(r.data?.item?.itemId ?? existing?.itemId);
      if (r.status !== 200 || r.data?.ok !== true || !Number.isSafeInteger(itemId)) fail(`${p.code} returned ${r.status} ${JSON.stringify(r.data)}`);
      console.log(`${existing ? 'UPDATED' : 'CREATED'} prize item ${itemId} ${p.code} stock=${p.stock} weight=${p.weight}`);
      prizeIds.push({ rewardItemId: itemId, weight: p.weight });
    }
    const view = await call('GET', '/api/admin/cut-club/mystery-box');
    if (view.status !== 200 || view.data?.schemaReady !== true) fail(`read boxes returned ${view.status} ${JSON.stringify(view.data)}`);
    const box = (view.data?.boxes as Array<{ id: number; nameAr: string }>).find((b) => b.nameAr === APPROVED_BOX.nameAr);
    const saved = box
      ? await call('PATCH', `/api/admin/cut-club/mystery-box/${box.id}`, { ...APPROVED_BOX, prizes: prizeIds })
      : await call('POST', '/api/admin/cut-club/mystery-box', { ...APPROVED_BOX, prizes: prizeIds });
    if (saved.status !== 200 || saved.data?.ok !== true) fail(`box save returned ${saved.status} ${JSON.stringify(saved.data)}`);
    console.log(`${box ? 'UPDATED' : 'CREATED'} box ${saved.data?.boxId} price=${APPROVED_BOX.priceCoins} stock=${APPROVED_BOX.stockQuantity}`);
    const after = await call('GET', '/api/admin/cut-club/mystery-box');
    const b = (after.data?.boxes as Array<{ id: number; priceCoins: number; stockQuantity: number; isActive: boolean;
      prizes: Array<{ nameAr: string; weight: number; chancePercent: number; stockQuantity: number; drawable: boolean }> }>)
      .find((x) => x.id === saved.data?.boxId);
    if (!b) fail('box not found after save');
    console.log(`Box ${b.id}: ${b.priceCoins} coins, ${b.stockQuantity} boxes, ${b.isActive ? 'active' : 'hidden'}; customer switch ${after.data?.enabled ? 'on' : 'off'}`);
    for (const p of b.prizes) console.log(`  ${p.nameAr} | weight ${p.weight} | chance ${p.chancePercent}% | stock ${p.stockQuantity} | ${p.drawable ? 'drawable' : 'NOT drawable'}`);
    if (b.prizes.length !== APPROVED_PRIZES.length || b.prizes.some((p) => !p.drawable)) fail('not every prize can be drawn');
    console.log('MYSTERY_BOX_SETUP PASS');
  } finally {
    await closePool();
  }
}
if (process.argv[1]?.endsWith('mystery-box-setup-admin.ts'))
  main().catch((err) => { console.error(err instanceof Error ? err.message : err); process.exit(1); });
