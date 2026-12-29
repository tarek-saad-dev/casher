import 'server-only';
import { getPool, sql } from '@/lib/db';
import { isStockTrackedProduct } from '@/lib/inventory/productTracking';
import { isEmployeeHiddenFromPublicBooking } from '@/lib/hr/testEmployeePolicy';
import { getCutClubSession } from '@/lib/cut-club/memberOtp';
import { companyInvoicePredicate } from '@/lib/reports/companyInvoiceScope';
import { listStoreProducts, type StoreProduct } from './catalog.service';
import { cutStoreBranchIds } from './config';
import { CommerceRuleError, sqlIntList } from './model';
import { mainBarber } from './salon.model';

/**
 * CUT STORE salon link (owner 2026-12-29: "اعمل كل الافكار اللي قلنا عليها"):
 *  - the POS records the store products the barber used on a visit and the barber's tip;
 *  - CUT CLUB shows the member's last visit with those products to buy («آخر زيارة»);
 *  - barbers' picks («ترشيحات الحلاقين») on the store;
 *  - a member asks to try a product at the next visit, and the POS marks it tried.
 * Nothing here moves stock or money: a product used in a service is not a sale.
 * Every read answers empty until migration 062 cut-store-salon-link is applied.
 */
type Row = Record<string, unknown>;
const BARBER_JOBS = `(N'حلاق', N'مساعد', N'Barber', N'barber')`;
const LAST_VISIT_DAYS = 120;

export async function salonSchemaReady(): Promise<boolean> {
  const db = await getPool();
  const r = await db.request().query(`SELECT CASE WHEN OBJECT_ID(N'dbo.TblCommerceVisitProduct',N'U') IS NOT NULL
    AND OBJECT_ID(N'dbo.TblCommerceVisitTip',N'U') IS NOT NULL AND OBJECT_ID(N'dbo.TblCommerceBarberPick',N'U') IS NOT NULL
    AND OBJECT_ID(N'dbo.TblCommerceTrialRequest',N'U') IS NOT NULL THEN 1 ELSE 0 END AS Ready`);
  return Number(r.recordset?.[0]?.Ready) === 1;
}
const requireReady = async () => {
  if (!(await salonSchemaReady())) throw new CommerceRuleError('NOT_READY', 'الخاصية دي لسه بتتجهز', 503);
};

/** Replaces the products used and the tip for one sales invoice of this branch. */
export async function saveVisitProducts(args: { tenantId: string; userId: number | null; branchId: number; invId: number; proIds: number[]; tipAr: string | null }) {
  await requireReady();
  const db = await getPool();
  const head = await db.request().input('inv', sql.Int, args.invId).input('b', sql.Int, args.branchId).query(`
    SELECT h.invID, h.ClientID, h.BranchID FROM dbo.TblinvServHead h WHERE h.invID=@inv AND h.invType=N'مبيعات' AND h.BranchID=@b`);
  const h = head.recordset[0] as Row | undefined;
  if (!h) throw new CommerceRuleError('INVOICE_NOT_FOUND', 'الفاتورة مش موجودة في الفرع ده', 404);
  const lines = await db.request().input('inv', sql.Int, args.invId).query(`
    SELECT d.EmpID FROM dbo.TblinvServDetail d WHERE d.invID=@inv AND d.invType=N'مبيعات' AND d.EmpID IS NOT NULL`);
  const empId = mainBarber(lines.recordset as Array<{ EmpID: number | null }>);
  if (args.proIds.length) {
    const pros = await db.request().input('t', sql.UniqueIdentifier, args.tenantId).query(`
      SELECT p.ProID, p.ProType, c.CatType FROM dbo.TblPro p LEFT JOIN dbo.TblCat c ON c.CatID=p.CatID
      WHERE p.TenantId=@t AND p.ProID IN (${sqlIntList(args.proIds)})`);
    const ok = new Set((pros.recordset as Row[]).filter((r) => isStockTrackedProduct({ proId: Number(r.ProID), proType: r.ProType as string | null, catType: r.CatType as string | null })).map((r) => Number(r.ProID)));
    const bad = args.proIds.find((id) => !ok.has(id));
    if (bad) throw new CommerceRuleError('NOT_RETAIL_PRODUCT', `المنتج رقم ${bad} مش منتج بيع في الكاشير`);
  }
  const tx = new sql.Transaction(db);
  await tx.begin();
  try {
    await new sql.Request(tx).input('t', sql.UniqueIdentifier, args.tenantId).input('inv', sql.Int, args.invId)
      .query(`DELETE FROM dbo.TblCommerceVisitProduct WHERE TenantId=@t AND SaleInvID=@inv;
              DELETE FROM dbo.TblCommerceVisitTip WHERE TenantId=@t AND SaleInvID=@inv;`);
    for (const [i, proId] of args.proIds.entries()) {
      await new sql.Request(tx).input('t', sql.UniqueIdentifier, args.tenantId).input('inv', sql.Int, args.invId)
        .input('c', sql.Int, h.ClientID == null ? null : Number(h.ClientID)).input('b', sql.Int, args.branchId)
        .input('e', sql.Int, empId).input('p', sql.Int, proId).input('s', sql.Int, i).input('u', sql.Int, args.userId)
        .query(`INSERT INTO dbo.TblCommerceVisitProduct(TenantId,SaleInvID,ClientID,BranchID,EmpID,ProID,SortOrder,CreatedBy)
                VALUES(@t,@inv,@c,@b,@e,@p,@s,@u)`);
    }
    if (args.tipAr) {
      await new sql.Request(tx).input('t', sql.UniqueIdentifier, args.tenantId).input('inv', sql.Int, args.invId)
        .input('tip', sql.NVarChar(400), args.tipAr).input('e', sql.Int, empId).input('u', sql.Int, args.userId)
        .query(`INSERT INTO dbo.TblCommerceVisitTip(TenantId,SaleInvID,TipAr,EmpID,CreatedBy) VALUES(@t,@inv,@tip,@e,@u)`);
    }
    await tx.commit();
  } catch (e) { await tx.rollback().catch(() => undefined); throw e; }
  return { saved: args.proIds.length, tip: Boolean(args.tipAr) };
}

