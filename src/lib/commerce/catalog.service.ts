import 'server-only';
import { getPool, sql } from '@/lib/db';
import { availableQty, round2 } from './model';

export type StoreVariant = {
  variantId: number; proId: number; sizeLabelAr: string | null; sizeLabelEn: string | null; sizeMl: number | null;
  price: number; compareAtPrice: number | null; pricePer100Ml: number | null; isDefault: boolean; maxPerOrder: number;
  availableByBranch: Record<string, number>; availableTotal: number;
};
export type StoreProduct = {
  productId: number; slug: string; titleAr: string; titleEn: string | null; subtitleAr: string | null; subtitleEn: string | null;
  brand: string | null; categoryKey: string; holdLevel: number | null; shineLevel: number | null; washEase: number | null;
  finishKey: string | null; hairTypes: string[]; imageUrl: string | null; variants: StoreVariant[]; inStock: boolean; fromPrice: number | null;
};
export type StoreProductDetail = StoreProduct & {
  descriptionAr: string | null; descriptionEn: string | null; howToUseAr: string | null; howToUseEn: string | null;
  suitsAr: string | null; notForAr: string | null; media: Array<{ kind: string; url: string; altAr: string | null; altEn: string | null }>;
};

type Row = Record<string, unknown>;
const num = (v: unknown) => (v == null ? null : Number(v));
const str = (v: unknown) => (v == null || v === '' ? null : String(v));

/** Sellable units per branch and SKU: on hand minus holds minus live reservations. */
export async function readAvailability(proIds: number[], branchIds: number[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!proIds.length || !branchIds.length) return out;
  const db = await getPool();
  const r = await db.request()
    .input('pros', sql.NVarChar(sql.MAX), proIds.join(','))
    .input('branches', sql.NVarChar(400), branchIds.join(','))
    .query(`
      SELECT b.value AS BranchID, p.value AS ProID,
        ISNULL(bi.QtyOnHand,0) AS OnHand,
        ISNULL((SELECT SUM(h.Qty) FROM dbo.TblCommerceStockHold h WHERE h.BranchID=CAST(b.value AS int) AND h.ProID=CAST(p.value AS int)),0) AS Held,
        ISNULL((SELECT SUM(r.Qty) FROM dbo.TblCommerceReservation r WHERE r.BranchID=CAST(b.value AS int) AND r.ProID=CAST(p.value AS int)
          AND r.Status=N'ACTIVE' AND (r.ExpiresAt IS NULL OR r.ExpiresAt>SYSUTCDATETIME())),0) AS Reserved
      FROM STRING_SPLIT(@branches, ',') b CROSS JOIN STRING_SPLIT(@pros, ',') p
      LEFT JOIN dbo.TblBranchInventory bi ON bi.BranchID=CAST(b.value AS int) AND bi.ProID=CAST(p.value AS int)`);
  for (const row of r.recordset as Row[]) {
    out.set(`${Number(row.BranchID)}:${Number(row.ProID)}`,
      availableQty({ onHand: Number(row.OnHand), held: Number(row.Held), reserved: Number(row.Reserved) }));
  }
  return out;
}

const LIST_SQL = `
  SELECT cp.CommerceProductID, cp.Slug, cp.TitleAr, cp.TitleEn, cp.SubtitleAr, cp.SubtitleEn, cp.Brand, cp.CategoryKey,
    cp.HoldLevel, cp.ShineLevel, cp.WashEase, cp.FinishKey, cp.HairTypes, cp.SortOrder,
    cp.DescriptionAr, cp.DescriptionEn, cp.HowToUseAr, cp.HowToUseEn, cp.SuitsAr, cp.NotForAr,
    (SELECT TOP 1 m.Url FROM dbo.TblCommerceProductMedia m WHERE m.CommerceProductID=cp.CommerceProductID AND m.Kind=N'IMAGE' ORDER BY m.SortOrder, m.MediaID) AS HeroUrl,
    v.CommerceVariantID, v.ProID, v.SizeLabelAr, v.SizeLabelEn, v.SizeMl, v.CompareAtPrice, v.IsDefault, v.MaxPerOrder, v.SortOrder AS VariantSort,
    p.SPrice1 AS Price, p.ImageUrl AS ProImage
  FROM dbo.TblCommerceProduct cp
  JOIN dbo.TblCommerceVariant v ON v.CommerceProductID=cp.CommerceProductID AND v.IsSellableOnline=1
  JOIN dbo.TblPro p ON p.ProID=v.ProID AND p.TenantId=cp.TenantId AND ISNULL(p.isDeleted,0)=0 AND ISNULL(p.SPrice1,0)>0
  WHERE cp.TenantId=@tenantId AND cp.Status=N'PUBLISHED'`;

