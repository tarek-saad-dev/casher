import 'server-only';
import type { ConnectionPool, Transaction } from 'mssql';
import { getPool, sql } from '@/lib/db';
import { findForeignServiceIds } from '@/lib/catalog/tenantCatalogGuards';
import { CutPassError, type PassProductInput } from './model';
import type { CutPassTargetRows } from './targetValues';

/** Off by default. On = the POS sells cards and uses visits from them, and targets read them. */
export function cutPassEnabled(): boolean {
  return process.env.CUT_PASS_ENABLED === 'true';
}

type Exec = ConnectionPool | Transaction;
const req = (ex: Exec) => new sql.Request(ex as ConnectionPool);

export async function cutPassSchemaReady(ex: Exec): Promise<boolean> {
  const r = await req(ex).query(`SELECT CASE WHEN OBJECT_ID(N'dbo.TblClientPassUnit',N'U') IS NOT NULL
    AND OBJECT_ID(N'dbo.TblPassProduct',N'U') IS NOT NULL THEN 1 ELSE 0 END AS Ready`);
  return Number(r?.recordset?.[0]?.Ready) === 1;
}

/** Card sales and used visits for one branch's invoices in a date range (barber targets). */
export async function readCutPassTargetRows(
  db: ConnectionPool,
  input: { fromDate: string; toDate: string; branchId: number },
): Promise<CutPassTargetRows> {
  // Read whenever the tables exist, switch on or off: cards already sold must keep counting the same way.
  if (!(await cutPassSchemaReady(db))) return { saleLines: [], usedLines: [] };
  const sales = await req(db)
    .input('fromDate', sql.Date, input.fromDate).input('toDate', sql.Date, input.toDate).input('branchId', sql.Int, input.branchId)
    .query<{ invID: number; invType: string; SaleProID: number }>(`
      SELECT DISTINCT p.SaleInvID AS invID, p.SaleInvType AS invType, pp.SaleProID
      FROM dbo.TblClientPass p
      INNER JOIN dbo.TblPassProduct pp ON pp.PassProductID = p.PassProductID AND pp.TenantId = p.TenantId
      INNER JOIN dbo.TblinvServHead h ON h.invID = p.SaleInvID AND h.invType = p.SaleInvType
      WHERE h.BranchID = @branchId AND CAST(h.invDate AS date) BETWEEN @fromDate AND @toDate`);
  const used = await req(db)
    .input('fromDate', sql.Date, input.fromDate).input('toDate', sql.Date, input.toDate).input('branchId', sql.Int, input.branchId)
    .query<{ UsedDetailID: number; UnitValue: number }>(`
      SELECT u.UsedDetailID, u.UnitValue
      FROM dbo.TblClientPassUnit u
      INNER JOIN dbo.TblinvServHead h ON h.invID = u.UsedInvID AND h.invType = u.UsedInvType
      WHERE u.Status = N'USED' AND u.UsedDetailID IS NOT NULL
        AND h.BranchID = @branchId AND CAST(h.invDate AS date) BETWEEN @fromDate AND @toDate`);
  return {
    saleLines: sales.recordset.map((r) => ({ invID: Number(r.invID), invType: String(r.invType), saleProId: Number(r.SaleProID) })),
    usedLines: used.recordset.map((r) => ({ detailId: Number(r.UsedDetailID), unitValue: Number(r.UnitValue) })),
  };
}

// ── Admin ────────────────────────────────────────────────────────────────

export type PassProductRow = {
  passProductId: number;
  nameAr: string;
  nameEn: string | null;
  saleProId: number;
  saleProName: string;
  salePrice: number;
  validityDays: number;
  branchId: number | null;
  status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED';
  notesAr: string | null;
  items: { proId: number; name: string; qty: number; isBonus: boolean; listPrice: number }[];
  /** Σ list price of everything on the card, gifts included. */
  valueTotal: number;
  soldCount: number;
};

