import 'server-only';
import { getPool, sql } from '@/lib/db';
import { isStockTrackedProduct } from '@/lib/inventory/productTracking';
import { readAvailability } from './catalog.service';
import { CATEGORY_KEYS, CommerceRuleError, isValidSlug, ORDER_STATUSES, STOCK_HOLD_BUCKETS, type StockHoldBucket } from './model';

type Row = Record<string, unknown>;
const t = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const level = (v: unknown) => {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 5) throw new CommerceRuleError('LEVEL_INVALID', 'الدرجة من 0 لـ 5');
  return n;
};

export type ListingInput = {
  slug: string; titleAr: string; titleEn: string | null; subtitleAr: string | null; subtitleEn: string | null;
  descriptionAr: string | null; descriptionEn: string | null; howToUseAr: string | null; howToUseEn: string | null;
  brand: string | null; categoryKey: string; holdLevel: number | null; shineLevel: number | null; washEase: number | null;
  finishKey: string | null; hairTypes: string | null; suitsAr: string | null; notForAr: string | null; sortOrder: number;
  status: 'DRAFT' | 'PUBLISHED' | 'HIDDEN' | 'ARCHIVED';
  variants: Array<{ proId: number; sizeLabelAr: string | null; sizeLabelEn: string | null; sizeMl: number | null;
    compareAtPrice: number | null; isDefault: boolean; isSellableOnline: boolean; maxPerOrder: number; sortOrder: number }>;
  media: Array<{ kind: 'IMAGE' | 'VIDEO'; url: string; altAr: string | null; altEn: string | null }>;
};

