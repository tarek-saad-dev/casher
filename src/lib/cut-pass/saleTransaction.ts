import 'server-only';
import type { ConnectionPool, Transaction } from 'mssql';
import { sql } from '@/lib/db';
import { CutPassError, passExpiry, planUnits } from './model';
import { cutPassEnabled, cutPassSchemaReady } from './sql';

const req = (tx: Transaction) => new sql.Request(tx as unknown as ConnectionPool);

export type CutPassSaleInput = Readonly<{
  tenantId: string;
  branchId: number;
  clientId: number | null;
  invId: number;
  invType: string;
  items: readonly { proId: number; qty: number }[];
  /** Line net (after line discount), same order as items. */
  lineNets: readonly number[];
  headerDiscountValue: number;
  headerDiscountPercent: number;
  /** Visits the cashier chose to use from the customer's cards. */
  unitIds: readonly number[];
  now?: Date;
}>;

/**
 * Inside the sale transaction, after the invoice lines are written:
 * 1. a line of an ACTIVE card's catalog service creates the customer's card and its visits;
 * 2. each chosen visit is used on one fully discounted line of its service on this invoice.
 * Anything that doesn't fit throws, so the whole invoice rolls back and nothing is half done.
 */
export async function applyCutPassOnNewSale(tx: Transaction, input: CutPassSaleInput): Promise<{ issued: number; used: number }> {
  const enabled = cutPassEnabled();
  if (!enabled) {
    if (input.unitIds.length) throw new CutPassError('CUT_PASS_DISABLED', 'CUT PASS مقفول دلوقتي');
    return { issued: 0, used: 0 };
  }
  if (!(await cutPassSchemaReady(tx))) {
    if (input.unitIds.length) throw new CutPassError('CUT_PASS_NOT_READY', 'جداول CUT PASS لسه ما اتعملتش');
    return { issued: 0, used: 0 };
  }
  const proIds = [...new Set(input.items.map((i) => i.proId).filter((n) => Number.isSafeInteger(n) && n > 0))];
  let issued = 0;
  if (proIds.length) {
    const prods = await req(tx).input('tenantId', sql.UniqueIdentifier, input.tenantId).input('branchId', sql.Int, input.branchId)
      .query<{ PassProductID: number; NameAr: string; SaleProID: number; ValidityDays: number }>(`
        SELECT PassProductID, NameAr, SaleProID, ValidityDays FROM dbo.TblPassProduct WITH (HOLDLOCK)
        WHERE TenantId = @tenantId AND Status = N'ACTIVE' AND (BranchID IS NULL OR BranchID = @branchId)
          AND SaleProID IN (${proIds.join(',')})`);
    const bySale = new Map(prods.recordset.map((p) => [Number(p.SaleProID), p]));
    for (let i = 0; i < input.items.length; i++) {
      const item = input.items[i]!;
      const prod = bySale.get(item.proId);
      if (!prod) continue;
      if (!input.clientId) throw new CutPassError('CUT_PASS_CLIENT_REQUIRED', 'اختار العميل الأول، الكارت لازم يتسجل باسمه', 400);
      if (input.headerDiscountValue !== 0 || input.headerDiscountPercent !== 0)
        throw new CutPassError('CUT_PASS_DISCOUNT_CONFLICT', 'الكارت مينفعش يتباع على فاتورة عليها خصم عام');
      const qty = Number(item.qty);
      if (!Number.isSafeInteger(qty) || qty < 1 || qty > 10) throw new CutPassError('CUT_PASS_INVALID', 'عدد الكروت في السطر مش صحيح', 400);
      const net = Math.max(0, Number(input.lineNets[i]) || 0);
      if (net <= 0) throw new CutPassError('CUT_PASS_INVALID', 'الكارت مينفعش يتباع ببلاش', 400);
      const items = await req(tx).input('id', sql.Int, prod.PassProductID).input('tenantId', sql.UniqueIdentifier, input.tenantId)
        .query<{ ProID: number; Qty: number; IsBonus: boolean; ListPrice: number }>(`
          SELECT i.ProID, i.Qty, i.IsBonus, ISNULL(p.SPrice1, 0) AS ListPrice
          FROM dbo.TblPassProductItem i LEFT JOIN dbo.TblPro p ON p.ProID = i.ProID AND p.TenantId = @tenantId
          WHERE i.PassProductID = @id ORDER BY i.ItemID`);
      const defs = items.recordset.map((r) => ({ proId: Number(r.ProID), qty: Number(r.Qty), isBonus: r.IsBonus === true || Number(r.IsBonus) === 1 }));
      const prices = new Map(items.recordset.map((r) => [Number(r.ProID), Number(r.ListPrice) || 0]));
      if (!defs.some((d) => !d.isBonus)) throw new CutPassError('CUT_PASS_INVALID', 'الكارت ده مفيهوش خدمات', 409);
      const now = input.now ?? new Date();
      const perCard = Math.round((net / qty) * 100) / 100;
      for (let q = 0; q < qty; q++) {
        // The last card on the line takes the piaster rest, so the cards add up to the line exactly.
        const paid = q === qty - 1 ? Math.round((net - perCard * (qty - 1)) * 100) / 100 : perCard;
        const ins = await req(tx)
          .input('tenantId', sql.UniqueIdentifier, input.tenantId)
          .input('clientId', sql.Int, input.clientId)
          .input('productId', sql.Int, prod.PassProductID)
          .input('nameAr', sql.NVarChar(80), String(prod.NameAr).slice(0, 80))
          .input('paid', sql.Decimal(10, 2), paid)
          .input('invId', sql.Int, input.invId)
          .input('invType', sql.NVarChar(20), input.invType)
          .input('lineNo', sql.SmallInt, i * 10 + q)
          .input('branchId', sql.Int, input.branchId)
          .input('purchasedAt', sql.DateTime2(0), now)
          .input('expiresAt', sql.DateTime2(0), passExpiry(now, Number(prod.ValidityDays)))
          .query<{ ClientPassID: number }>(`
            INSERT dbo.TblClientPass (TenantId, ClientID, PassProductID, NameAr, PaidAmount, SaleInvID, SaleInvType, SaleLineNo, SaleBranchID, PurchasedAtUtc, ExpiresAtUtc)
            OUTPUT INSERTED.ClientPassID
            VALUES (@tenantId, @clientId, @productId, @nameAr, @paid, @invId, @invType, @lineNo, @branchId, @purchasedAt, @expiresAt)`);
        const passId = Number(ins.recordset[0]!.ClientPassID);
        for (const u of planUnits(defs, (id) => prices.get(id) ?? 0, paid)) {
          await req(tx).input('tenantId', sql.UniqueIdentifier, input.tenantId).input('passId', sql.Int, passId)
            .input('proId', sql.Int, u.proId).input('isBonus', sql.Bit, u.isBonus).input('value', sql.Decimal(10, 2), u.unitValue)
            .query(`INSERT dbo.TblClientPassUnit (TenantId, ClientPassID, ProID, IsBonus, UnitValue) VALUES (@tenantId, @passId, @proId, @isBonus, @value)`);
        }
        // A member who asked for this card in CUT CLUB: the oldest open request closes on this sale.
        await req(tx).input('tenantId', sql.UniqueIdentifier, input.tenantId).input('clientId', sql.Int, input.clientId)
          .input('productId', sql.Int, prod.PassProductID).input('passId', sql.Int, passId).input('invId', sql.Int, input.invId).input('branchId', sql.Int, input.branchId)
          .query(`IF OBJECT_ID(N'dbo.TblClientPassRequest',N'U') IS NOT NULL
            BEGIN
              ;WITH r AS (SELECT TOP (1) Status, ClientPassID, SaleInvID, SaleBranchID, UpdatedAt
                FROM dbo.TblClientPassRequest WITH (UPDLOCK, HOLDLOCK)
                WHERE TenantId = @tenantId AND ClientID = @clientId AND PassProductID = @productId AND Status = N'REQUESTED'
                ORDER BY PassRequestID)
              UPDATE r SET Status = N'FULFILLED', ClientPassID = @passId, SaleInvID = @invId, SaleBranchID = @branchId, UpdatedAt = SYSUTCDATETIME();
            END`);
        issued++;
      }
    }
  }

  let used = 0;
  if (input.unitIds.length) {
    if (!input.clientId) throw new CutPassError('CUT_PASS_CLIENT_REQUIRED', 'اختار العميل صاحب الكارت', 400);
    if (input.headerDiscountValue !== 0 || input.headerDiscountPercent !== 0)
      throw new CutPassError('CUT_PASS_DISCOUNT_CONFLICT', 'زيارة الكارت مينفعش تتجمع مع خصم عام على الفاتورة');
    const ids = input.unitIds.map((n) => Math.trunc(n));
    const units = await req(tx).input('tenantId', sql.UniqueIdentifier, input.tenantId).input('clientId', sql.Int, input.clientId).input('branchId', sql.Int, input.branchId)
      .query<{ UnitID: number; ClientPassID: number; ProID: number }>(`
        SELECT u.UnitID, u.ClientPassID, u.ProID
        FROM dbo.TblClientPassUnit u WITH (UPDLOCK, HOLDLOCK)
        INNER JOIN dbo.TblClientPass p WITH (UPDLOCK, HOLDLOCK) ON p.ClientPassID = u.ClientPassID AND p.TenantId = u.TenantId
        INNER JOIN dbo.TblPassProduct pp ON pp.PassProductID = p.PassProductID
        WHERE u.TenantId = @tenantId AND p.ClientID = @clientId AND u.UnitID IN (${ids.join(',')})
          AND u.Status = N'ACTIVE' AND p.Status = N'ACTIVE' AND p.ExpiresAtUtc > SYSUTCDATETIME()
          AND (pp.BranchID IS NULL OR pp.BranchID = @branchId)`);
    if (units.recordset.length !== ids.length)
      throw new CutPassError('CUT_PASS_UNIT_UNAVAILABLE', 'زيارة من الكارت مش متاحة: يمكن اتستخدمت أو الكارت خلص. حدّث الصفحة');
    const lines = await req(tx).input('invId', sql.Int, input.invId).input('invType', sql.NVarChar(20), input.invType)
      .query<{ ID: number; ProID: number; EmpID: number | null }>(`
        SELECT ID, ProID, EmpID FROM dbo.TblinvServDetail
        WHERE invID = @invId AND invType = @invType AND ISNULL(Qty, 1) = 1 AND ISNULL(SPriceAfterDis, 0) = 0 AND ISNULL(SPrice, 0) > 0
        ORDER BY ID`);
    const free = [...lines.recordset];
    const touched = new Set<number>();
    for (const u of units.recordset) {
      const idx = free.findIndex((l) => Number(l.ProID) === Number(u.ProID));
      if (idx < 0) throw new CutPassError('CUT_PASS_LINE_MISSING', 'كل زيارة من الكارت محتاجة سطر خدمتها في الفاتورة بخصم 100%');
      const line = free.splice(idx, 1)[0]!;
      const upd = await req(tx)
        .input('unitId', sql.BigInt, u.UnitID).input('invId', sql.Int, input.invId).input('invType', sql.NVarChar(20), input.invType)
        .input('detailId', sql.Int, line.ID).input('empId', sql.Int, line.EmpID ?? null).input('branchId', sql.Int, input.branchId)
        .query<{ UnitID: number }>(`UPDATE dbo.TblClientPassUnit SET Status = N'USED', UsedInvID = @invId, UsedInvType = @invType, UsedDetailID = @detailId,
                  UsedEmpID = @empId, UsedBranchID = @branchId, UsedAtUtc = SYSUTCDATETIME()
                OUTPUT INSERTED.UnitID
                WHERE UnitID = @unitId AND Status = N'ACTIVE'`);
      // Counted from OUTPUT, not rowsAffected: a pooled session with NOCOUNT ON reports 0 rows.
      if (upd.recordset.length !== 1) throw new CutPassError('CUT_PASS_UNIT_UNAVAILABLE', 'زيارة من الكارت اتستخدمت في نفس اللحظة. حدّث الصفحة');
      touched.add(Number(u.ClientPassID));
      used++;
    }
    for (const passId of touched) {
      await req(tx).input('passId', sql.Int, passId).query(`
        UPDATE dbo.TblClientPass SET Status = N'USED_UP'
        WHERE ClientPassID = @passId AND Status = N'ACTIVE'
          AND NOT EXISTS (SELECT 1 FROM dbo.TblClientPassUnit WHERE ClientPassID = @passId AND Status = N'ACTIVE')`);
    }
  }
  return { issued, used };
}

