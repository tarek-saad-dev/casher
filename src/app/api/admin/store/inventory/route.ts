import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { getPool, sql } from '@/lib/db';

export const runtime = 'nodejs';
const pageSize = 50;
const headers = { 'Cache-Control': 'private, no-store' };
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers });

export async function GET(req: NextRequest) {
  const auth = await requirePageAccess('/admin/cut-club');
  if (!isAuthResult(auth)) return auth;
  const params = req.nextUrl.searchParams;
  const search = (params.get('search') ?? '').trim();
  const status = params.get('status') ?? '';
  const rawPage = params.get('page') ?? '1';
  const page = Number(rawPage);
  if (search.length > 100 || !/^\d+$/.test(rawPage) || !Number.isSafeInteger(page) || page < 1 || page > 10000 ||
      (status && !['ACTIVE', 'USED', 'EXPIRED', 'CANCELLED'].includes(status))) {
    return reply({ ok: false, error: 'فلاتر المخزون غير صالحة' }, 400);
  }

  try {
    const db = await getPool();
    const request = db.request()
      .input('tenantId', sql.UniqueIdentifier, auth.tenantId)
      .input('offset', sql.Int, (page - 1) * pageSize)
      .input('limit', sql.Int, pageSize + 1);
    const conditions = ['c.TenantId = @tenantId'];
    if (search) {
      request.input('searchLike', sql.NVarChar(202), '%' + search.replace(/[~%_\[]/g, '~$&') + '%');
      conditions.push("(c.[Name] LIKE @searchLike ESCAPE N'~' OR c.Mobile LIKE @searchLike ESCAPE N'~' OR ci.VoucherCode LIKE @searchLike ESCAPE N'~')");
    }
    if (status) {
      request.input('status', sql.NVarChar(30), status);
      conditions.push('ci.Status = @status');
    }

    const result = await request.query(`
      SELECT
        ci.InventoryID, ci.ClientID, c.[Name] AS ClientName, c.Mobile AS ClientPhone,
        si.NameAr AS ItemNameAr, si.NameEn AS ItemNameEn,
        ci.VoucherCode, ci.PurchasedAt, ci.ExpiresAt, ci.Status, ci.UsedAt,
        ci.PurchasePriceCoins, ci.Notes
      FROM dbo.TblClientInventory ci
      INNER JOIN dbo.TblClient c ON c.ClientID = ci.ClientID
      INNER JOIN dbo.TblLoyaltyStoreItem si ON si.ItemID = ci.ItemID
      WHERE ${conditions.join(' AND ')}
      ORDER BY ci.PurchasedAt DESC, ci.InventoryID DESC
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `);
    const items = result.recordset.slice(0, pageSize).map((row: Record<string, unknown>) => ({
      inventoryId: row.InventoryID,
      clientId: row.ClientID,
      clientName: row.ClientName || 'بدون اسم',
      clientPhone: row.ClientPhone || '',
      itemNameAr: row.ItemNameAr,
      itemNameEn: row.ItemNameEn,
      voucherCode: row.VoucherCode,
      purchaseDate: row.PurchasedAt,
      expiryDate: row.ExpiresAt,
      status: row.Status,
      usedAt: row.UsedAt,
      priceCoins: row.PurchasePriceCoins,
      notes: row.Notes,
    }));
    return reply({ ok: true, items, pagination: { page, pageSize, hasMore: result.recordset.length > pageSize } });
  } catch {
    console.error('[admin/store/inventory GET] read failed');
    return reply({ ok: false, error: 'فشل تحميل البيانات' }, 500);
  }
}