export function parseListingInput(body: unknown): ListingInput {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const slug = String(b.slug ?? '').trim().toLowerCase();
  if (!isValidSlug(slug)) throw new CommerceRuleError('SLUG_INVALID', 'الرابط حروف إنجليزي صغيرة وأرقام وشرطة بس');
  const titleAr = t(b.titleAr, 200);
  if (!titleAr) throw new CommerceRuleError('TITLE_REQUIRED', 'اسم المنتج بالعربي مطلوب');
  const categoryKey = String(b.categoryKey ?? 'styling');
  if (!(CATEGORY_KEYS as readonly string[]).includes(categoryKey)) throw new CommerceRuleError('CATEGORY_INVALID', 'القسم مش معروف');
  const status = String(b.status ?? 'DRAFT') as ListingInput['status'];
  if (!['DRAFT', 'PUBLISHED', 'HIDDEN', 'ARCHIVED'].includes(status)) throw new CommerceRuleError('STATUS_INVALID', 'الحالة مش معروفة');
  const variants = (Array.isArray(b.variants) ? b.variants : []).map((x, i) => {
    const v = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    const proId = Number(v.proId);
    if (!Number.isInteger(proId) || proId <= 0) throw new CommerceRuleError('VARIANT_INVALID', 'اختار منتج الكاشير لكل حجم');
    const sizeMl = v.sizeMl == null || v.sizeMl === '' ? null : Number(v.sizeMl);
    const compare = v.compareAtPrice == null || v.compareAtPrice === '' ? null : Number(v.compareAtPrice);
    const max = v.maxPerOrder == null ? 5 : Number(v.maxPerOrder);
    if (sizeMl != null && !(sizeMl > 0)) throw new CommerceRuleError('SIZE_INVALID', 'الحجم لازم يكون أكبر من صفر');
    if (compare != null && !(compare > 0)) throw new CommerceRuleError('COMPARE_INVALID', 'السعر قبل الخصم لازم يكون أكبر من صفر');
    if (!Number.isInteger(max) || max < 1 || max > 50) throw new CommerceRuleError('MAX_INVALID', 'أقصى كمية من 1 لـ 50');
    return { proId, sizeLabelAr: t(v.sizeLabelAr, 60), sizeLabelEn: t(v.sizeLabelEn, 60), sizeMl, compareAtPrice: compare,
      isDefault: Boolean(v.isDefault), isSellableOnline: v.isSellableOnline !== false, maxPerOrder: max, sortOrder: Number(v.sortOrder ?? i) || i };
  });
  if (!variants.length) throw new CommerceRuleError('VARIANT_REQUIRED', 'ضيف حجم واحد على الأقل');
  if (new Set(variants.map((v) => v.proId)).size !== variants.length) throw new CommerceRuleError('VARIANT_DUPLICATE', 'نفس منتج الكاشير متكرر');
  if (variants.filter((v) => v.isDefault).length > 1) throw new CommerceRuleError('DEFAULT_DUPLICATE', 'حجم افتراضي واحد بس');
  const media = (Array.isArray(b.media) ? b.media : []).slice(0, 12).map((x) => {
    const m = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    const url = t(m.url, 1000);
    if (!url || !/^https:\/\//.test(url)) throw new CommerceRuleError('MEDIA_INVALID', 'رابط الصورة لازم يبدأ بـ https');
    const kind = m.kind === 'VIDEO' ? 'VIDEO' as const : 'IMAGE' as const;
    return { kind, url, altAr: t(m.altAr, 200), altEn: t(m.altEn, 200) };
  });
  return {
    slug, titleAr, titleEn: t(b.titleEn, 200), subtitleAr: t(b.subtitleAr, 300), subtitleEn: t(b.subtitleEn, 300),
    descriptionAr: t(b.descriptionAr, 8000), descriptionEn: t(b.descriptionEn, 8000), howToUseAr: t(b.howToUseAr, 4000),
    howToUseEn: t(b.howToUseEn, 4000), brand: t(b.brand, 100), categoryKey, holdLevel: level(b.holdLevel),
    shineLevel: level(b.shineLevel), washEase: level(b.washEase), finishKey: t(b.finishKey, 30), hairTypes: t(b.hairTypes, 200),
    suitsAr: t(b.suitsAr, 400), notForAr: t(b.notForAr, 400), sortOrder: Number(b.sortOrder ?? 0) || 0, status, variants, media,
  };
}

/** Saves a store listing and its sizes and media in one transaction. id null = new. */
export async function saveListing(tenantId: string, userId: number | null, id: number | null, input: ListingInput): Promise<number> {
  const db = await getPool();
  const tx = new sql.Transaction(db);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const pros = await new sql.Request(tx).input('t', sql.UniqueIdentifier, tenantId)
      .input('ids', sql.NVarChar(400), input.variants.map((v) => v.proId).join(',')).query(`
      SELECT p.ProID, p.ProType, c.CatType, ISNULL(p.isDeleted,0) AS Deleted, p.SPrice1,
        (SELECT TOP 1 v.CommerceProductID FROM dbo.TblCommerceVariant v WHERE v.ProID=p.ProID) AS ListedIn
      FROM dbo.TblPro p LEFT JOIN dbo.TblCat c ON c.CatID=p.CatID
      WHERE p.TenantId=@t AND p.ProID IN (SELECT CAST(value AS int) FROM STRING_SPLIT(@ids, ','))`);
    const byPro = new Map((pros.recordset as Row[]).map((r) => [Number(r.ProID), r]));
    for (const v of input.variants) {
      const r = byPro.get(v.proId);
      if (!r || !isStockTrackedProduct({ proId: v.proId, proType: r.ProType as string | null, catType: r.CatType as string | null }))
        throw new CommerceRuleError('NOT_RETAIL_PRODUCT', `المنتج رقم ${v.proId} مش منتج بيع في الكاشير`);
      if (r.ListedIn != null && Number(r.ListedIn) !== id) throw new CommerceRuleError('ALREADY_LISTED', `المنتج رقم ${v.proId} معروض في صفحة تانية`, 409);
      if (input.status === 'PUBLISHED' && (Number(r.Deleted) === 1 || !(Number(r.SPrice1) > 0)))
        throw new CommerceRuleError('NOT_SELLABLE', `المنتج رقم ${v.proId} موقوف أو مالوش سعر في الكاشير`, 409);
    }
    const req = new sql.Request(tx).input('t', sql.UniqueIdentifier, tenantId).input('id', sql.Int, id).input('u', sql.Int, userId)
      .input('slug', sql.NVarChar(120), input.slug).input('titleAr', sql.NVarChar(200), input.titleAr).input('titleEn', sql.NVarChar(200), input.titleEn)
      .input('subAr', sql.NVarChar(300), input.subtitleAr).input('subEn', sql.NVarChar(300), input.subtitleEn)
      .input('descAr', sql.NVarChar(sql.MAX), input.descriptionAr).input('descEn', sql.NVarChar(sql.MAX), input.descriptionEn)
      .input('useAr', sql.NVarChar(sql.MAX), input.howToUseAr).input('useEn', sql.NVarChar(sql.MAX), input.howToUseEn)
      .input('brand', sql.NVarChar(100), input.brand).input('cat', sql.NVarChar(40), input.categoryKey)
      .input('hold', sql.TinyInt, input.holdLevel).input('shine', sql.TinyInt, input.shineLevel).input('wash', sql.TinyInt, input.washEase)
      .input('finish', sql.NVarChar(30), input.finishKey).input('hair', sql.NVarChar(200), input.hairTypes)
      .input('suits', sql.NVarChar(400), input.suitsAr).input('notFor', sql.NVarChar(400), input.notForAr)
      .input('status', sql.NVarChar(20), input.status).input('sort', sql.Int, input.sortOrder);
    let productId = id;
    if (productId == null) {
      const r = await req.query(`INSERT INTO dbo.TblCommerceProduct(TenantId,Slug,TitleAr,TitleEn,SubtitleAr,SubtitleEn,DescriptionAr,DescriptionEn,
        HowToUseAr,HowToUseEn,Brand,CategoryKey,HoldLevel,ShineLevel,WashEase,FinishKey,HairTypes,SuitsAr,NotForAr,Status,SortOrder,CreatedBy)
        OUTPUT INSERTED.CommerceProductID
        VALUES(@t,@slug,@titleAr,@titleEn,@subAr,@subEn,@descAr,@descEn,@useAr,@useEn,@brand,@cat,@hold,@shine,@wash,@finish,@hair,@suits,@notFor,@status,@sort,@u)`);
      productId = Number(r.recordset[0].CommerceProductID);
    } else {
      const r = await req.query(`UPDATE dbo.TblCommerceProduct SET Slug=@slug,TitleAr=@titleAr,TitleEn=@titleEn,SubtitleAr=@subAr,SubtitleEn=@subEn,
        DescriptionAr=@descAr,DescriptionEn=@descEn,HowToUseAr=@useAr,HowToUseEn=@useEn,Brand=@brand,CategoryKey=@cat,HoldLevel=@hold,
        ShineLevel=@shine,WashEase=@wash,FinishKey=@finish,HairTypes=@hair,SuitsAr=@suits,NotForAr=@notFor,Status=@status,SortOrder=@sort,
        UpdatedAt=SYSUTCDATETIME() WHERE CommerceProductID=@id AND TenantId=@t; SELECT @@ROWCOUNT AS N;`);
      if (Number(r.recordset[0]?.N) !== 1) throw new CommerceRuleError('LISTING_NOT_FOUND', 'الصفحة مش موجودة', 404);
    }
    // Sizes: keep rows that orders point at; a size removed from the form stops selling online instead.
    const existing = await new sql.Request(tx).input('id', sql.Int, productId)
      .query(`SELECT CommerceVariantID, ProID FROM dbo.TblCommerceVariant WHERE CommerceProductID=@id`);
    const keep = new Set(input.variants.map((v) => v.proId));
    for (const r of existing.recordset as Row[]) if (!keep.has(Number(r.ProID))) {
      await new sql.Request(tx).input('v', sql.Int, Number(r.CommerceVariantID))
        .query(`UPDATE dbo.TblCommerceVariant SET IsSellableOnline=0, IsDefault=0, UpdatedAt=SYSUTCDATETIME() WHERE CommerceVariantID=@v`);
    }
    for (const v of input.variants) {
      await new sql.Request(tx).input('id', sql.Int, productId).input('p', sql.Int, v.proId)
        .input('la', sql.NVarChar(60), v.sizeLabelAr).input('le', sql.NVarChar(60), v.sizeLabelEn).input('ml', sql.Decimal(10, 2), v.sizeMl)
        .input('cmp', sql.Decimal(10, 2), v.compareAtPrice).input('def', sql.Bit, v.isDefault).input('on', sql.Bit, v.isSellableOnline)
        .input('max', sql.Int, v.maxPerOrder).input('sort', sql.Int, v.sortOrder).query(`
        MERGE dbo.TblCommerceVariant WITH (HOLDLOCK) AS t USING (SELECT @p AS ProID) s ON t.ProID=s.ProID
        WHEN MATCHED AND t.CommerceProductID=@id THEN UPDATE SET SizeLabelAr=@la,SizeLabelEn=@le,SizeMl=@ml,CompareAtPrice=@cmp,
          IsDefault=@def,IsSellableOnline=@on,MaxPerOrder=@max,SortOrder=@sort,UpdatedAt=SYSUTCDATETIME()
        WHEN NOT MATCHED THEN INSERT(CommerceProductID,ProID,SizeLabelAr,SizeLabelEn,SizeMl,CompareAtPrice,IsDefault,IsSellableOnline,MaxPerOrder,SortOrder)
          VALUES(@id,@p,@la,@le,@ml,@cmp,@def,@on,@max,@sort);`);
    }
    await new sql.Request(tx).input('id', sql.Int, productId).query(`DELETE FROM dbo.TblCommerceProductMedia WHERE CommerceProductID=@id`);
    for (const [i, m] of input.media.entries()) {
      await new sql.Request(tx).input('id', sql.Int, productId).input('k', sql.NVarChar(20), m.kind).input('url', sql.NVarChar(1000), m.url)
        .input('aa', sql.NVarChar(200), m.altAr).input('ae', sql.NVarChar(200), m.altEn).input('s', sql.Int, i)
        .query(`INSERT INTO dbo.TblCommerceProductMedia(CommerceProductID,Kind,Url,AltAr,AltEn,SortOrder) VALUES(@id,@k,@url,@aa,@ae,@s)`);
    }
    await tx.commit();
    return productId;
  } catch (e) {
    await tx.rollback().catch(() => undefined);
    const n = (e as { number?: number })?.number;
    if (n === 2627 || n === 2601) throw new CommerceRuleError('SLUG_TAKEN', 'الرابط ده مستخدم لمنتج تاني', 409);
    throw e;
  }
}