/** An invoice that sold a card or used a visit can't be edited or moved; delete it instead (it reverses safely). */
export async function assertCutPassInvoiceNotEdited(tx: Transaction, tenantId: string, invId: number): Promise<void> {
  if (!(await cutPassSchemaReady(tx))) return;
  const r = await req(tx).input('tenantId', sql.UniqueIdentifier, tenantId).input('invId', sql.Int, invId).query(`
    SELECT TOP (1) 1 AS Hit FROM dbo.TblClientPass WITH (UPDLOCK, HOLDLOCK) WHERE TenantId = @tenantId AND SaleInvID = @invId AND SaleInvType = N'مبيعات'
    UNION ALL
    SELECT TOP (1) 1 FROM dbo.TblClientPassUnit WITH (UPDLOCK, HOLDLOCK) WHERE TenantId = @tenantId AND UsedInvID = @invId AND UsedInvType = N'مبيعات'`);
  if (r.recordset.length)
    throw new CutPassError('CUT_PASS_INVOICE_LOCKED', 'الفاتورة دي عليها CUT PASS، فمينفعش تتعدل. امسحها واعمل فاتورة جديدة');
}

/**
 * Before a sale is deleted (money goes back): visits it used return to the card, and a card it sold
 * is cancelled. A card that already has a used visit can't be cancelled this way.
 */
