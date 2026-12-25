/**
 * Booking Phase 2 — public services catalog loader + bounded cache.
 */
import 'server-only';
import { getPool, sql } from '@/lib/db';
import { requireMasterDataTenantId } from '@/platform/masterData/tenantScope';
import { ensureTblProImageUrlColumn, tblProImageUrlSelect } from '@/lib/migrations/ensureServiceImageUrl';
import {
  ensureTblCatSortOrderColumn,
  tblCatSortOrderSelect,
} from '@/lib/migrations/ensureCategorySortOrder';
import {
  ensureTblCatIsActiveColumn,
  tblCatActiveWhere,
} from '@/lib/migrations/ensureCategoryIsActive';
import {
  ensureTblProSortOrderColumn,
  tblProSortOrderSelect,
} from '@/lib/migrations/ensureServiceSortOrder';
import type { PublicBookingBranchContext } from '@/lib/booking/publicBookingBranchContext';
import {
  PUBLIC_BOOKING_CURRENCY,
  PUBLIC_BOOKING_PRICING_SCOPE,
  PUBLIC_BOOKING_SERVICE_CONTRACT_VERSION,
  UNCATEGORIZED_CATEGORY_ID,
  UNCATEGORIZED_CATEGORY_NAME_AR,
  UNCATEGORIZED_CATEGORY_NAME_EN,
  categoryKey,
  compareCategories,
  compareServices,
  evaluateServiceEligibility,
  resolveCategoryNames,
  resolvePublicServiceImageUrl,
  resolveServiceDisplayNames,
  sanitizePublicDescription,
  type PublicBookingServiceRow,
} from '@/lib/booking/publicBookingServicePolicy';

export {
  isServiceEligibleForPublicBooking,
  evaluateServiceEligibility,
  resolvePublicCatalogDurationMinutes,
  resolvePublicCatalogPrice,
} from '@/lib/booking/publicBookingServicePolicy';

const CACHE_TTL_MS = 30_000;
const CACHE_MAX = 32;
const cacheRootKey = '__pos_public_booking_services_v3';
/** Top services by historical invoice lines for the booking widget. */
export const PUBLIC_BOOKING_MOST_POPULAR_LIMIT = 8;

export type PublicBookingServiceWire = {
  serviceId: number;
  /** Legacy flat-list alias */
  id: number;
  nameAr: string;
  nameEn: string;
  /** Legacy flat-list display name (Arabic-first for booking UI) */
  name: string;
  descriptionAr: string | null;
  descriptionEn: string | null;
  price: number;
  durationMinutes: number;
  sortOrder: number;
  bookable: true;
  imageUrl: string | null;
  /** Alias of imageUrl for clients that mirror the barbers wire. */
  photoUrl: string | null;
  categoryId: string;
  /** @deprecated Prefer categoryNameAr — kept for older clients */
  categoryName: string;
  categoryNameAr: string;
  categoryNameEn: string;
  /** Present on `mostPopular.services` only (1 = most booked). */
  popularityRank?: number;
};

export type PublicBookingMostPopularWire = {
  id: 'most_popular';
  title: string;
  titleAr: string;
  titleEn: string;
  services: PublicBookingServiceWire[];
};

export type PublicBookingCategoryWire = {
  /** Stable string id (CatID as string, or `uncategorized`). */
  categoryId: string;
  /** Numeric CatID when available; null for uncategorized. */
  id: number | null;
  /** Arabic-first display name (preferred for UI). */
  name: string;
  nameAr: string;
  nameEn: string;
  /** Aliases matching the legacy `groups[]` shape. */
  categoryName: string;
  categoryNameAr: string;
  categoryNameEn: string;
  sortOrder: number;
  serviceCount: number;
  services: PublicBookingServiceWire[];
};

export type PublicBookingServicesCatalogResponse = {
  ok: true;
  branch: {
    branchCode: string;
    branchName: string;
  };
  currency: typeof PUBLIC_BOOKING_CURRENCY;
  pricingScope: typeof PUBLIC_BOOKING_PRICING_SCOPE;
  /** Top booked services for the booking UI "Most Popular" section. */
  mostPopular: PublicBookingMostPopularWire;
  categories: PublicBookingCategoryWire[];
  /** Flat compatibility list (same services, deterministic order). */
  services: PublicBookingServiceWire[];
  /** Legacy groups shape for older clients. */
  groups: Array<{
    categoryId: string;
    categoryName: string;
    categoryNameAr: string;
    categoryNameEn: string;
    sortOrder?: number;
    serviceCount?: number;
    services: PublicBookingServiceWire[];
  }>;
  meta: {
    serviceCount: number;
    categoryCount: number;
    mostPopularCount: number;
    generatedAt: string;
    catalogVersion: string;
    contractVersion: string;
    pricingScope: typeof PUBLIC_BOOKING_PRICING_SCOPE;
    /** Client should render `categories` (not the flat `services` list). */
    preferredShape: 'categories';
  };
};

type CacheEntry = {
  expiresAt: number;
  key: string;
  value: PublicBookingServicesCatalogResponse;
};

function getCacheMap(): Map<string, CacheEntry> {
  const g = globalThis as typeof globalThis & {
    [cacheRootKey]?: Map<string, CacheEntry>;
  };
  if (!g[cacheRootKey]) g[cacheRootKey] = new Map();
  return g[cacheRootKey]!;
}