export type MemberLastVisit = {
  visitDate: string; invId: number; branchName: string | null; barberName: string | null; services: string[];
  products: StoreProduct[]; usedNotInStore: string[]; tipAr: string | null;
  trials: Array<{ trialId: number; product: StoreProduct }>;
};

/** The signed-in member's last paid visit with the products used and the tip, plus open trial requests. */
export async function loadMemberLastVisit(sessionToken: unknown): Promise<MemberLastVisit | null | 'SESSION_REQUIRED'> {
  const session = await getCutClubSession(sessionToken);
  if (!session) return 'SESSION_REQUIRED';
  if (session.linkStatus !== 'ACTIVE' || !session.legacyClientId || !(await salonSchemaReady())) return null;
  const tenant = session.tenantId;
  const client = session.legacyClientId;
  const db = await getPool();
  const head = await db.request().input('tenant', sql.UniqueIdentifier, tenant).input('client', sql.Int, client).input('days', sql.Int, LAST_VISIT_DAYS)
    .query(`
      SELECT TOP (1) h.invID, h.invDate, h.BranchID, b.BranchName
      FROM dbo.TblinvServHead h
      INNER JOIN dbo.TblClient c ON c.ClientID=h.ClientID AND c.TenantId=@tenant
      LEFT JOIN dbo.TblBranch b ON b.BranchID=h.BranchID
      WHERE h.ClientID=@client AND h.invType=N'مبيعات' AND h.invDate >= DATEADD(DAY,-@days,CAST(GETDATE() AS date))
        AND ${companyInvoicePredicate('h')}
      ORDER BY h.invDate DESC, h.invID DESC`);
  const trialsQ = await db.request().input('tenant', sql.UniqueIdentifier, tenant).input('client', sql.Int, client).query(`
    SELECT TrialRequestID, CommerceProductID FROM dbo.TblCommerceTrialRequest
    WHERE TenantId=@tenant AND ClientID=@client AND Status=N'REQUESTED' ORDER BY CreatedAt DESC`);
  const h = head.recordset[0] as Row | undefined;
  const trialRows = trialsQ.recordset as Row[];
  if (!h && !trialRows.length) return null;
  const all = await listStoreProducts(tenant, cutStoreBranchIds());
  const byPro = new Map<number, StoreProduct>();
  for (const p of all) for (const v of p.variants) byPro.set(v.proId, p);
  const byProduct = new Map(all.map((p) => [p.productId, p] as const));
  const trials = trialRows.flatMap((t) => { const p = byProduct.get(Number(t.CommerceProductID)); return p ? [{ trialId: Number(t.TrialRequestID), product: p }] : []; });
  if (!h) return { visitDate: '', invId: 0, branchName: null, barberName: null, services: [], products: [], usedNotInStore: [], tipAr: null, trials };
  const invId = Number(h.invID);
  const [lines, used, tip] = await Promise.all([
    db.request().input('tenant', sql.UniqueIdentifier, tenant).input('inv', sql.Int, invId).query(`
      SELECT TOP (20) d.EmpID, ISNULL(NULLIF(LTRIM(RTRIM(p.ProNameAr)),N''),p.ProName) AS Name, p.ProType, c.CatType, d.ProID, e.EmpName
      FROM dbo.TblinvServDetail d LEFT JOIN dbo.TblPro p ON p.ProID=d.ProID LEFT JOIN dbo.TblCat c ON c.CatID=p.CatID
      LEFT JOIN dbo.TblEmp e ON e.EmpID=d.EmpID AND e.TenantId=@tenant
      WHERE d.invID=@inv AND d.invType=N'مبيعات'`),
    db.request().input('tenant', sql.UniqueIdentifier, tenant).input('inv', sql.Int, invId).query(`
      SELECT v.ProID, ISNULL(NULLIF(LTRIM(RTRIM(p.ProNameAr)),N''),p.ProName) AS Name
      FROM dbo.TblCommerceVisitProduct v JOIN dbo.TblPro p ON p.ProID=v.ProID
      WHERE v.TenantId=@tenant AND v.SaleInvID=@inv ORDER BY v.SortOrder, v.VisitProductID`),
    db.request().input('tenant', sql.UniqueIdentifier, tenant).input('inv', sql.Int, invId).query(`
      SELECT TipAr FROM dbo.TblCommerceVisitTip WHERE TenantId=@tenant AND SaleInvID=@inv`),
  ]);
  const lineRows = lines.recordset as Row[];
  const services = [...new Set(lineRows.filter((l) => l.ProID != null && !isStockTrackedProduct({ proId: Number(l.ProID), proType: l.ProType as string | null, catType: l.CatType as string | null }))
    .map((l) => String(l.Name ?? '').trim()).filter(Boolean))].slice(0, 6);
  const barber = mainBarber(lineRows as Array<{ EmpID: number | null }>);
  const barberRow = lineRows.find((l) => Number(l.EmpID) === barber);
  const barberName = barberRow?.EmpName && !isEmployeeHiddenFromPublicBooking(String(barberRow.EmpName)) ? String(barberRow.EmpName).trim() : null;
  const products: StoreProduct[] = []; const usedNotInStore: string[] = [];
  for (const u of used.recordset as Row[]) {
    const p = byPro.get(Number(u.ProID));
    if (p) { if (!products.includes(p)) products.push(p); } else usedNotInStore.push(String(u.Name ?? '').trim());
  }
  const d = h.invDate instanceof Date ? h.invDate : new Date(String(h.invDate));
  return {
    visitDate: Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : '', invId,
    branchName: h.BranchName ? String(h.BranchName) : null, barberName, services, products, usedNotInStore: usedNotInStore.filter(Boolean),
    tipAr: (tip.recordset[0] as Row | undefined)?.TipAr ? String((tip.recordset[0] as Row).TipAr) : null, trials,
  };
}

