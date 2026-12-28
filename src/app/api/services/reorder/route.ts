import { NextRequest, NextResponse } from 'next/server';
import { getPool, sql } from '@/lib/db';
import { ensureTblProSortOrderColumn } from '@/lib/migrations/ensureServiceSortOrder';
import { invalidatePublicBookingServicesCache } from '@/lib/booking/publicBookingServices';
import { authenticate, isAuthResult } from '@/lib/api-auth';

export const runtime = 'nodejs';

/**
 * PUT /api/services/reorder
 * Body: { categoryId: number, serviceIds: number[] } — the full ordered list of that
 * category's services (first = shown first). Assigns SortOrder = 10, 20, 30, ...
 * Every service must already belong to the category; unknown ids are rejected so a
 * reorder can never move a service into another category.
 */
export async function PUT(req: NextRequest) {
  const auth = await authenticate();
  if (!isAuthResult(auth)) return auth;

  try {
    const body = await req.json();
    const categoryId = Number(body?.categoryId);
    const serviceIds = body?.serviceIds;

    if (!Number.isFinite(categoryId) || categoryId <= 0) {
      return NextResponse.json({ ok: false, error: 'categoryId غير صالح' }, { status: 400 });
    }

    if (!Array.isArray(serviceIds) || serviceIds.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'serviceIds مطلوب (مصفوفة غير فارغة)' },
        { status: 400 },
      );
    }

    const ids: number[] = [];
    for (const raw of serviceIds) {
      const n = Number(raw);
      if (!Number.isFinite(n) || n <= 0) {
        return NextResponse.json(
          { ok: false, error: 'معرف خدمة غير صالح في serviceIds' },
          { status: 400 },
        );
      }
      ids.push(Math.trunc(n));
    }

    if (new Set(ids).size !== ids.length) {
      return NextResponse.json(
        { ok: false, error: 'serviceIds يحتوي على تكرار' },
        { status: 400 },
      );
    }

    const db = await getPool();
    const hasSortOrder = await ensureTblProSortOrderColumn(db);
    if (!hasSortOrder) {
      return NextResponse.json(
        { ok: false, error: 'عمود SortOrder غير متوفر' },
        { status: 503 },
      );
    }

    const existing = await db.request()
      .input('tenantId', sql.UniqueIdentifier, auth.tenantId)
      .input('CatID', sql.Int, categoryId)
      .query(`
        SELECT ProID
        FROM [dbo].[TblPro]
        WHERE CatID = @CatID AND TenantId = @tenantId AND ISNULL(isDeleted, 0) = 0
      `);
    const allowedIds = new Set(
      existing.recordset.map((r: { ProID: number }) => Number(r.ProID)),
    );

    for (const id of ids) {
      if (!allowedIds.has(id)) {
        return NextResponse.json(
          { ok: false, error: `الخدمة ${id} مش موجودة في التصنيف ده` },
          { status: 404 },
        );
      }
    }

    const transaction = new sql.Transaction(db);
    await transaction.begin();
    try {
      for (let i = 0; i < ids.length; i++) {
        await new sql.Request(transaction)
          .input('ProID', sql.Int, ids[i])
          .input('SortOrder', sql.Int, (i + 1) * 10)
          .input('tenantId', sql.UniqueIdentifier, auth.tenantId)
          .input('CatID', sql.Int, categoryId)
          .query(`
            UPDATE [dbo].[TblPro]
            SET SortOrder = @SortOrder
            WHERE ProID = @ProID AND TenantId = @tenantId AND CatID = @CatID
          `);
      }
      await transaction.commit();
    } catch (err) {
      await transaction.rollback();
      throw err;
    }

    invalidatePublicBookingServicesCache();
    return NextResponse.json({ ok: true, categoryId, serviceIds: ids });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/services/reorder] PUT error:', message);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