const STAMP_TTL_MS = 20_000;
const stampRootKey = '__pos_public_booking_services_stamp_v1';

export function invalidatePublicBookingServicesCache(branchCode?: string): void {
  const map = getCacheMap();
  if (!branchCode) {
    map.clear();
  } else {
    const segment = `::${branchCode.toUpperCase()}::`;
    for (const k of map.keys()) {
      if (k.includes(segment)) map.delete(k);
    }
  }
  const g = globalThis as typeof globalThis & {
    [stampRootKey]?: Map<string, { expiresAt: number; value: string }>;
  };
  delete g[stampRootKey];
  void import('@/lib/booking/v2Frontend/buildPublicBootstrap').then((m) => {
    m.invalidatePublicBookingV2Bootstrap();
  });
}

async function loadCatalogVersionStamp(tenantId: string): Promise<string> {
  const db = await getPool();
  try {
    const res = await db.request().input('tenantId', sql.UniqueIdentifier, tenantId).query(`
      SELECT
        (SELECT COUNT(*) FROM dbo.TblPro WHERE TenantId = @tenantId) AS ProCount,
        (SELECT COUNT(*) FROM dbo.TblPro WHERE TenantId = @tenantId AND ISNULL(isDeleted,0)=0) AS ActiveCount,
        (SELECT ISNULL(SUM(ProID),0) FROM dbo.TblPro WHERE TenantId = @tenantId) AS ProIdSum,
        (SELECT ISNULL(SUM(CAST(ISNULL(SPrice1,0) AS BIGINT)),0) FROM dbo.TblPro WHERE TenantId = @tenantId) AS PriceSum,
        (SELECT ISNULL(SUM(CAST(ISNULL(DurationMinutes,0) AS BIGINT)),0) FROM dbo.TblPro WHERE TenantId = @tenantId) AS DurSum,
        (SELECT ISNULL(SUM(CAST(ISNULL(CatID,0) AS BIGINT)),0) FROM dbo.TblPro WHERE TenantId = @tenantId) AS CatSum,
        (SELECT ISNULL(SUM(CAST(ISNULL(SortOrder,0) AS BIGINT)),0) FROM dbo.TblCat WHERE TenantId = @tenantId) AS CatSortSum
    `);
    const r = res.recordset[0] ?? {};
    return [
      r.ProCount,
      r.ActiveCount,
      r.ProIdSum,
      r.PriceSum,
      r.DurSum,
      r.CatSum,
      r.CatSortSum,
      PUBLIC_BOOKING_SERVICE_CONTRACT_VERSION,
      PUBLIC_BOOKING_PRICING_SCOPE,
    ].join('|');
  } catch {
    return `fallback|${Date.now()}|${PUBLIC_BOOKING_SERVICE_CONTRACT_VERSION}`;
  }
}

async function loadCatalogVersionStampCached(tenantId: string): Promise<string> {
  const g = globalThis as typeof globalThis & {
    [stampRootKey]?: Map<string, { expiresAt: number; value: string }>;
  };
  if (!(g[stampRootKey] instanceof Map)) g[stampRootKey] = new Map();
  const stamps = g[stampRootKey]!;
  const hit = stamps.get(tenantId);
  if (hit && hit.expiresAt > Date.now()) return hit.value;
  const value = await loadCatalogVersionStamp(tenantId);
  stamps.set(tenantId, { expiresAt: Date.now() + STAMP_TTL_MS, value });
  return value;
}

/** The catalogue is the branch tenant's catalogue; a context without a tenant fails closed. */
function requirePublicCatalogTenantId(ctx: Pick<PublicBookingBranchContext, 'tenantId'>): string {
  return requireMasterDataTenantId(ctx.tenantId, 'public booking catalogue');
}

function branchContextVersion(ctx: PublicBookingBranchContext): string {
  return [
    ctx.branchCode,
    ctx.publicBookingEnabled ? '1' : '0',
    ctx.bookingEnabled ? '1' : '0',
    ctx.branchName,
  ].join('|');
}

function cacheKeyFor(
  tenantId: string,
  branchCode: string,
  branchVersion: string,
  catalogVersion: string,
): string {
  return [
    tenantId,
    branchCode.toUpperCase(),
    branchVersion,
    catalogVersion,
    PUBLIC_BOOKING_PRICING_SCOPE,
    PUBLIC_BOOKING_SERVICE_CONTRACT_VERSION,
  ].join('::');
}