/** Setup view: every retail product in the cashier, whether it is listed, and its stock per branch. */
export async function readCommerceAdmin(tenantId: string, branchIds: number[]) {
  const db = await getPool();
  const [listings, pros, holds] = await Promise.all([
    db.request().input('t', sql.UniqueIdentifier, tenantId).query(`
      SELECT cp.CommerceProductID, cp.Slug, cp.TitleAr, cp.TitleEn, cp.Brand, cp.CategoryKey, cp.Status, cp.SortOrder, cp.UpdatedAt,
        (SELECT COUNT(*) FROM dbo.TblCommerceVariant v WHERE v.CommerceProductID=cp.CommerceProductID AND v.IsSellableOnline=1) AS Sizes,
        (SELECT COUNT(*) FROM dbo.TblCommerceProductMedia m WHERE m.CommerceProductID=cp.CommerceProductID) AS MediaCount
      FROM dbo.TblCommerceProduct cp WHERE cp.TenantId=@t ORDER BY cp.SortOrder, cp.CommerceProductID`),
    db.request().input('t', sql.UniqueIdentifier, tenantId).query(`
      SELECT p.ProID, ISNULL(NULLIF(LTRIM(RTRIM(p.ProNameAr)),N''),p.ProName) AS Name, p.Brand, p.ImageUrl, p.SPrice1 AS Price,
        p.PPrice AS Cost, ISNULL(p.isDeleted,0) AS Deleted, c.CatName,
        v.CommerceProductID AS ListedIn, v.CommerceVariantID, v.IsSellableOnline
      FROM dbo.TblPro p LEFT JOIN dbo.TblCat c ON c.CatID=p.CatID
      LEFT JOIN dbo.TblCommerceVariant v ON v.ProID=p.ProID
      WHERE p.TenantId=@t AND (LOWER(ISNULL(c.CatType,N''))=N'pro' OR LOWER(ISNULL(p.ProType,N'')) IN (N'pro',N'product'))
      ORDER BY Deleted, Name`),
    db.request().query(`SELECT BranchID, ProID, Bucket, Qty FROM dbo.TblCommerceStockHold WHERE Qty>0`),
  ]);
  const proRows = pros.recordset as Row[];
  const avail = await readAvailability(proRows.map((r) => Number(r.ProID)), branchIds);
  const onHand = await db.request().input('ids', sql.NVarChar(400), branchIds.join(','))
    .query(`SELECT BranchID, ProID, QtyOnHand FROM dbo.TblBranchInventory WHERE BranchID IN (SELECT CAST(value AS int) FROM STRING_SPLIT(@ids, ','))`);
  const shelf = new Map((onHand.recordset as Row[]).map((r) => [`${r.BranchID}:${r.ProID}`, Number(r.QtyOnHand)]));
  const held = new Map<string, Record<string, number>>();
  for (const h of holds.recordset as Row[]) {
    const k = `${h.BranchID}:${h.ProID}`;
    held.set(k, { ...(held.get(k) ?? {}), [String(h.Bucket)]: Number(h.Qty) });
  }
  return {
    branchIds,
    listings: (listings.recordset as Row[]).map((r) => ({
      id: Number(r.CommerceProductID), slug: String(r.Slug), titleAr: String(r.TitleAr), titleEn: r.TitleEn ?? null, brand: r.Brand ?? null,
      categoryKey: String(r.CategoryKey), status: String(r.Status), sortOrder: Number(r.SortOrder), sizes: Number(r.Sizes), media: Number(r.MediaCount),
    })),
    retailProducts: proRows.map((r) => {
      const proId = Number(r.ProID);
      return {
        proId, name: String(r.Name), brand: r.Brand ?? null, imageUrl: r.ImageUrl ?? null, catName: r.CatName ?? null,
        price: Number(r.Price ?? 0), cost: Number(r.Cost ?? 0), active: Number(r.Deleted) === 0,
        listedIn: r.ListedIn == null ? null : Number(r.ListedIn), sellableOnline: r.IsSellableOnline == null ? null : Boolean(r.IsSellableOnline),
        branches: branchIds.map((b) => ({
          branchId: b, onHand: shelf.get(`${b}:${proId}`) ?? 0, holds: held.get(`${b}:${proId}`) ?? {}, available: avail.get(`${b}:${proId}`) ?? 0,
        })),
      };
    }),
  };
}