export type PublicBarberPicks = Array<{ empId: number; name: string; picks: Array<{ product: StoreProduct; noteAr: string | null }> }>;

/** Published store pages each barber recommends, for the store. Hidden or inactive barbers are left out. */
export async function listPublicBarberPicks(tenantId: string, branchIds: number[]): Promise<PublicBarberPicks> {
  if (!(await salonSchemaReady())) return [];
  const db = await getPool();
  const r = await db.request().input('t', sql.UniqueIdentifier, tenantId).query(`
    SELECT bp.EmpID, e.EmpName, bp.CommerceProductID, bp.NoteAr
    FROM dbo.TblCommerceBarberPick bp
    JOIN dbo.TblEmp e ON e.EmpID=bp.EmpID AND e.TenantId=bp.TenantId AND ISNULL(e.isActive,1)=1
    WHERE bp.TenantId=@t AND bp.IsActive=1 ORDER BY e.EmpName, bp.SortOrder, bp.BarberPickID`);
  const rows = (r.recordset as Row[]).filter((x) => !isEmployeeHiddenFromPublicBooking(String(x.EmpName ?? '')));
  if (!rows.length) return [];
  const byProduct = new Map((await listStoreProducts(tenantId, branchIds)).map((p) => [p.productId, p] as const));
  const out = new Map<number, PublicBarberPicks[number]>();
  for (const x of rows) {
    const p = byProduct.get(Number(x.CommerceProductID));
    if (!p) continue;
    const emp = Number(x.EmpID);
    const entry = out.get(emp) ?? { empId: emp, name: String(x.EmpName).trim(), picks: [] };
    entry.picks.push({ product: p, noteAr: x.NoteAr ? String(x.NoteAr) : null });
    out.set(emp, entry);
  }
  return [...out.values()];
}