async function loadRawServiceRows(tenantId: string): Promise<PublicBookingServiceRow[]> {
  const db = await getPool();
  const hasImageUrl = await ensureTblProImageUrlColumn(db);
  const hasSortOrder = await ensureTblCatSortOrderColumn(db);
  const imageUrlCol = tblProImageUrlSelect(hasImageUrl);
  const hasIsActive = await ensureTblCatIsActiveColumn(db);
  const hasProSortOrder = await ensureTblProSortOrderColumn(db);
  const sortOrderCol = tblCatSortOrderSelect(hasSortOrder);
  const activeWhere = tblCatActiveWhere(hasIsActive);
  const proSortOrderCol = tblProSortOrderSelect(hasProSortOrder);

  const result = await db.request().input('tenantId', sql.UniqueIdentifier, tenantId).query(`
    SELECT
      p.ProID,
      p.ProName,
      p.ProNameAr,
      p.SPrice1,
      p.DurationMinutes,
      ISNULL(p.isDeleted, 0) AS isDeleted,
      ISNULL(p.ProType, N'') AS ProType,
      p.CatID,
      c.CatName,
      c.CatType,
      ${sortOrderCol},
      ${proSortOrderCol},
      ${imageUrlCol}
    FROM dbo.TblPro p
    LEFT JOIN dbo.TblCat c ON c.CatID = p.CatID AND c.TenantId = p.TenantId
    WHERE p.TenantId = @tenantId
      ${activeWhere}
    ORDER BY ISNULL(c.SortOrder, 999999), ISNULL(c.CatName, N''), ISNULL(p.SortOrder, 0), p.ProID
  `);

  // "Most popular" counts change slowly; read them on their own, tenant-bound,
  // and keep them for hours instead of counting every invoice line on each miss.
  const popularity = await loadServicePopularityCached(db, tenantId);
  return (result.recordset as Omit<PublicBookingServiceRow, 'SalesCount'>[]).map((r) => ({
    ...r,
    SalesCount: popularity.get(Number(r.ProID)) ?? 0,
  })) as PublicBookingServiceRow[];
}

const POPULARITY_TTL_MS = 6 * 60 * 60 * 1000;
const popularityCache = new Map<string, { expiresAt: number; value: Map<number, number>; pending?: Promise<Map<number, number>> }>();

/** Sales count per service for one tenant. Stale value is served while a refresh runs. */
async function loadServicePopularityCached(db: Awaited<ReturnType<typeof getPool>>, tenantId: string): Promise<Map<number, number>> {
  const hit = popularityCache.get(tenantId);
  const now = Date.now();
  if (hit && hit.expiresAt > now) return hit.value;
  if (hit?.pending) return hit.value;
  const pending = db.request().input('tenantId', sql.UniqueIdentifier, tenantId).query<{ ProID: number; SalesCount: number }>(`
      SELECT d.ProID, COUNT(*) AS SalesCount
      FROM dbo.TblinvServDetail d
      INNER JOIN dbo.TblPro p ON p.ProID = d.ProID AND p.TenantId = @tenantId
      GROUP BY d.ProID
    `).then((r: { recordset: { ProID: number; SalesCount: number }[] }) => {
      const m = new Map<number, number>();
      for (const row of r.recordset) m.set(Number(row.ProID), Number(row.SalesCount) || 0);
      popularityCache.set(tenantId, { expiresAt: Date.now() + POPULARITY_TTL_MS, value: m });
      return m;
    }).catch(() => {
      // Popularity is decoration: on failure keep the old counts (or none) and retry in 5 minutes.
      const old = popularityCache.get(tenantId)?.value ?? new Map<number, number>();
      popularityCache.set(tenantId, { expiresAt: Date.now() + 5 * 60 * 1000, value: old });
      return old;
    });
  if (hit) {
    popularityCache.set(tenantId, { ...hit, pending });
    return hit.value;
  }
  return pending;
}

function toWireService(
  row: PublicBookingServiceRow,
  price: number,
  durationMinutes: number,
  catId: string,
  categoryNameAr: string,
  categoryNameEn: string,
  sortOrder: number,
): PublicBookingServiceWire {
  const { nameAr, nameEn } = resolveServiceDisplayNames(row.ProName, row.ProNameAr);
  const imageUrl = resolvePublicServiceImageUrl({
    imageUrl: row.ImageUrl,
    proName: row.ProName,
    proNameAr: row.ProNameAr,
    nameEn,
    nameAr,
  });
  return {
    serviceId: Number(row.ProID),
    id: Number(row.ProID),
    nameAr,
    nameEn,
    name: nameAr || nameEn,
    descriptionAr: sanitizePublicDescription(row.DescriptionAr),
    descriptionEn: sanitizePublicDescription(row.DescriptionEn),
    price,
    durationMinutes,
    sortOrder,
    bookable: true,
    imageUrl,
    photoUrl: imageUrl,
    categoryId: catId,
    categoryName: categoryNameAr,
    categoryNameAr,
    categoryNameEn,
  };
}

/**
 * Pure assembly — exported for unit tests.
 */