export async function readListing(tenantId: string, id: number) {
  const db = await getPool();
  const p = await db.request().input('t', sql.UniqueIdentifier, tenantId).input('id', sql.Int, id)
    .query(`SELECT * FROM dbo.TblCommerceProduct WHERE CommerceProductID=@id AND TenantId=@t`);
  if (!p.recordset[0]) return null;
  const [v, m] = await Promise.all([
    db.request().input('id', sql.Int, id).query(`SELECT * FROM dbo.TblCommerceVariant WHERE CommerceProductID=@id ORDER BY SortOrder, CommerceVariantID`),
    db.request().input('id', sql.Int, id).query(`SELECT Kind, Url, AltAr, AltEn FROM dbo.TblCommerceProductMedia WHERE CommerceProductID=@id ORDER BY SortOrder, MediaID`),
  ]);
  return { listing: p.recordset[0], variants: v.recordset, media: m.recordset };
}

/** Sets how many units of a product at a branch sit in one non-sellable bucket (absolute count). */
export async function setStockHold(args: { tenantId: string; branchId: number; proId: number; bucket: StockHoldBucket; qty: number; userId: number | null; allowedBranchIds: number[] }) {
  if (!args.allowedBranchIds.includes(args.branchId)) throw new CommerceRuleError('BRANCH_INVALID', 'الفرع ده مش في المتجر');
  if (!(STOCK_HOLD_BUCKETS as readonly string[]).includes(args.bucket)) throw new CommerceRuleError('BUCKET_INVALID', 'نوع الحجز مش معروف');
  if (!Number.isInteger(args.qty) || args.qty < 0 || args.qty > 10000) throw new CommerceRuleError('QTY_INVALID', 'الكمية رقم صحيح من 0');
  const db = await getPool();
  const own = await db.request().input('t', sql.UniqueIdentifier, args.tenantId).input('p', sql.Int, args.proId)
    .query(`SELECT 1 AS Ok FROM dbo.TblPro WHERE ProID=@p AND TenantId=@t`);
  if (!own.recordset[0]) throw new CommerceRuleError('PRODUCT_NOT_FOUND', 'المنتج مش موجود', 404);
  await db.request().input('b', sql.Int, args.branchId).input('p', sql.Int, args.proId).input('k', sql.NVarChar(20), args.bucket)
    .input('q', sql.Decimal(10, 2), args.qty).input('u', sql.Int, args.userId).query(`
    MERGE dbo.TblCommerceStockHold WITH (HOLDLOCK) AS t
    USING (SELECT @b AS BranchID, @p AS ProID, @k AS Bucket) s ON t.BranchID=s.BranchID AND t.ProID=s.ProID AND t.Bucket=s.Bucket
    WHEN MATCHED THEN UPDATE SET Qty=@q, UpdatedBy=@u, UpdatedAt=SYSUTCDATETIME()
    WHEN NOT MATCHED THEN INSERT(BranchID,ProID,Bucket,Qty,UpdatedBy) VALUES(@b,@p,@k,@q,@u);`);
}

