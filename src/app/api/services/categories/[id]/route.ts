import { NextResponse, NextRequest } from 'next/server';
import { getPool, sql } from '@/lib/db';
import { ensureTblCatSortOrderColumn } from '@/lib/migrations/ensureCategorySortOrder';
import { ensureTblCatIsActiveColumn } from '@/lib/migrations/ensureCategoryIsActive';
import { authenticate, isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { findCategoryReferences, categoryInUseMessage } from '@/lib/categories/categoryDeleteGuard';

export const runtime = 'nodejs';

// PUT /api/services/categories/[id] — update a category (name, sortOrder and/or IsActive)
// IsActive = false hides the category and its services from the public catalogue
// without deleting anything — this is the alternative to deleting a category.
export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await authenticate();
  if (!isAuthResult(auth)) return auth;

  try {
    const { id } = await params;
    const categoryId = parseInt(id);

    if (isNaN(categoryId)) {
      return NextResponse.json({ error: 'معرف الفئة غير صالح' }, { status: 400 });
    }

    const body = await req.json();
    const { CatName, SortOrder, IsActive } = body;

    if (CatName !== undefined && (!CatName || !String(CatName).trim())) {
      return NextResponse.json({ error: 'اسم الفئة مطلوب' }, { status: 400 });
    }

    if (IsActive !== undefined && typeof IsActive !== 'boolean') {
      return NextResponse.json({ error: 'IsActive يجب أن يكون true أو false' }, { status: 400 });
    }

    const db = await getPool();
    const hasSortOrder = await ensureTblCatSortOrderColumn(db);
    const hasIsActive = await ensureTblCatIsActiveColumn(db);

    if (IsActive !== undefined && !hasIsActive) {
      return NextResponse.json({ error: 'عمود IsActive غير متوفر' }, { status: 503 });
    }

    const sets: string[] = [];
    const request = db.request()
      .input('CatID', categoryId)
      .input('tenantId', sql.UniqueIdentifier, auth.tenantId);

    if (CatName !== undefined) {
      sets.push('CatName = @CatName');
      request.input('CatName', String(CatName).trim());
    }

    if (SortOrder !== undefined && hasSortOrder) {
      if (typeof SortOrder !== 'number' || !Number.isFinite(SortOrder)) {
        return NextResponse.json({ error: 'SortOrder غير صالح' }, { status: 400 });
      }
      sets.push('SortOrder = @SortOrder');
      request.input('SortOrder', Math.trunc(SortOrder));
    }

    if (IsActive !== undefined && hasIsActive) {
      sets.push('IsActive = @IsActive');
      request.input('IsActive', sql.Bit, IsActive ? 1 : 0);
    }

    if (sets.length === 0) {
      return NextResponse.json({ error: 'لا توجد حقول للتحديث' }, { status: 400 });
    }

    const outputCols = [
      'INSERTED.CatID',
      'INSERTED.CatName',
      ...(hasSortOrder ? ['INSERTED.SortOrder'] : []),
      ...(hasIsActive ? ['INSERTED.IsActive'] : []),
    ].join(', ');

    const result = await request.query(`
      UPDATE [dbo].[TblCat]
      SET ${sets.join(', ')}
      OUTPUT ${outputCols}
      WHERE CatID = @CatID AND TenantId = @tenantId;
    `);

    if (result.recordset.length === 0) {
      return NextResponse.json({ error: 'الفئة غير موجودة' }, { status: 404 });
    }

    const updatedCategory = result.recordset[0];

    const serviceCountResult = await db
      .request()
      .input('CatID', categoryId)
      .input('tenantId', sql.UniqueIdentifier, auth.tenantId)
      .query(`
        SELECT COUNT(*) AS ServiceCount
        FROM [dbo].[TblPro]
        WHERE CatID = @CatID AND TenantId = @tenantId AND isDeleted = 0
      `);

    return NextResponse.json({
      CatID: updatedCategory.CatID,
      CatName: updatedCategory.CatName,
      SortOrder: hasSortOrder ? Number(updatedCategory.SortOrder) || 0 : 0,
      IsActive: hasIsActive ? Number(updatedCategory.IsActive) !== 0 : true,
      ServiceCount: serviceCountResult.recordset[0].ServiceCount,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/services/categories/[id]] PUT error:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// DELETE /api/services/categories/[id] — delete an EMPTY category only.
// Never modifies or deletes linked rows (services/products, employees, invoices, any FK).
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requirePageAccess('/admin/services');
  if (!isAuthResult(auth)) return auth;

  try {
    const { id } = await params;
    const categoryId = parseInt(id);

    if (isNaN(categoryId)) {
      return NextResponse.json({ error: 'معرف الفئة غير صالح' }, { status: 400 });
    }

    const db = await getPool();

    const categoryResult = await db
      .request()
      .input('CatID', categoryId)
      .input('tenantId', sql.UniqueIdentifier, auth.tenantId)
      .query(`SELECT CatID FROM [dbo].[TblCat] WHERE CatID = @CatID AND TenantId = @tenantId`);

    if (categoryResult.recordset.length === 0) {
      return NextResponse.json({ error: 'الفئة غير موجودة' }, { status: 404 });
    }

    // Default isolation on purpose: no range locks on large referencing tables (POS keeps working).
    // A reference created after the check still fails the DELETE on its FK and is reported as 409.
    const transaction = new sql.Transaction(db);
    await transaction.begin();
    try {
      const references = await findCategoryReferences(() => new sql.Request(transaction), categoryId, auth.tenantId);
      if (references.length > 0) {
        await transaction.rollback();
        return NextResponse.json(
          { error: categoryInUseMessage(references), code: 'CATEGORY_IN_USE', references },
          { status: 409 },
        );
      }
      const deleted = await new sql.Request(transaction)
        .input('CatID', sql.Int, categoryId)
        .input('tenantId', sql.UniqueIdentifier, auth.tenantId)
        .query(`DELETE FROM [dbo].[TblCat] WHERE CatID = @CatID AND TenantId = @tenantId;`);
      if ((deleted.rowsAffected[0] ?? 0) !== 1) throw new Error('Unexpected delete row count');
      await transaction.commit();
    } catch (err) {
      try { await transaction.rollback(); } catch { /* already rolled back */ }
      throw err;
    }

    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/services/categories/[id]] DELETE error:', message);
    // A FK violation means something still references the category: report it, never force it.
    if (/REFERENCE constraint|FOREIGN KEY/i.test(message)) {
      return NextResponse.json({ error: 'التصنيف ده مربوط ببيانات تانية، ومش هينفع يتمسح. انقل العناصر المربوطة بيه الأول.', code: 'CATEGORY_IN_USE' }, { status: 409 });
    }
    return NextResponse.json({ error: 'حصل خطأ أثناء حذف التصنيف' }, { status: 500 });
  }
}
import { NextResponse, NextRequest } from 'next/server';
import { getPool, sql } from '@/lib/db';
import { ensureTblCatSortOrderColumn } from '@/lib/migrations/ensureCategorySortOrder';
import { authenticate, isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { findCategoryReferences, categoryInUseMessage } from '@/lib/categories/categoryDeleteGuard';

export const runtime = 'nodejs';

// PUT /api/services/categories/[id] — update a category (name and/or sortOrder)
export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await authenticate();
  if (!isAuthResult(auth)) return auth;

  try {
    const { id } = await params;
    const categoryId = parseInt(id);

    if (isNaN(categoryId)) {
      return NextResponse.json({ error: 'معرف الفئة غير صالح' }, { status: 400 });
    }

    const body = await req.json();
    const { CatName, SortOrder } = body;

    if (CatName !== undefined && (!CatName || !String(CatName).trim())) {
      return NextResponse.json({ error: 'اسم الفئة مطلوب' }, { status: 400 });
    }

    const db = await getPool();
    const hasSortOrder = await ensureTblCatSortOrderColumn(db);

    const sets: string[] = [];
    const request = db.request()
      .input('CatID', categoryId)
      .input('tenantId', sql.UniqueIdentifier, auth.tenantId);

    if (CatName !== undefined) {
      sets.push('CatName = @CatName');
      request.input('CatName', String(CatName).trim());
    }

    if (SortOrder !== undefined && hasSortOrder) {
      if (typeof SortOrder !== 'number' || !Number.isFinite(SortOrder)) {
        return NextResponse.json({ error: 'SortOrder غير صالح' }, { status: 400 });
      }
      sets.push('SortOrder = @SortOrder');
      request.input('SortOrder', Math.trunc(SortOrder));
    }

    if (sets.length === 0) {
      return NextResponse.json({ error: 'لا توجد حقول للتحديث' }, { status: 400 });
    }

    const outputCols = hasSortOrder
      ? 'INSERTED.CatID, INSERTED.CatName, INSERTED.SortOrder'
      : 'INSERTED.CatID, INSERTED.CatName';

    const result = await request.query(`
      UPDATE [dbo].[TblCat]
      SET ${sets.join(', ')}
      OUTPUT ${outputCols}
      WHERE CatID = @CatID AND TenantId = @tenantId;
    `);

    if (result.recordset.length === 0) {
      return NextResponse.json({ error: 'الفئة غير موجودة' }, { status: 404 });
    }

    const updatedCategory = result.recordset[0];

    const serviceCountResult = await db
      .request()
      .input('CatID', categoryId)
      .input('tenantId', sql.UniqueIdentifier, auth.tenantId)
      .query(`
        SELECT COUNT(*) AS ServiceCount
        FROM [dbo].[TblPro]
        WHERE CatID = @CatID AND TenantId = @tenantId AND isDeleted = 0
      `);

    return NextResponse.json({
      CatID: updatedCategory.CatID,
      CatName: updatedCategory.CatName,
      SortOrder: hasSortOrder ? Number(updatedCategory.SortOrder) || 0 : 0,
      ServiceCount: serviceCountResult.recordset[0].ServiceCount,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/services/categories/[id]] PUT error:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// DELETE /api/services/categories/[id] — delete an EMPTY category only.
// Never modifies or deletes linked rows (services/products, employees, invoices, any FK).
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requirePageAccess('/admin/services');
  if (!isAuthResult(auth)) return auth;

  try {
    const { id } = await params;
    const categoryId = parseInt(id);

    if (isNaN(categoryId)) {
      return NextResponse.json({ error: 'معرف الفئة غير صالح' }, { status: 400 });
    }

    const db = await getPool();

    const categoryResult = await db
      .request()
      .input('CatID', categoryId)
      .input('tenantId', sql.UniqueIdentifier, auth.tenantId)
      .query(`SELECT CatID FROM [dbo].[TblCat] WHERE CatID = @CatID AND TenantId = @tenantId`);

    if (categoryResult.recordset.length === 0) {
      return NextResponse.json({ error: 'الفئة غير موجودة' }, { status: 404 });
    }

    // Default isolation on purpose: no range locks on large referencing tables (POS keeps working).
    // A reference created after the check still fails the DELETE on its FK and is reported as 409.
    const transaction = new sql.Transaction(db);
    await transaction.begin();
    try {
      const references = await findCategoryReferences(() => new sql.Request(transaction), categoryId, auth.tenantId);
      if (references.length > 0) {
        await transaction.rollback();
        return NextResponse.json(
          { error: categoryInUseMessage(references), code: 'CATEGORY_IN_USE', references },
          { status: 409 },
        );
      }
      const deleted = await new sql.Request(transaction)
        .input('CatID', sql.Int, categoryId)
        .input('tenantId', sql.UniqueIdentifier, auth.tenantId)
        .query(`DELETE FROM [dbo].[TblCat] WHERE CatID = @CatID AND TenantId = @tenantId;`);
      if ((deleted.rowsAffected[0] ?? 0) !== 1) throw new Error('Unexpected delete row count');
      await transaction.commit();
    } catch (err) {
      try { await transaction.rollback(); } catch { /* already rolled back */ }
      throw err;
    }

    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/services/categories/[id]] DELETE error:', message);
    // A FK violation means something still references the category: report it, never force it.
    if (/REFERENCE constraint|FOREIGN KEY/i.test(message)) {
      return NextResponse.json({ error: 'التصنيف ده مربوط ببيانات تانية، ومش هينفع يتمسح. انقل العناصر المربوطة بيه الأول.', code: 'CATEGORY_IN_USE' }, { status: 409 });
    }
    return NextResponse.json({ error: 'حصل خطأ أثناء حذف التصنيف' }, { status: 500 });
  }
}