export function buildPublicServicesCatalog(
  rows: PublicBookingServiceRow[],
  ctx: Pick<PublicBookingBranchContext, 'branchCode' | 'branchName'>,
  catalogVersion: string,
  generatedAt = new Date().toISOString(),
): PublicBookingServicesCatalogResponse {
  const seen = new Set<number>();
  const catMap = new Map<
    string,
    {
      categoryId: string;
      nameAr: string;
      nameEn: string;
      sortOrder: number;
      services: PublicBookingServiceWire[];
    }
  >();
  const popularCandidates: Array<{ wire: PublicBookingServiceWire; salesCount: number }> = [];

  for (const row of rows) {
    const evalResult = evaluateServiceEligibility(row);
    if (!evalResult.eligible || evalResult.price == null || evalResult.durationMinutes == null) {
      continue;
    }
    const serviceId = Number(row.ProID);
    if (!Number.isFinite(serviceId) || seen.has(serviceId)) continue;
    seen.add(serviceId);

    const catId = categoryKey(row.CatID);
    const isUncategorized = catId === UNCATEGORIZED_CATEGORY_ID;
    const names = isUncategorized
      ? { nameAr: UNCATEGORIZED_CATEGORY_NAME_AR, nameEn: UNCATEGORIZED_CATEGORY_NAME_EN }
      : resolveCategoryNames(row.CatName);
    const catSort = isUncategorized
      ? 999999
      : Number.isFinite(Number(row.SortOrder))
        ? Number(row.SortOrder)
        : 999;

    if (!catMap.has(catId)) {
      catMap.set(catId, {
        categoryId: catId,
        nameAr: names.nameAr,
        nameEn: names.nameEn,
        sortOrder: catSort,
        services: [],
      });
    }

    const serviceSort = 0; // no persisted service SortOrder — name then ProID
    const wire = toWireService(
      row,
      evalResult.price,
      evalResult.durationMinutes,
      catId,
      names.nameAr,
      names.nameEn,
      serviceSort,
    );
    catMap.get(catId)!.services.push(wire);

    const salesCount = Math.max(0, Number(row.SalesCount) || 0);
    popularCandidates.push({ wire, salesCount });
  }

  const categories = Array.from(catMap.values())
    .map((cat) => {
      const services = [...cat.services].sort((a, b) =>
        compareServices(
          { sortOrder: a.sortOrder, nameAr: a.nameAr, serviceId: a.serviceId },
          { sortOrder: b.sortOrder, nameAr: b.nameAr, serviceId: b.serviceId },
        ),
      );
      const ranked = services.map((s, idx) => ({ ...s, sortOrder: idx + 1 }));
      const numericId =
        cat.categoryId === UNCATEGORIZED_CATEGORY_ID
          ? null
          : Number.isFinite(Number(cat.categoryId))
            ? Number(cat.categoryId)
            : null;
      return {
        categoryId: cat.categoryId,
        id: numericId,
        name: cat.nameAr,
        nameAr: cat.nameAr,
        nameEn: cat.nameEn,
        categoryName: cat.nameAr,
        categoryNameAr: cat.nameAr,
        categoryNameEn: cat.nameEn,
        sortOrder: cat.sortOrder,
        serviceCount: ranked.length,
        services: ranked,
      } satisfies PublicBookingCategoryWire;
    })
    .filter((c) => c.services.length > 0)
    .sort((a, b) =>
      compareCategories(
        { sortOrder: a.sortOrder, nameAr: a.nameAr, categoryId: a.categoryId },
        { sortOrder: b.sortOrder, nameAr: b.nameAr, categoryId: b.categoryId },
      ),
    );

  const services = categories.flatMap((c) => c.services);
  const groups = categories.map((c) => ({
    categoryId: c.categoryId,
    categoryName: c.categoryName,
    categoryNameAr: c.categoryNameAr,
    categoryNameEn: c.categoryNameEn,
    sortOrder: c.sortOrder,
    serviceCount: c.serviceCount,
    services: c.services,
  }));

  const mostPopularServices = [...popularCandidates]
    .filter((c) => c.salesCount > 0)
    .sort((a, b) => {
      if (b.salesCount !== a.salesCount) return b.salesCount - a.salesCount;
      return a.wire.serviceId - b.wire.serviceId;
    })
    .slice(0, PUBLIC_BOOKING_MOST_POPULAR_LIMIT)
    .map((c, idx) => ({
      ...c.wire,
      sortOrder: idx + 1,
      popularityRank: idx + 1,
    }));

  const mostPopular: PublicBookingMostPopularWire = {
    id: 'most_popular',
    title: 'الأكثر طلباً',
    titleAr: 'الأكثر طلباً',
    titleEn: 'Most Popular',
    services: mostPopularServices,
  };

  return {
    ok: true,
    branch: {
      branchCode: ctx.branchCode,
      branchName: ctx.branchName,
    },
    currency: PUBLIC_BOOKING_CURRENCY,
    pricingScope: PUBLIC_BOOKING_PRICING_SCOPE,
    mostPopular,
    /** Preferred: render booking UI from this array (admin category order). */
    categories,
    /** Flat compatibility list — same services, category order preserved. */
    services,
    /** Legacy groups shape for older clients. */
    groups,
    meta: {
      serviceCount: services.length,
      categoryCount: categories.length,
      mostPopularCount: mostPopularServices.length,
      generatedAt,
      catalogVersion,
      contractVersion: PUBLIC_BOOKING_SERVICE_CONTRACT_VERSION,
      pricingScope: PUBLIC_BOOKING_PRICING_SCOPE,
      preferredShape: 'categories',
    },
  };
}

export async function getPublicBookingServicesCatalog(
  ctx: PublicBookingBranchContext,
): Promise<PublicBookingServicesCatalogResponse> {
  const tenantId = requirePublicCatalogTenantId(ctx);
  const branchVersion = branchContextVersion(ctx);
  const map = getCacheMap();
  // Soft hit: any fresh catalog for this tenant+branch+branchVersion avoids a stamp round-trip.
  const branchPrefix = `${tenantId}::${ctx.branchCode.toUpperCase()}::${branchVersion}::`;
  for (const [k, hit] of map) {
    if (k.startsWith(branchPrefix) && hit.expiresAt > Date.now()) {
      return hit.value;
    }
  }

  const catalogVersion = await loadCatalogVersionStampCached(tenantId);
  const key = cacheKeyFor(tenantId, ctx.branchCode, branchVersion, catalogVersion);
  const hit = map.get(key);
  if (hit && hit.expiresAt > Date.now()) {
    return hit.value;
  }

  const rows = await loadRawServiceRows(tenantId);
  const value = buildPublicServicesCatalog(rows, ctx, catalogVersion);

  if (map.size >= CACHE_MAX) {
    const first = map.keys().next().value;
    if (first) map.delete(first);
  }
  map.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, key, value });
  return value;
}
/**
 * Booking Phase 2 — public services catalog loader + bounded cache.
 */