export async function listOrders(tenantId: string, status: string | null, limit = 100) {
  if (status && !(ORDER_STATUSES as readonly string[]).includes(status)) throw new CommerceRuleError('STATUS_INVALID', 'حالة مش معروفة');
  const r = await (await getPool()).request().input('t', sql.UniqueIdentifier, tenantId).input('s', sql.NVarChar(30), status)
    .input('n', sql.Int, Math.min(Math.max(limit, 1), 500)).query(`
    SELECT TOP (@n) o.CommerceOrderID, o.OrderNumber, o.Status, o.CustomerName, o.CustomerPhone, o.FulfillmentType, o.FulfillmentBranchID,
      o.BookingID, o.PaymentMethod, o.PaymentStatus, o.GrandTotal, o.ReservedUntil, o.CreatedAt,
      (SELECT SUM(l.Qty) FROM dbo.TblCommerceOrderLine l WHERE l.CommerceOrderID=o.CommerceOrderID) AS Units
    FROM dbo.TblCommerceOrder o WHERE o.TenantId=@t AND (@s IS NULL OR o.Status=@s) ORDER BY o.CreatedAt DESC`);
  return r.recordset as Row[];
}

/** Branch names for the store's branches, tenant-scoped through Location. */
export async function readStoreBranches(tenantId: string, branchIds: number[]) {
  if (!branchIds.length) return [];
  const r = await (await getPool()).request().input('t', sql.UniqueIdentifier, tenantId).input('ids', sql.NVarChar(400), branchIds.join(','))
    .query(`SELECT b.BranchID, b.BranchName FROM dbo.TblBranch b
      JOIN dbo.Location l ON l.LegacyBranchId=b.BranchID AND l.TenantId=@t
      WHERE b.BranchID IN (SELECT CAST(value AS int) FROM STRING_SPLIT(@ids, ','))`);
  const names = new Map((r.recordset as Row[]).map((x) => [Number(x.BranchID), String(x.BranchName)]));
  return branchIds.filter((id) => names.has(id)).map((id) => ({ id, name: names.get(id) as string }));
}