function assemble(rows: Row[], avail: Map<string, number>, branchIds: number[]): StoreProductDetail[] {
  const byId = new Map<number, StoreProductDetail>();
  for (const r of rows) {
    const id = Number(r.CommerceProductID);
    let p = byId.get(id);
    if (!p) {
      p = {
        productId: id, slug: String(r.Slug), titleAr: String(r.TitleAr), titleEn: str(r.TitleEn),
        subtitleAr: str(r.SubtitleAr), subtitleEn: str(r.SubtitleEn), brand: str(r.Brand), categoryKey: String(r.CategoryKey),
        holdLevel: num(r.HoldLevel), shineLevel: num(r.ShineLevel), washEase: num(r.WashEase), finishKey: str(r.FinishKey),
        hairTypes: str(r.HairTypes)?.split(',').map((s) => s.trim()).filter(Boolean) ?? [],
        imageUrl: str(r.HeroUrl) ?? str(r.ProImage), variants: [], inStock: false, fromPrice: null,
        descriptionAr: str(r.DescriptionAr), descriptionEn: str(r.DescriptionEn), howToUseAr: str(r.HowToUseAr),
        howToUseEn: str(r.HowToUseEn), suitsAr: str(r.SuitsAr), notForAr: str(r.NotForAr), media: [],
      };
      byId.set(id, p);
    }
    const proId = Number(r.ProID);
    const price = round2(Number(r.Price));
    const sizeMl = num(r.SizeMl);
    const availableByBranch: Record<string, number> = {};
    let total = 0;
    for (const b of branchIds) { const q = avail.get(`${b}:${proId}`) ?? 0; availableByBranch[String(b)] = q; total += q; }
    const compare = num(r.CompareAtPrice);
    p.variants.push({
      variantId: Number(r.CommerceVariantID), proId, sizeLabelAr: str(r.SizeLabelAr), sizeLabelEn: str(r.SizeLabelEn), sizeMl,
      price, compareAtPrice: compare != null && compare > price ? compare : null,
      pricePer100Ml: sizeMl && sizeMl > 0 ? round2((price / sizeMl) * 100) : null,
      isDefault: Boolean(r.IsDefault), maxPerOrder: Number(r.MaxPerOrder), availableByBranch, availableTotal: total,
    });
  }
  const list = [...byId.values()];
  for (const p of list) {
    p.variants.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.price - b.price);
    p.inStock = p.variants.some((v) => v.availableTotal > 0);
    p.fromPrice = p.variants.length ? Math.min(...p.variants.map((v) => v.price)) : null;
  }
  return list;
}

export async function listStoreProducts(tenantId: string, branchIds: number[]): Promise<StoreProduct[]> {
  const db = await getPool();
  const r = await db.request().input('tenantId', sql.UniqueIdentifier, tenantId)
    .query(`${LIST_SQL} ORDER BY cp.SortOrder, cp.CommerceProductID, v.SortOrder, v.CommerceVariantID`);
  const rows = r.recordset as Row[];
  const avail = await readAvailability([...new Set(rows.map((x) => Number(x.ProID)))], branchIds);
  return assemble(rows, avail, branchIds).map(({ descriptionAr, descriptionEn, howToUseAr, howToUseEn, suitsAr, notForAr, media, ...rest }) => {
    void descriptionAr; void descriptionEn; void howToUseAr; void howToUseEn; void suitsAr; void notForAr; void media;
    return rest;
  });
}

export async function getStoreProduct(tenantId: string, slug: string, branchIds: number[]): Promise<StoreProductDetail | null> {
  const db = await getPool();
  const r = await db.request().input('tenantId', sql.UniqueIdentifier, tenantId).input('slug', sql.NVarChar(120), slug)
    .query(`${LIST_SQL} AND cp.Slug=@slug ORDER BY v.SortOrder, v.CommerceVariantID`);
  const rows = r.recordset as Row[];
  if (!rows.length) return null;
  const avail = await readAvailability([...new Set(rows.map((x) => Number(x.ProID)))], branchIds);
  const [p] = assemble(rows, avail, branchIds);
  const m = await db.request().input('id', sql.Int, p.productId).query(
    `SELECT Kind, Url, AltAr, AltEn FROM dbo.TblCommerceProductMedia WHERE CommerceProductID=@id ORDER BY SortOrder, MediaID`);
  p.media = (m.recordset as Row[]).map((x) => ({ kind: String(x.Kind), url: String(x.Url), altAr: str(x.AltAr), altEn: str(x.AltEn) }));
  return p;
}