import 'server-only';
import { getPool, sql } from '@/lib/db';
import { requireMasterDataTenantId } from '@/platform/masterData/tenantScope';
import { ensureTblProImageUrlColumn, tblProImageUrlSelect } from '@/lib/migrations/ensureServiceImageUrl';
import {
  ensureTblCatSortOrderColumn,
  tblCatSortOrderSelect,
} from '@/lib/migrations/ensureCategorySortOrder';
import type { PublicBookingBranchContext } from '@/lib/booking/publicBookingBranchContext';
import {
  PUBLIC_BOOKING_CURRENCY,
  PUBLIC_BOOKING_PRICING_SCOPE,
  PUBLIC_BOOKING_SERVICE_CONTRACT_VERSION,
  UNCATEGORIZED_CATEGORY_ID,
  UNCATEGORIZED_CATEGORY_NAME_AR,
  UNCATEGORIZED_CATEGORY_NAME_EN,
  categoryKey,
  compareCategories,
  compareServices,
  evaluateServiceEligibility,
  resolveCategoryNames,
  resolvePublicServiceImageUrl,
  resolveServiceDisplayNames,
  sanitizePublicDescription,
  type PublicBookingServiceRow,
} from '@/lib/booking/publicBookingServicePolicy';

export {
  isServiceEligibleForPublicBooking,
  evaluateServiceEligibility,
  resolvePublicCatalogDurationMinutes,
  resolvePublicCatalogPrice,
} from '@/lib/booking/publicBookingServicePolicy';

const CACHE_TTL_MS = 30_000;
const CACHE_MAX = 32;
const cacheRootKey = '__pos_public_booking_services_v3';
/** Top services by historical invoice lines for the booking widget. */
export const PUBLIC_BOOKING_MOST_POPULAR_LIMIT = 8;

export type PublicBookingServiceWire = {
  serviceId: number;
  /** Legacy flat-list alias */
  id: number;
  nameAr: string;
  nameEn: string;
  /** Legacy flat-list display name (Arabic-first for booking UI) */
  name: string;
  descriptionAr: string | null;
  descriptionEn: string | null;
  price: number;
  durationMinutes: number;
  sortOrder: number;
  bookable: true;
  imageUrl: string | null;
  /** Alias of imageUrl for clients that mirror the barbers wire. */
  photoUrl: string | null;
  categoryId: string;
  /** @deprecated Prefer categoryNameAr — kept for older clients */
  categoryName: string;
  categoryNameAr: string;
  categoryNameEn: string;
  /** Present on `mostPopular.services` only (1 = most booked). */
  popularityRank?: number;
};

export type PublicBookingMostPopularWire = {
  id: 'most_popular';
  title: string;
  titleAr: string;
  titleEn: string;
  services: PublicBookingServiceWire[];
};

export type PublicBookingCategoryWire = {
  /** Stable string id (CatID as string, or `uncategorized`). */
  categoryId: string;
  /** Numeric CatID when available; null for uncategorized. */
  id: number | null;
  /** Arabic-first display name (preferred for UI). */
  name: string;
  nameAr: string;
  nameEn: string;
  /** Aliases matching the legacy `groups[]` shape. */
  categoryName: string;
  categoryNameAr: string;
  categoryNameEn: string;
  sortOrder: number;
  serviceCount: number;
  services: PublicBookingServiceWire[];
};

export type PublicBookingServicesCatalogResponse = {
  ok: true;
  branch: {
    branchCode: string;
    branchName: string;
  };
  currency: typeof PUBLIC_BOOKING_CURRENCY;
  pricingScope: typeof PUBLIC_BOOKING_PRICING_SCOPE;
  /** Top booked services for the booking UI "Most Popular" section. */
  mostPopular: PublicBookingMostPopularWire;
  categories: PublicBookingCategoryWire[];
  /** Flat compatibility list (same services, deterministic order). */
  services: PublicBookingServiceWire[];
  /** Legacy groups shape for older clients. */
  groups: Array<{
    categoryId: string;
    categoryName: string;
    categoryNameAr: string;
    categoryNameEn: string;
    sortOrder?: number;
    serviceCount?: number;
    services: PublicBookingServiceWire[];
  }>;
  meta: {
    serviceCount: number;
    categoryCount: number;
    mostPopularCount: number;
    generatedAt: string;
    catalogVersion: string;
    contractVersion: string;
    pricingScope: typeof PUBLIC_BOOKING_PRICING_SCOPE;
    /** Client should render `categories` (not the flat `services` list). */
    preferredShape: 'categories';
  };
};

type CacheEntry = {
  expiresAt: number;
  key: string;
  value: PublicBookingServicesCatalogResponse;
};

function getCacheMap(): Map<string, CacheEntry> {
  const g = globalThis as typeof globalThis & {
    [cacheRootKey]?: Map<string, CacheEntry>;
  };
  if (!g[cacheRootKey]) g[cacheRootKey] = new Map();
  return g[cacheRootKey]!;
}