export async function listPassProducts(tenantId: string): Promise<PassProductRow[]> {
  const db = await getPool();
  if (!(await cutPassSchemaReady(db))) return [];
  const head = await req(db).input('tenantId', sql.UniqueIdentifier, tenantId).query(`
    SELECT pp.PassProductID, pp.NameAr, pp.NameEn, pp.SaleProID, pp.ValidityDays, pp.BranchID, pp.Status, pp.NotesAr,
      ISNULL(NULLIF(sp.ProNameAr, N''), sp.ProName) AS SaleProName, ISNULL(sp.SPrice1, 0) AS SalePrice,
      (SELECT COUNT(*) FROM dbo.TblClientPass c WHERE c.PassProductID = pp.PassProductID AND c.Status <> N'CANCELLED') AS SoldCount
    FROM dbo.TblPassProduct pp
    LEFT JOIN dbo.TblPro sp ON sp.ProID = pp.SaleProID AND sp.TenantId = pp.TenantId
    WHERE pp.TenantId = @tenantId AND pp.Status <> N'ARCHIVED'
    ORDER BY pp.Status, pp.PassProductID DESC`);
  const items = await req(db).input('tenantId', sql.UniqueIdentifier, tenantId).query(`
    SELECT i.PassProductID, i.ProID, i.Qty, i.IsBonus, ISNULL(NULLIF(p.ProNameAr, N''), p.ProName) AS Name, ISNULL(p.SPrice1, 0) AS ListPrice
    FROM dbo.TblPassProductItem i
    INNER JOIN dbo.TblPassProduct pp ON pp.PassProductID = i.PassProductID AND pp.TenantId = @tenantId
    LEFT JOIN dbo.TblPro p ON p.ProID = i.ProID AND p.TenantId = pp.TenantId
    ORDER BY i.IsBonus, i.ItemID`);
  const byProduct = new Map<number, PassProductRow['items']>();
  for (const r of items.recordset) {
    const id = Number(r.PassProductID);
    if (!byProduct.has(id)) byProduct.set(id, []);
    byProduct.get(id)!.push({ proId: Number(r.ProID), name: String(r.Name ?? ''), qty: Number(r.Qty), isBonus: r.IsBonus === true || Number(r.IsBonus) === 1, listPrice: Number(r.ListPrice) || 0 });
  }
  return head.recordset.map((r) => {
    const its = byProduct.get(Number(r.PassProductID)) ?? [];
    return {
      passProductId: Number(r.PassProductID),
      nameAr: String(r.NameAr),
      nameEn: r.NameEn != null ? String(r.NameEn) : null,
      saleProId: Number(r.SaleProID),
      saleProName: String(r.SaleProName ?? ''),
      salePrice: Number(r.SalePrice) || 0,
      validityDays: Number(r.ValidityDays),
      branchId: r.BranchID != null ? Number(r.BranchID) : null,
      status: String(r.Status) as PassProductRow['status'],
      notesAr: r.NotesAr != null ? String(r.NotesAr) : null,
      items: its,
      valueTotal: its.reduce((s, i) => s + i.qty * i.listPrice, 0),
      soldCount: Number(r.SoldCount) || 0,
    };
  });
}

export async function createPassProduct(tenantId: string, input: PassProductInput, userId: number | null): Promise<number> {
  const db = await getPool();
  if (!(await cutPassSchemaReady(db))) throw new CutPassError('CUT_PASS_NOT_READY', 'جداول CUT PASS لسه ما اتعملتش', 409);
  const foreign = await findForeignServiceIds(db, tenantId, [input.saleProId, ...input.items.map((i) => i.proId)]);
  if (foreign.length) throw new CutPassError('CUT_PASS_INVALID', 'فيه خدمة مش موجودة في الكاتالوج بتاعك', 400);
  const tx = new sql.Transaction(db);
  await tx.begin();
  try {
    const taken = await req(tx).input('tenantId', sql.UniqueIdentifier, tenantId).input('saleProId', sql.Int, input.saleProId).query(`
      SELECT TOP (1) PassProductID FROM dbo.TblPassProduct WITH (UPDLOCK, HOLDLOCK)
      WHERE TenantId = @tenantId AND SaleProID = @saleProId AND Status <> N'ARCHIVED'`);
    if (taken.recordset.length) throw new CutPassError('CUT_PASS_INVALID', 'الخدمة دي مربوطة بكارت تاني بالفعل', 409);
    const ins = await req(tx)
      .input('tenantId', sql.UniqueIdentifier, tenantId)
      .input('nameAr', sql.NVarChar(80), input.nameAr)
      .input('nameEn', sql.NVarChar(80), input.nameEn)
      .input('saleProId', sql.Int, input.saleProId)
      .input('validityDays', sql.SmallInt, input.validityDays)
      .input('branchId', sql.Int, input.branchId)
      .input('notesAr', sql.NVarChar(300), input.notesAr)
      .input('userId', sql.Int, userId)
      .query<{ PassProductID: number }>(`
        INSERT dbo.TblPassProduct (TenantId, NameAr, NameEn, SaleProID, ValidityDays, BranchID, Status, NotesAr, CreatedByUserID, UpdatedByUserID)
        OUTPUT INSERTED.PassProductID
        VALUES (@tenantId, @nameAr, @nameEn, @saleProId, @validityDays, @branchId, N'PAUSED', @notesAr, @userId, @userId)`);
    const id = Number(ins.recordset[0]!.PassProductID);
    for (const it of input.items) {
      await req(tx).input('id', sql.Int, id).input('proId', sql.Int, it.proId).input('qty', sql.TinyInt, it.qty).input('isBonus', sql.Bit, it.isBonus)
        .query(`INSERT dbo.TblPassProductItem (PassProductID, ProID, Qty, IsBonus) VALUES (@id, @proId, @qty, @isBonus)`);
    }
    await tx.commit();
    return id;
  } catch (e) {
    await tx.rollback().catch(() => undefined);
    throw e;
  }
}

