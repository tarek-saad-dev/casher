#!/usr/bin/env npx tsx
/**
 * Publishes the owner-approved CUT CLUB reward catalog through the app's own admin API, as a real admin
 * user, over loopback on the VPS (same bridge as mystery-box-setup-admin.ts). The store route runs every
 * check it runs for a browser (admin page access, a real service, a price, a whole percent).
 *
 *   --mode=apply --run-as=<UserID> --haircut=<ProID> --hair-beard=<ProID> --protein=<ProID>
 *       create the approved rewards, or update them to the approved numbers if they already exist (matched
 *       by code), then read back how many of them the website store can sell. Nothing else can be passed in.
 *
 * Owner, 2026-12-24 15:46Z: "تمام انشر متجر المكافئات" (publish the 10-reward catalog proposed 2026-12-23 16:36Z;
 * "fade" = حلاقة شعر, his answer 14:58Z). The groom Essential package reward is left out: a package is not one
 * cashier service, so a discount reward cannot be applied to it.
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

type Service = 'haircut' | 'hairBeard' | 'protein';
type Kind = 'DISCOUNT_PERCENT' | 'FREE_SERVICE';
export const APPROVED_CATALOG: ReadonlyArray<{ code: string; nameAr: string; nameEn: string; service: Service; itemType: Kind;
  value: number | null; priceCoins: number; priceGems: number; stock: number }> = [
  { code: 'CAT-20-HAIRCUT', nameAr: 'خصم 20% على حلاقة الشعر', nameEn: '20% off a haircut', service: 'haircut', itemType: 'DISCOUNT_PERCENT', value: 20, priceCoins: 40, priceGems: 0, stock: 60 },
  { code: 'CAT-20-HAIRBEARD', nameAr: 'خصم 20% على الشعر والدقن', nameEn: '20% off hair and beard', service: 'hairBeard', itemType: 'DISCOUNT_PERCENT', value: 20, priceCoins: 55, priceGems: 0, stock: 60 },
  { code: 'CAT-25-HAIRBEARD-GEM', nameAr: 'خصم 25% على الشعر والدقن', nameEn: '25% off hair and beard', service: 'hairBeard', itemType: 'DISCOUNT_PERCENT', value: 25, priceCoins: 0, priceGems: 1, stock: 15 },
  { code: 'CAT-50-HAIRCUT', nameAr: 'خصم 50% على حلاقة الشعر', nameEn: '50% off a haircut', service: 'haircut', itemType: 'DISCOUNT_PERCENT', value: 50, priceCoins: 95, priceGems: 0, stock: 25 },
  { code: 'CAT-50-HAIRBEARD', nameAr: 'خصم 50% على الشعر والدقن', nameEn: '50% off hair and beard', service: 'hairBeard', itemType: 'DISCOUNT_PERCENT', value: 50, priceCoins: 130, priceGems: 0, stock: 25 },
  { code: 'CAT-FREE-HAIRBEARD', nameAr: 'شعر ودقن مجانًا', nameEn: 'Free hair and beard', service: 'hairBeard', itemType: 'FREE_SERVICE', value: null, priceCoins: 150, priceGems: 1, stock: 10 },
  { code: 'CAT-30-PROTEIN', nameAr: 'خصم 30% على بروتين أرجان أونكس شعر قصير', nameEn: '30% off short-hair Argan Onix protein', service: 'protein', itemType: 'DISCOUNT_PERCENT', value: 30, priceCoins: 150, priceGems: 1, stock: 10 },
  { code: 'CAT-50-PROTEIN', nameAr: 'خصم 50% على بروتين أرجان أونكس شعر قصير', nameEn: '50% off short-hair Argan Onix protein', service: 'protein', itemType: 'DISCOUNT_PERCENT', value: 50, priceCoins: 250, priceGems: 2, stock: 5 },
  { code: 'CAT-FREE-PROTEIN', nameAr: 'بروتين أرجان أونكس شعر قصير مجانًا', nameEn: 'Free short-hair Argan Onix protein', service: 'protein', itemType: 'FREE_SERVICE', value: null, priceCoins: 400, priceGems: 5, stock: 2 },
];
const EXPIRES_DAYS = 30;
const ORIGIN = 'http://localhost:3000';
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3).trim();
function fail(message: string): never { console.error(`STOP: ${message}`); process.exit(1); }
const id = (v: string | undefined) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null; };

async function main() {
  if (arg('mode') !== 'apply') fail('mode must be apply');
  const runAs = id(arg('run-as'));
  const svc: Record<Service, number | null> = { haircut: id(arg('haircut')), hairBeard: id(arg('hair-beard')), protein: id(arg('protein')) };
  if (!runAs) fail('run-as must be a user id');
  const { getPool, closePool, sql } = await import('../../src/lib/db');
  try {
    const pool = await getPool();
    const tenantId = String(process.env.CUT_CLUB_AUTH_TENANT_ID ?? '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(tenantId)) fail('CUT_CLUB_AUTH_TENANT_ID is not set');
    const services = await pool.request().input('tenant', sql.UniqueIdentifier, tenantId).query<{ ProID: number; ProNameAr: string | null }>(`
      SELECT ProID, ProNameAr FROM dbo.TblPro WHERE TenantId=@tenant AND ISNULL(isDeleted,0)=0 AND ProType=N'serv'`);
    for (const [k, v] of Object.entries(svc)) {
      if (!v || !services.recordset.some((s: { ProID: number }) => s.ProID === v)) fail(`${k} must be an active service id of this tenant`);
    }
    const cat = await pool.request().query<{ CategoryID: number }>(`
      SELECT TOP(1) CategoryID FROM dbo.TblLoyaltyStoreCategory ORDER BY CASE WHEN Code=N'SERVICES' THEN 0 ELSE 1 END, CategoryID`);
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
        headers: { cookie, accept: 'application/json', origin: ORIGIN, 'x-agent-service-caller': 'reward-catalog-setup',
          ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose JSON read back from our own admin API, checked field by field
      return { status: res.status, data: (await res.json().catch(() => null)) as Record<string, any> | null };
    };
    const list = await call('GET', '/api/admin/store/items');
    if (list.status !== 200 || !Array.isArray(list.data?.items)) fail(`read store items returned ${list.status}`);
    if (list.data?.pricingV2Enabled !== true) fail('rewards v2 must be on');
    const ids: number[] = [];
    for (const p of APPROVED_CATALOG) {
      const fields = { nameAr: p.nameAr, nameEn: p.nameEn, itemType: p.itemType, priceCoins: p.priceCoins, priceGems: p.priceGems,
        value: p.value, serviceId: svc[p.service], stockQuantity: p.stock, unlimitedStock: false, expiresAfterDays: EXPIRES_DAYS, isActive: true };
      const existing = (list.data!.items as Array<{ itemId: number; code: string }>).find((i) => i.code === p.code);
      const r = existing
        ? await call('PATCH', `/api/admin/store/items/${existing.itemId}`, fields)
        : await call('POST', '/api/admin/store/items', { ...fields, code: p.code, categoryId, descriptionAr: '', descriptionEn: '', isFeatured: false, sortOrder: 0 });
      const itemId = Number(r.data?.item?.itemId ?? existing?.itemId);
      if (r.status !== 200 || r.data?.ok !== true || !Number.isSafeInteger(itemId)) fail(`${p.code} returned ${r.status} ${JSON.stringify(r.data)}`);
      console.log(`${existing ? 'UPDATED' : 'CREATED'} item ${itemId} ${p.code} coins=${p.priceCoins} gems=${p.priceGems} stock=${p.stock}`);
      ids.push(itemId);
    }
    // Read back with the website store's own rules: active, tenant-wide, a real active service, a price, counted stock.
    const r = await pool.request().input('tenant', sql.UniqueIdentifier, tenantId).query<{ ItemID: number; NameAr: string; PriceCoins: number; PriceGems: number; StockQuantity: number }>(`
      SELECT s.ItemID, s.NameAr, s.PriceCoins, s.PriceGems, s.StockQuantity FROM dbo.TblLoyaltyStoreItem s
      JOIN dbo.TblPro p ON p.ProID=s.ServiceID AND p.TenantId=@tenant AND p.isDeleted=0 AND p.ProType=N'serv'
      WHERE s.ItemID IN (${ids.join(',')}) AND s.SalonID IS NULL AND s.IsActive=1 AND s.UnlimitedStock=0 AND s.StockQuantity>0
        AND (s.ItemType='FREE_SERVICE' OR (s.ItemType='DISCOUNT_PERCENT' AND s.Value BETWEEN 1 AND 99 AND s.Value=FLOOR(s.Value)))
        AND (s.PriceCoins>0 OR s.PriceGems>0)
      ORDER BY s.ItemID`);
    console.log(`Sellable on the website: ${r.recordset.length} of ${ids.length}`);
    for (const x of r.recordset) console.log(`  item ${x.ItemID} | ${Number(x.PriceCoins)} coins + ${x.PriceGems} gems | stock ${x.StockQuantity} | ${x.NameAr}`);
    if (r.recordset.length !== ids.length) fail('not every reward can be sold');
    console.log('REWARD_CATALOG_SETUP PASS');
  } finally {
    await closePool();
  }
}
if (process.argv[1]?.endsWith('reward-catalog-setup-admin.ts'))
  main().catch((err) => { console.error(err instanceof Error ? err.message : err); process.exit(1); });