const STAMP_TTL_MS = 20_000;
const stampRootKey = '__pos_public_booking_services_stamp_v1';

export function invalidatePublicBookingServicesCache(branchCode?: string): void {
  const map = getCacheMap();
  if (!branchCode) {
    map.clear();
  } else {
    const segment = `::${branchCode.toUpperCase()}::`;
    for (const k of map.keys()) {
      if (k.includes(segment)) map.delete(k);
    }
  }
  const g = globalThis as typeof globalThis & {
    [stampRootKey]?: Map<string, { expiresAt: number; value: string }>;
  };
  delete g[stampRootKey];
  void import('@/lib/booking/v2Frontend/buildPublicBootstrap').then((m) => {
    m.invalidatePublicBookingV2Bootstrap();
  });
}

async function loadCatalogVersionStamp(tenantId: string): Promise<string> {
  const db = await getPool();
  try {
    const res = await db.request().input('tenantId', sql.UniqueIdentifier, tenantId).query(`
      SELECT
        (SELECT COUNT(*) FROM dbo.TblPro WHERE TenantId = @tenantId) AS ProCount,
        (SELECT COUNT(*) FROM dbo.TblPro WHERE TenantId = @tenantId AND ISNULL(isDeleted,0)=0) AS ActiveCount,
        (SELECT ISNULL(SUM(ProID),0) FROM dbo.TblPro WHERE TenantId = @tenantId) AS ProIdSum,
        (SELECT ISNULL(SUM(CAST(ISNULL(SPrice1,0) AS BIGINT)),0) FROM dbo.TblPro WHERE TenantId = @tenantId) AS PriceSum,
        (SELECT ISNULL(SUM(CAST(ISNULL(DurationMinutes,0) AS BIGINT)),0) FROM dbo.TblPro WHERE TenantId = @tenantId) AS DurSum,
        (SELECT ISNULL(SUM(CAST(ISNULL(CatID,0) AS BIGINT)),0) FROM dbo.TblPro WHERE TenantId = @tenantId) AS CatSum,
        (SELECT ISNULL(SUM(CAST(ISNULL(SortOrder,0) AS BIGINT)),0) FROM dbo.TblCat WHERE TenantId = @tenantId) AS CatSortSum
    `);
    const r = res.recordset[0] ?? {};
    return [
      r.ProCount,
      r.ActiveCount,
      r.ProIdSum,
      r.PriceSum,
      r.DurSum,
      r.CatSum,
      r.CatSortSum,
      PUBLIC_BOOKING_SERVICE_CONTRACT_VERSION,
      PUBLIC_BOOKING_PRICING_SCOPE,
    ].join('|');
  } catch {
    return `fallback|${Date.now()}|${PUBLIC_BOOKING_SERVICE_CONTRACT_VERSION}`;
  }
}

async function loadCatalogVersionStampCached(tenantId: string): Promise<string> {
  const g = globalThis as typeof globalThis & {
    [stampRootKey]?: Map<string, { expiresAt: number; value: string }>;
  };
  if (!(g[stampRootKey] instanceof Map)) g[stampRootKey] = new Map();
  const stamps = g[stampRootKey]!;
  const hit = stamps.get(tenantId);
  if (hit && hit.expiresAt > Date.now()) return hit.value;
  const value = await loadCatalogVersionStamp(tenantId);
  stamps.set(tenantId, { expiresAt: Date.now() + STAMP_TTL_MS, value });
  return value;
}

/** The catalogue is the branch tenant's catalogue; a context without a tenant fails closed. */
function requirePublicCatalogTenantId(ctx: Pick<PublicBookingBranchContext, 'tenantId'>): string {
  return requireMasterDataTenantId(ctx.tenantId, 'public booking catalogue');
}

function branchContextVersion(ctx: PublicBookingBranchContext): string {
  return [
    ctx.branchCode,
    ctx.publicBookingEnabled ? '1' : '0',
    ctx.bookingEnabled ? '1' : '0',
    ctx.branchName,
  ].join('|');
}

function cacheKeyFor(
  tenantId: string,
  branchCode: string,
  branchVersion: string,
  catalogVersion: string,
): string {
  return [
    tenantId,
    branchCode.toUpperCase(),
    branchVersion,
    catalogVersion,
    PUBLIC_BOOKING_PRICING_SCOPE,
    PUBLIC_BOOKING_SERVICE_CONTRACT_VERSION,
  ].join('::');
}

async function loadRawServiceRows(tenantId: string): Promise<PublicBookingServiceRow[]> {
  const db = await getPool();
  const hasImageUrl = await ensureTblProImageUrlColumn(db);
  const hasSortOrder = await ensureTblCatSortOrderColumn(db);
  const imageUrlCol = tblProImageUrlSelect(hasImageUrl);
  const sortOrderCol = tblCatSortOrderSelect(hasSortOrder);

  const result = await db.request().input('tenantId', sql.UniqueIdentifier, tenantId).query(`
    SELECT
      p.ProID,
      p.ProName,
      p.ProNameAr,
      p.SPrice1,
      p.DurationMinutes,
      ISNULL(p.isDeleted, 0) AS isDeleted,
      ISNULL(p.ProType, N'') AS ProType,
      p.CatID,
      c.CatName,
      c.CatType,
      ${sortOrderCol},
      ${imageUrlCol}
    FROM dbo.TblPro p
    LEFT JOIN dbo.TblCat c ON c.CatID = p.CatID AND c.TenantId = p.TenantId
    WHERE p.TenantId = @tenantId
    ORDER BY ISNULL(SortOrder, 999999), ISNULL(c.CatName, N''), p.ProID
  `);

  // "Most popular" counts change slowly; read them on their own, tenant-bound,
  // and keep them for hours instead of counting every invoice line on each miss.
  const popularity = await loadServicePopularityCached(db, tenantId);
  return (result.recordset as Omit<PublicBookingServiceRow, 'SalesCount'>[]).map((r) => ({
    ...r,
    SalesCount: popularity.get(Number(r.ProID)) ?? 0,
  })) as PublicBookingServiceRow[];
}