/** ACTIVE = the POS sells it; PAUSED = not sold (cards already bought keep working); ARCHIVED = hidden. */
export async function setPassProductStatus(tenantId: string, id: number, status: string, userId: number | null): Promise<void> {
  if (!['ACTIVE', 'PAUSED', 'ARCHIVED'].includes(status)) throw new CutPassError('CUT_PASS_INVALID', 'الحالة مش صحيحة', 400);
  const db = await getPool();
  if (!(await cutPassSchemaReady(db))) throw new CutPassError('CUT_PASS_NOT_READY', 'جداول CUT PASS لسه ما اتعملتش', 409);
  const r = await req(db).input('tenantId', sql.UniqueIdentifier, tenantId).input('id', sql.Int, id).input('status', sql.NVarChar(10), status).input('userId', sql.Int, userId)
    .query(`UPDATE dbo.TblPassProduct SET Status = @status, UpdatedByUserID = @userId, UpdatedAtUtc = SYSUTCDATETIME()
            OUTPUT INSERTED.PassProductID
            WHERE TenantId = @tenantId AND PassProductID = @id AND Status <> N'ARCHIVED'`);
  if (!r.recordset.length) throw new CutPassError('CUT_PASS_NOT_FOUND', 'الكارت مش موجود', 404);
}

export type CutPassLiability = {
  /** Value of visits customers paid for and haven't used yet (what the salon owes in service). */
  openValue: number;
  openVisits: number;
  openGifts: number;
  activeCards: number;
  /** Cards ending in the next 14 days. */
  endingSoon: number;
  soldTotal: number;
  usedValue: number;
};