export async function reverseCutPassBeforeSaleDeletion(tx: Transaction, tenantId: string, invId: number): Promise<void> {
  if (!(await cutPassSchemaReady(tx))) return;
  const sold = await req(tx).input('tenantId', sql.UniqueIdentifier, tenantId).input('invId', sql.Int, invId).query<{ ClientPassID: number; UsedCount: number }>(`
    SELECT p.ClientPassID,
      (SELECT COUNT(*) FROM dbo.TblClientPassUnit u WITH (UPDLOCK, HOLDLOCK) WHERE u.ClientPassID = p.ClientPassID AND u.Status = N'USED') AS UsedCount
    FROM dbo.TblClientPass p WITH (UPDLOCK, HOLDLOCK)
    WHERE p.TenantId = @tenantId AND p.SaleInvID = @invId AND p.SaleInvType = N'مبيعات' AND p.Status <> N'CANCELLED'`);
  if (sold.recordset.some((r) => Number(r.UsedCount) > 0))
    throw new CutPassError('CUT_PASS_IN_USE', 'الكارت اللي في الفاتورة دي اتستخدم منه زيارات، فمينفعش تتمسح');
  await req(tx).input('tenantId', sql.UniqueIdentifier, tenantId).input('invId', sql.Int, invId).query(`
    UPDATE dbo.TblClientPassUnit SET Status = N'ACTIVE', UsedInvID = NULL, UsedInvType = NULL, UsedDetailID = NULL,
      UsedEmpID = NULL, UsedBranchID = NULL, UsedAtUtc = NULL
    WHERE TenantId = @tenantId AND UsedInvID = @invId AND UsedInvType = N'مبيعات' AND Status = N'USED';
    UPDATE p SET Status = N'ACTIVE'
    FROM dbo.TblClientPass p
    WHERE p.TenantId = @tenantId AND p.Status = N'USED_UP'
      AND EXISTS (SELECT 1 FROM dbo.TblClientPassUnit u WHERE u.ClientPassID = p.ClientPassID AND u.Status = N'ACTIVE');
    UPDATE u SET Status = N'CANCELLED'
    FROM dbo.TblClientPassUnit u INNER JOIN dbo.TblClientPass p ON p.ClientPassID = u.ClientPassID
    WHERE p.TenantId = @tenantId AND p.SaleInvID = @invId AND p.SaleInvType = N'مبيعات' AND u.Status = N'ACTIVE';
    UPDATE dbo.TblClientPass SET Status = N'CANCELLED', CancelledAtUtc = SYSUTCDATETIME(), CancelReason = N'الفاتورة اتمسحت'
    WHERE TenantId = @tenantId AND SaleInvID = @invId AND SaleInvType = N'مبيعات' AND Status <> N'CANCELLED';
    -- A CUT CLUB request this invoice closed opens again, unless the member asked for the same card since.
    IF OBJECT_ID(N'dbo.TblClientPassRequest',N'U') IS NOT NULL
      UPDATE r SET Status = N'REQUESTED', ClientPassID = NULL, SaleInvID = NULL, SaleBranchID = NULL, UpdatedAt = SYSUTCDATETIME()
      FROM dbo.TblClientPassRequest r
      WHERE r.TenantId = @tenantId AND r.SaleInvID = @invId AND r.Status = N'FULFILLED'
        AND NOT EXISTS (SELECT 1 FROM dbo.TblClientPassRequest o WHERE o.TenantId = r.TenantId AND o.ClientID = r.ClientID
          AND o.PassProductID = r.PassProductID AND o.Status = N'REQUESTED');`);
}