const POPULARITY_TTL_MS = 6 * 60 * 60 * 1000;
const popularityCache = new Map<string, { expiresAt: number; value: Map<number, number>; pending?: Promise<Map<number, number>> }>();

/** Sales count per service for one tenant. Stale value is served while a refresh runs. */
async function loadServicePopularityCached(db: Awaited<ReturnType<typeof getPool>>, tenantId: string): Promise<Map<number, number>> {
  const hit = popularityCache.get(tenantId);
  const now = Date.now();
  if (hit && hit.expiresAt > now) return hit.value;
  if (hit?.pending) return hit.value;
  const pending = db.request().input('tenantId', sql.UniqueIdentifier, tenantId).query<{ ProID: number; SalesCount: number }>(`
      SELECT d.ProID, COUNT(*) AS SalesCount
      FROM dbo.TblinvServDetail d
      INNER JOIN dbo.TblPro p ON p.ProID = d.ProID AND p.TenantId = @tenantId
      GROUP BY d.ProID
    `).then((r: { recordset: { ProID: number; SalesCount: number }[] }) => {
      const m = new Map<number, number>();
      for (const row of r.recordset) m.set(Number(row.ProID), Number(row.SalesCount) || 0);
      popularityCache.set(tenantId, { expiresAt: Date.now() + POPULARITY_TTL_MS, value: m });
      return m;
    }).catch(() => {
      // Popularity is decoration: on failure keep the old counts (or none) and retry in 5 minutes.
      const old = popularityCache.get(tenantId)?.value ?? new Map<number, number>();
      popularityCache.set(tenantId, { expiresAt: Date.now() + 5 * 60 * 1000, value: old });
      return old;
    });
  if (hit) {
    popularityCache.set(tenantId, { ...hit, pending });
    return hit.value;
  }
  return pending;
}

function toWireService(
  row: PublicBookingServiceRow,
  price: number,
  durationMinutes: number,
  catId: string,
  categoryNameAr: string,
  categoryNameEn: string,
  sortOrder: number,
): PublicBookingServiceWire {
  const { nameAr, nameEn } = resolveServiceDisplayNames(row.ProName, row.ProNameAr);
  const imageUrl = resolvePublicServiceImageUrl({
    imageUrl: row.ImageUrl,
    proName: row.ProName,
    proNameAr: row.ProNameAr,
    nameEn,
    nameAr,
  });
  return {
    serviceId: Number(row.ProID),
    id: Number(row.ProID),
    nameAr,
    nameEn,
    name: nameAr || nameEn,
    descriptionAr: sanitizePublicDescription(row.DescriptionAr),
    descriptionEn: sanitizePublicDescription(row.DescriptionEn),
    price,
    durationMinutes,
    sortOrder,
    bookable: true,
    imageUrl,
    photoUrl: imageUrl,
    categoryId: catId,
    categoryName: categoryNameAr,
    categoryNameAr,
    categoryNameEn,
  };
}

/**
 * Pure assembly — exported for unit tests.
 */