export async function readCutPassLiability(tenantId: string): Promise<CutPassLiability> {
  const db = await getPool();
  const empty: CutPassLiability = { openValue: 0, openVisits: 0, openGifts: 0, activeCards: 0, endingSoon: 0, soldTotal: 0, usedValue: 0 };
  if (!(await cutPassSchemaReady(db))) return empty;
  const r = await req(db).input('tenantId', sql.UniqueIdentifier, tenantId).query(`
    SELECT
      ISNULL(SUM(CASE WHEN p.Status = N'ACTIVE' AND p.ExpiresAtUtc > SYSUTCDATETIME() AND u.Status = N'ACTIVE' THEN u.UnitValue END), 0) AS OpenValue,
      ISNULL(SUM(CASE WHEN p.Status = N'ACTIVE' AND p.ExpiresAtUtc > SYSUTCDATETIME() AND u.Status = N'ACTIVE' AND u.IsBonus = 0 THEN 1 END), 0) AS OpenVisits,
      ISNULL(SUM(CASE WHEN p.Status = N'ACTIVE' AND p.ExpiresAtUtc > SYSUTCDATETIME() AND u.Status = N'ACTIVE' AND u.IsBonus = 1 THEN 1 END), 0) AS OpenGifts,
      ISNULL(SUM(CASE WHEN u.Status = N'USED' THEN u.UnitValue END), 0) AS UsedValue
    FROM dbo.TblClientPass p
    INNER JOIN dbo.TblClientPassUnit u ON u.ClientPassID = p.ClientPassID
    WHERE p.TenantId = @tenantId;
    SELECT
      ISNULL(SUM(CASE WHEN Status = N'ACTIVE' AND ExpiresAtUtc > SYSUTCDATETIME() THEN 1 END), 0) AS ActiveCards,
      ISNULL(SUM(CASE WHEN Status = N'ACTIVE' AND ExpiresAtUtc > SYSUTCDATETIME() AND ExpiresAtUtc <= DATEADD(DAY, 14, SYSUTCDATETIME()) THEN 1 END), 0) AS EndingSoon,
      ISNULL(SUM(CASE WHEN Status <> N'CANCELLED' THEN PaidAmount END), 0) AS SoldTotal
    FROM dbo.TblClientPass WHERE TenantId = @tenantId;`);
  const sets = r.recordsets as unknown as Record<string, unknown>[][];
  const a = sets[0]?.[0] ?? {};
  const b = sets[1]?.[0] ?? {};
  return {
    openValue: Number(a.OpenValue) || 0,
    openVisits: Number(a.OpenVisits) || 0,
    openGifts: Number(a.OpenGifts) || 0,
    usedValue: Number(a.UsedValue) || 0,
    activeCards: Number(b.ActiveCards) || 0,
    endingSoon: Number(b.EndingSoon) || 0,
    soldTotal: Number(b.SoldTotal) || 0,
  };
}

// ── POS ──────────────────────────────────────────────────────────────────

export type PosClientPass = {
  clientPassId: number;
  nameAr: string;
  expiresAt: string;
  /** Visits left on the card, one entry per visit, ready to tap. */
  units: { unitId: number; proId: number; name: string; isBonus: boolean }[];
  usedCount: number;
  totalCount: number;
};

export type PosCutPassState = {
  enabled: boolean;
  /** Catalog services that sell a card at this branch (the POS asks for a customer before saving). */
  saleProIds: number[];
  passes: PosClientPass[];
  /** Cards the customer asked for in CUT CLUB and pays for here: add the card's service to the invoice. */
  requests: { requestId: number; passProductId: number; nameAr: string; saleProId: number; price: number }[];
};