/** Admin view: the tenant's active barbers and each one's picks (any page status). */
export async function readBarberPicksAdmin(tenantId: string) {
  const ready = await salonSchemaReady();
  const db = await getPool();
  const emps = await db.request().input('t', sql.UniqueIdentifier, tenantId).query(`
    SELECT e.EmpID, e.EmpName FROM dbo.TblEmp e WHERE e.TenantId=@t AND ISNULL(e.isActive,1)=1 AND e.Job IN ${BARBER_JOBS} ORDER BY e.EmpName`);
  const picks = ready ? (await db.request().input('t', sql.UniqueIdentifier, tenantId).query(`
    SELECT bp.EmpID, bp.CommerceProductID, bp.NoteAr, bp.SortOrder FROM dbo.TblCommerceBarberPick bp
    WHERE bp.TenantId=@t AND bp.IsActive=1 ORDER BY bp.EmpID, bp.SortOrder, bp.BarberPickID`)).recordset as Row[] : [];
  return {
    ready,
    barbers: (emps.recordset as Row[]).filter((e) => !isEmployeeHiddenFromPublicBooking(String(e.EmpName ?? ''))).map((e) => ({
      empId: Number(e.EmpID), name: String(e.EmpName ?? '').trim(),
      picks: picks.filter((p) => Number(p.EmpID) === Number(e.EmpID)).map((p) => ({ productId: Number(p.CommerceProductID), noteAr: p.NoteAr ? String(p.NoteAr) : null })),
    })),
  };
}

/** Replaces one barber's picks. */
export async function saveBarberPicks(args: { tenantId: string; userId: number | null; empId: number; picks: Array<{ productId: number; noteAr: string | null }> }) {
  await requireReady();
  const db = await getPool();
  const emp = await db.request().input('t', sql.UniqueIdentifier, args.tenantId).input('e', sql.Int, args.empId).query(`
    SELECT EmpID FROM dbo.TblEmp WHERE TenantId=@t AND EmpID=@e AND ISNULL(isActive,1)=1`);
  if (!emp.recordset[0]) throw new CommerceRuleError('BARBER_NOT_FOUND', 'الحلاق مش موجود', 404);
  if (args.picks.length) {
    const own = await db.request().input('t', sql.UniqueIdentifier, args.tenantId).query(`
      SELECT CommerceProductID FROM dbo.TblCommerceProduct WHERE TenantId=@t AND CommerceProductID IN (${sqlIntList(args.picks.map((p) => p.productId))})`);
    const ok = new Set((own.recordset as Row[]).map((r) => Number(r.CommerceProductID)));
    if (args.picks.some((p) => !ok.has(p.productId))) throw new CommerceRuleError('PRODUCT_NOT_FOUND', 'منتج مش موجود في المتجر', 404);
  }
  const tx = new sql.Transaction(db);
  await tx.begin();
  try {
    await new sql.Request(tx).input('t', sql.UniqueIdentifier, args.tenantId).input('e', sql.Int, args.empId)
      .query(`DELETE FROM dbo.TblCommerceBarberPick WHERE TenantId=@t AND EmpID=@e`);
    for (const [i, p] of args.picks.entries()) {
      await new sql.Request(tx).input('t', sql.UniqueIdentifier, args.tenantId).input('e', sql.Int, args.empId)
        .input('p', sql.Int, p.productId).input('n', sql.NVarChar(300), p.noteAr).input('s', sql.Int, i).input('u', sql.Int, args.userId)
        .query(`INSERT INTO dbo.TblCommerceBarberPick(TenantId,EmpID,CommerceProductID,NoteAr,SortOrder,CreatedBy) VALUES(@t,@e,@p,@n,@s,@u)`);
    }
    await tx.commit();
  } catch (e) { await tx.rollback().catch(() => undefined); throw e; }
  return { saved: args.picks.length };
}