export function buildPublicServicesCatalog(
  rows: PublicBookingServiceRow[],
  ctx: Pick<PublicBookingBranchContext, 'branchCode' | 'branchName'>,
  catalogVersion: string,
  generatedAt = new Date().toISOString(),
): PublicBookingServicesCatalogResponse {
  const seen = new Set<number>();
  const catMap = new Map<
    string,
    {
      categoryId: string;
      nameAr: string;
      nameEn: string;
      sortOrder: number;
      services: PublicBookingServiceWire[];
    }
  >();
  const popularCandidates: Array<{ wire: PublicBookingServiceWire; salesCount: number }> = [];

  for (const row of rows) {
    const evalResult = evaluateServiceEligibility(row);
    if (!evalResult.eligible || evalResult.price == null || evalResult.durationMinutes == null) {
      continue;
    }
    const serviceId = Number(row.ProID);
    if (!Number.isFinite(serviceId) || seen.has(serviceId)) continue;
    seen.add(serviceId);

    const catId = categoryKey(row.CatID);
    const isUncategorized = catId === UNCATEGORIZED_CATEGORY_ID;
    const names = isUncategorized
      ? { nameAr: UNCATEGORIZED_CATEGORY_NAME_AR, nameEn: UNCATEGORIZED_CATEGORY_NAME_EN }
      : resolveCategoryNames(row.CatName);
    const catSort = isUncategorized
      ? 999999
      : Number.isFinite(Number(row.SortOrder))
        ? Number(row.SortOrder)
        : 999;

    if (!catMap.has(catId)) {
      catMap.set(catId, {
        categoryId: catId,
        nameAr: names.nameAr,
        nameEn: names.nameEn,
        sortOrder: catSort,
        services: [],
      });
    }

    const serviceSort = 0; // no persisted service SortOrder — name then ProID
    const wire = toWireService(
      row,
      evalResult.price,
      evalResult.durationMinutes,
      catId,
      names.nameAr,
      names.nameEn,
      serviceSort,
    );
    catMap.get(catId)!.services.push(wire);

    const salesCount = Math.max(0, Number(row.SalesCount) || 0);
    popularCandidates.push({ wire, salesCount });
  }

  const categories = Array.from(catMap.values())
    .map((cat) => {
      const services = [...cat.services].sort((a, b) =>
        compareServices(
          { sortOrder: a.sortOrder, nameAr: a.nameAr, serviceId: a.serviceId },
          { sortOrder: b.sortOrder, nameAr: b.nameAr, serviceId: b.serviceId },
        ),
      );
      const ranked = services.map((s, idx) => ({ ...s, sortOrder: idx + 1 }));
      const numericId =
        cat.categoryId === UNCATEGORIZED_CATEGORY_ID
          ? null
          : Number.isFinite(Number(cat.categoryId))
            ? Number(cat.categoryId)
            : null;
      return {
        categoryId: cat.categoryId,
        id: numericId,
        name: cat.nameAr,
        nameAr: cat.nameAr,
        nameEn: cat.nameEn,
        categoryName: cat.nameAr,
        categoryNameAr: cat.nameAr,
        categoryNameEn: cat.nameEn,
        sortOrder: cat.sortOrder,
        serviceCount: ranked.length,
        services: ranked,
      } satisfies PublicBookingCategoryWire;
    })
    .filter((c) => c.services.length > 0)
    .sort((a, b) =>
      compareCategories(
        { sortOrder: a.sortOrder, nameAr: a.nameAr, categoryId: a.categoryId },
        { sortOrder: b.sortOrder, nameAr: b.nameAr, categoryId: b.categoryId },
      ),
    );

  const services = categories.flatMap((c) => c.services);
  const groups = categories.map((c) => ({
    categoryId: c.categoryId,
    categoryName: c.categoryName,
    categoryNameAr: c.categoryNameAr,
    categoryNameEn: c.categoryNameEn,
    sortOrder: c.sortOrder,
    serviceCount: c.serviceCount,
    services: c.services,
  }));

  const mostPopularServices = [...popularCandidates]
    .filter((c) => c.salesCount > 0)
    .sort((a, b) => {
      if (b.salesCount !== a.salesCount) return b.salesCount - a.salesCount;
      return a.wire.serviceId - b.wire.serviceId;
    })
    .slice(0, PUBLIC_BOOKING_MOST_POPULAR_LIMIT)
    .map((c, idx) => ({
      ...c.wire,
      sortOrder: idx + 1,
      popularityRank: idx + 1,
    }));

  const mostPopular: PublicBookingMostPopularWire = {
    id: 'most_popular',
    title: 'الأكثر طلباً',
    titleAr: 'الأكثر طلباً',
    titleEn: 'Most Popular',
    services: mostPopularServices,
  };

  return {
    ok: true,
    branch: {
      branchCode: ctx.branchCode,
      branchName: ctx.branchName,
    },
    currency: PUBLIC_BOOKING_CURRENCY,
    pricingScope: PUBLIC_BOOKING_PRICING_SCOPE,
    mostPopular,
    /** Preferred: render booking UI from this array (admin category order). */
    categories,
    /** Flat compatibility list — same services, category order preserved. */
    services,
    /** Legacy groups shape for older clients. */
    groups,
    meta: {
      serviceCount: services.length,
      categoryCount: categories.length,
      mostPopularCount: mostPopularServices.length,
      generatedAt,
      catalogVersion,
      contractVersion: PUBLIC_BOOKING_SERVICE_CONTRACT_VERSION,
      pricingScope: PUBLIC_BOOKING_PRICING_SCOPE,
      preferredShape: 'categories',
    },
  };
}

export async function getPublicBookingServicesCatalog(
  ctx: PublicBookingBranchContext,
): Promise<PublicBookingServicesCatalogResponse> {
  const tenantId = requirePublicCatalogTenantId(ctx);
  const branchVersion = branchContextVersion(ctx);
  const map = getCacheMap();
  // Soft hit: any fresh catalog for this tenant+branch+branchVersion avoids a stamp round-trip.
  const branchPrefix = `${tenantId}::${ctx.branchCode.toUpperCase()}::${branchVersion}::`;
  for (const [k, hit] of map) {
    if (k.startsWith(branchPrefix) && hit.expiresAt > Date.now()) {
      return hit.value;
    }
  }

  const catalogVersion = await loadCatalogVersionStampCached(tenantId);
  const key = cacheKeyFor(tenantId, ctx.branchCode, branchVersion, catalogVersion);
  const hit = map.get(key);
  if (hit && hit.expiresAt > Date.now()) {
    return hit.value;
  }

  const rows = await loadRawServiceRows(tenantId);
  const value = buildPublicServicesCatalog(rows, ctx, catalogVersion);

  if (map.size >= CACHE_MAX) {
    const first = map.keys().next().value;
    if (first) map.delete(first);
  }
  map.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, key, value });
  return value;
}