/** One order for staff: lines, history and where its stock stands. */
export async function readOrderDetail(tenantId: string, id: number) {
  const db = await getPool();
  const o = await db.request().input('t', sql.UniqueIdentifier, tenantId).input('id', sql.Int, id).query(`
    SELECT o.CommerceOrderID, o.OrderNumber, o.Status, o.CustomerName, o.CustomerPhone, o.FulfillmentType, o.FulfillmentBranchID,
      o.BookingID, bk.BookingCode, CONVERT(char(10), bk.BookingDate, 23) AS BookingDate, o.AddressCity, o.AddressArea, o.AddressLine,
      o.AddressNotes, o.PaymentMethod, o.PaymentStatus, o.Subtotal, o.DiscountTotal, o.ShippingFee, o.GrandTotal, o.CustomerNote,
      o.ReservedUntil, o.SaleInvID, o.CreatedAt, o.UpdatedAt
    FROM dbo.TblCommerceOrder o LEFT JOIN dbo.Bookings bk ON bk.BookingID=o.BookingID
    WHERE o.CommerceOrderID=@id AND o.TenantId=@t`);
  const order = o.recordset[0] as Row | undefined;
  if (!order) return null;
  const [lines, events] = await Promise.all([
    db.request().input('id', sql.Int, id).query(`
      SELECT l.CommerceOrderLineID, l.ProID, l.NameAr, l.Qty, l.UnitPrice, l.DiscountValue, l.LineTotal, v.SizeLabelAr,
        (SELECT TOP 1 r.Status FROM dbo.TblCommerceReservation r WHERE r.CommerceOrderLineID=l.CommerceOrderLineID ORDER BY r.ReservationID DESC) AS StockState
      FROM dbo.TblCommerceOrderLine l JOIN dbo.TblCommerceVariant v ON v.CommerceVariantID=l.CommerceVariantID
      WHERE l.CommerceOrderID=@id ORDER BY l.CommerceOrderLineID`),
    db.request().input('id', sql.Int, id).query(`
      SELECT FromStatus, ToStatus, ActorType, Note, CreatedAt FROM dbo.TblCommerceOrderEvent WHERE CommerceOrderID=@id ORDER BY OrderEventID`),
  ]);
  return { order, lines: lines.recordset as Row[], events: events.recordset as Row[] };
}