export async function readPosCutPassState(tenantId: string, branchId: number, clientId: number | null): Promise<PosCutPassState> {
  if (!cutPassEnabled()) return { enabled: false, saleProIds: [], passes: [], requests: [] };
  const db = await getPool();
  if (!(await cutPassSchemaReady(db))) return { enabled: false, saleProIds: [], passes: [], requests: [] };
  const prods = await req(db).input('tenantId', sql.UniqueIdentifier, tenantId).input('branchId', sql.Int, branchId).query<{ SaleProID: number }>(`
    SELECT SaleProID FROM dbo.TblPassProduct
    WHERE TenantId = @tenantId AND Status = N'ACTIVE' AND (BranchID IS NULL OR BranchID = @branchId)`);
  const saleProIds = prods.recordset.map((r) => Number(r.SaleProID));
  if (!clientId) return { enabled: true, saleProIds, passes: [], requests: [] };
  const rows = await req(db).input('tenantId', sql.UniqueIdentifier, tenantId).input('clientId', sql.Int, clientId).input('branchId', sql.Int, branchId).query(`
    SELECT p.ClientPassID, p.NameAr, p.ExpiresAtUtc, u.UnitID, u.ProID, u.IsBonus, u.Status,
      ISNULL(NULLIF(pr.ProNameAr, N''), pr.ProName) AS ProName
    FROM dbo.TblClientPass p
    INNER JOIN dbo.TblPassProduct pp ON pp.PassProductID = p.PassProductID
    INNER JOIN dbo.TblClientPassUnit u ON u.ClientPassID = p.ClientPassID
    LEFT JOIN dbo.TblPro pr ON pr.ProID = u.ProID AND pr.TenantId = p.TenantId
    WHERE p.TenantId = @tenantId AND p.ClientID = @clientId AND p.Status = N'ACTIVE' AND p.ExpiresAtUtc > SYSUTCDATETIME()
      AND (pp.BranchID IS NULL OR pp.BranchID = @branchId)
    ORDER BY p.ExpiresAtUtc, p.ClientPassID, u.IsBonus, u.UnitID`);
  const map = new Map<number, PosClientPass>();
  for (const r of rows.recordset) {
    const id = Number(r.ClientPassID);
    if (!map.has(id)) map.set(id, { clientPassId: id, nameAr: String(r.NameAr), expiresAt: new Date(r.ExpiresAtUtc).toISOString(), units: [], usedCount: 0, totalCount: 0 });
    const p = map.get(id)!;
    const isBonus = r.IsBonus === true || Number(r.IsBonus) === 1;
    if (!isBonus) p.totalCount++;
    if (String(r.Status) === 'ACTIVE') p.units.push({ unitId: Number(r.UnitID), proId: Number(r.ProID), name: String(r.ProName ?? ''), isBonus });
    else if (!isBonus && String(r.Status) === 'USED') p.usedCount++;
  }
  const reqRows = await req(db).input('tenantId', sql.UniqueIdentifier, tenantId).input('clientId', sql.Int, clientId).input('branchId', sql.Int, branchId).query(`
    IF OBJECT_ID(N'dbo.TblClientPassRequest',N'U') IS NOT NULL
      SELECT r.PassRequestID, pp.PassProductID, pp.NameAr, pp.SaleProID, ISNULL(sp.SPrice1, 0) AS Price
      FROM dbo.TblClientPassRequest r
      INNER JOIN dbo.TblPassProduct pp ON pp.PassProductID = r.PassProductID AND pp.TenantId = r.TenantId AND pp.Status = N'ACTIVE'
      INNER JOIN dbo.TblPro sp ON sp.ProID = pp.SaleProID AND sp.TenantId = pp.TenantId AND ISNULL(sp.isDeleted, 0) = 0
      WHERE r.TenantId = @tenantId AND r.ClientID = @clientId AND r.Status = N'REQUESTED'
        AND (pp.BranchID IS NULL OR pp.BranchID = @branchId)
      ORDER BY r.PassRequestID
    ELSE SELECT TOP 0 CAST(0 AS INT) AS PassRequestID, 0 AS PassProductID, N'' AS NameAr, 0 AS SaleProID, 0 AS Price`);
  const requests = (reqRows.recordset ?? []).map((r: Record<string, unknown>) => ({
    requestId: Number(r.PassRequestID), passProductId: Number(r.PassProductID), nameAr: String(r.NameAr), saleProId: Number(r.SaleProID), price: Number(r.Price) || 0,
  }));
  return { enabled: true, saleProIds, passes: [...map.values()].filter((p) => p.units.length > 0), requests };
}

/** Services and branches for the admin form. */
export async function readPassAdminCatalog(tenantId: string): Promise<{ services: { id: number; nameAr: string; price: number }[]; branches: { id: number; name: string }[] }> {
  const db = await getPool();
  const [services, branches] = await Promise.all([
    req(db).input('t', sql.UniqueIdentifier, tenantId).query(`
      SELECT ProID AS id, COALESCE(NULLIF(ProNameAr, N''), ProName) AS nameAr, ISNULL(SPrice1, 0) AS price
      FROM dbo.TblPro WHERE TenantId = @t AND ISNULL(isDeleted, 0) = 0
      ORDER BY COALESCE(NULLIF(ProNameAr, N''), ProName)`),
    req(db).input('t', sql.UniqueIdentifier, tenantId).query(`
      SELECT DISTINCT b.BranchID AS id, b.BranchName AS name FROM dbo.TblBranch b
      JOIN dbo.Location l ON l.LegacyBranchId = b.BranchID AND l.TenantId = @t AND l.Status = N'active'
      WHERE b.IsActive = 1 ORDER BY b.BranchID`).catch(() => ({ recordset: [] as { id: number; name: string }[] })),
  ]);
  return {
    services: services.recordset.map((r) => ({ id: Number(r.id), nameAr: String(r.nameAr ?? ''), price: Number(r.price) || 0 })),
    branches: (branches.recordset as { id: number; name: string }[]).map((r) => ({ id: Number(r.id), name: String(r.name ?? '') })),
  };
}