/** A signed-in member asks to try a published product at the next visit. One open request per product. */
export async function requestTrial(sessionToken: unknown, slug: string): Promise<{ trialId: number; created: boolean } | 'SESSION_REQUIRED'> {
  const session = await getCutClubSession(sessionToken);
  if (!session) return 'SESSION_REQUIRED';
  if (session.linkStatus !== 'ACTIVE' || !session.legacyClientId) throw new CommerceRuleError('PROFILE_REQUIRED', 'محتاجين نربط حسابك بملفك في الصالون الأول', 409);
  await requireReady();
  const db = await getPool();
  const p = await db.request().input('t', sql.UniqueIdentifier, session.tenantId).input('slug', sql.NVarChar(120), slug).query(`
    SELECT CommerceProductID FROM dbo.TblCommerceProduct WHERE TenantId=@t AND Slug=@slug AND Status=N'PUBLISHED'`);
  const productId = Number((p.recordset[0] as Row | undefined)?.CommerceProductID);
  if (!Number.isSafeInteger(productId) || productId <= 0) throw new CommerceRuleError('PRODUCT_NOT_FOUND', 'المنتج مش موجود', 404);
  const find = () => db.request().input('t', sql.UniqueIdentifier, session.tenantId).input('c', sql.Int, session.legacyClientId).input('p', sql.Int, productId)
    .query(`SELECT TrialRequestID FROM dbo.TblCommerceTrialRequest WHERE TenantId=@t AND ClientID=@c AND CommerceProductID=@p AND Status=N'REQUESTED'`);
  const existing = (await find()).recordset[0] as Row | undefined;
  if (existing) return { trialId: Number(existing.TrialRequestID), created: false };
  try {
    const r = await db.request().input('t', sql.UniqueIdentifier, session.tenantId).input('c', sql.Int, session.legacyClientId).input('p', sql.Int, productId)
      .query(`INSERT INTO dbo.TblCommerceTrialRequest(TenantId,ClientID,CommerceProductID) OUTPUT INSERTED.TrialRequestID VALUES(@t,@c,@p)`);
    return { trialId: Number((r.recordset[0] as Row).TrialRequestID), created: true };
  } catch (e) {
    const n = (e as { number?: number })?.number;
    if (n === 2601 || n === 2627) { const again = (await find()).recordset[0] as Row | undefined; if (again) return { trialId: Number(again.TrialRequestID), created: false }; }
    throw e;
  }
}

/** POS: open trial requests of one customer, with the product's name and cashier product ids. */
export async function listTrialsForClient(tenantId: string, clientId: number) {
  if (!(await salonSchemaReady())) return [];
  const db = await getPool();
  const r = await db.request().input('t', sql.UniqueIdentifier, tenantId).input('c', sql.Int, clientId).query(`
    SELECT tr.TrialRequestID, tr.CreatedAt, cp.TitleAr, cp.CommerceProductID
    FROM dbo.TblCommerceTrialRequest tr JOIN dbo.TblCommerceProduct cp ON cp.CommerceProductID=tr.CommerceProductID AND cp.TenantId=tr.TenantId
    WHERE tr.TenantId=@t AND tr.ClientID=@c AND tr.Status=N'REQUESTED' ORDER BY tr.CreatedAt`);
  return (r.recordset as Row[]).map((x) => ({ trialId: Number(x.TrialRequestID), productId: Number(x.CommerceProductID), titleAr: String(x.TitleAr),
    requestedAt: x.CreatedAt instanceof Date ? x.CreatedAt.toISOString() : String(x.CreatedAt) }));
}

/** POS: the barber let the customer try it. Only an open request of this tenant moves, once. */
export async function markTrialTried(args: { tenantId: string; userId: number | null; branchId: number; trialId: number; clientId: number }) {
  await requireReady();
  const db = await getPool();
  const r = await db.request().input('t', sql.UniqueIdentifier, args.tenantId).input('id', sql.Int, args.trialId).input('c', sql.Int, args.clientId)
    .input('b', sql.Int, args.branchId).input('u', sql.Int, args.userId).query(`
    UPDATE dbo.TblCommerceTrialRequest SET Status=N'TRIED', BranchID=@b, TriedBy=@u, TriedAt=SYSUTCDATETIME(), UpdatedAt=SYSUTCDATETIME()
    WHERE TrialRequestID=@id AND TenantId=@t AND ClientID=@c AND Status=N'REQUESTED'; SELECT @@ROWCOUNT AS N;`);
  if (Number((r.recordset[0] as Row | undefined)?.N) !== 1) throw new CommerceRuleError('TRIAL_NOT_OPEN', 'الطلب ده مش مفتوح', 409);
  return { ok: true };
}
