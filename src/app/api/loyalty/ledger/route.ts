import { NextRequest, NextResponse } from 'next/server';
import { getPool, sql } from '@/lib/db';
import type { LoyaltyLedgerWithClient } from '@/lib/types';
import { requireTenantSession } from '@/lib/api-auth';

export const runtime = 'nodejs';

// GET /api/loyalty/ledger
// Query params:
//   - search: search by client name or phone
//   - movementType: filter by movement type
//   - dateFrom: filter from date (ISO format)
//   - dateTo: filter to date (ISO format)
//   - page: page number (default 1)
//   - limit: items per page (default 20)
export async function GET(req: NextRequest) {
  const tenantSession = await requireTenantSession();
  if (tenantSession instanceof NextResponse) return tenantSession;
  try {
    const { searchParams } = new URL(req.url);
    const search = (searchParams.get('search') || '').trim();
    const movementType = searchParams.get('movementType') || '';
    const dateFrom = searchParams.get('dateFrom') || '';
    const dateTo = searchParams.get('dateTo') || '';
    const pageRaw = searchParams.get('page') ?? '1';
    const limitRaw = searchParams.get('limit') ?? '20';
    const page = Number(pageRaw);
    const limit = Math.min(100, Number(limitRaw));
    const offset = (page - 1) * limit;
    const validDate = (value: string) => {
      if (!value) return true;
      if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) return false;
      const day = new Date(value.slice(0, 10) + 'T00:00:00Z');
      const parsed = new Date(value);
      return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value.slice(0, 10) &&
        Number.isFinite(parsed.getTime()) && parsed.getUTCFullYear() >= 1753 && parsed.getUTCFullYear() <= 9999;
    };
    if (search.length > 198 || !/^\d+$/.test(pageRaw) || !/^\d+$/.test(limitRaw) ||
        !Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(Number(limitRaw)) || limit < 1 ||
        offset > 2147483647 || !validDate(dateFrom) || !validDate(dateTo) ||
        (dateFrom && dateTo && new Date(dateFrom) > new Date(dateTo)) ||
        (movementType && !['EARN_SALE', 'ADJUST_ADD', 'ADJUST_SUBTRACT', 'REVERSAL', 'REDEEM'].includes(movementType))) {
      return NextResponse.json({ error: 'فلاتر سجل الولاء غير صالحة' }, { status: 400 });
    }

    const db = await getPool();

    // Ownership follows the loyalty account's parent customer; never trust a query-string tenant.
    const whereConditions: string[] = ['c.TenantId = @tenantId'];
    if (search) whereConditions.push("(c.[Name] LIKE @searchLike ESCAPE N'~' OR c.Mobile LIKE @searchLike ESCAPE N'~')");
    if (movementType) whereConditions.push('l.MovementType = @movementType');
    if (dateFrom) whereConditions.push('l.CreatedAt >= @dateFrom');
    if (dateTo) whereConditions.push('l.CreatedAt <= @dateTo');

    const whereClause = `WHERE ${whereConditions.join(' AND ')}`;
    const bind = (request: ReturnType<typeof db.request>) => {
      request.input('tenantId', sql.UniqueIdentifier, tenantSession.TenantId);
      if (search) request.input('searchLike', sql.NVarChar(400), '%' + search.replace(/[~%_\[]/g, '~$&') + '%');
      if (movementType) request.input('movementType', sql.NVarChar(50), movementType);
      if (dateFrom) request.input('dateFrom', sql.DateTime, new Date(dateFrom));
      if (dateTo) request.input('dateTo', sql.DateTime, new Date(dateTo));
      return request;
    };

    // Get total count
    const countQuery = `
      SELECT COUNT(*) as total
      FROM [dbo].[TblLoyaltyPointLedger] l
      INNER JOIN [dbo].[TblClientLoyalty] cl ON cl.ClientLoyaltyID = l.ClientLoyaltyID
      INNER JOIN [dbo].[TblClient] c ON c.ClientID = cl.ClientID AND c.ClientID = l.ClientID
      ${whereClause}
    `;
    
    const countRequest = bind(db.request());
    
    const countResult = await countRequest.query(countQuery);
    const totalCount = countResult.recordset[0]?.total || 0;

    // Get ledger entries with client info
    const query = `
      SELECT 
        l.LedgerID,
        c.ClientID,
        c.[Name] as ClientName,
        c.Mobile as Phone,
        l.ClientLoyaltyID,
        l.MovementType,
        l.PointsDelta,
        l.PointsBefore,
        l.PointsAfter,
        l.SourceInvID,
        l.SourceInvType,
        l.InvoiceAmount,
        l.MultiplierApplied,
        l.ShiftMoveID,
        l.UserID,
        l.Notes,
        l.IdempotencyKey,
        l.CreatedAt
      FROM [dbo].[TblLoyaltyPointLedger] l
      INNER JOIN [dbo].[TblClientLoyalty] cl ON cl.ClientLoyaltyID = l.ClientLoyaltyID
      INNER JOIN [dbo].[TblClient] c ON c.ClientID = cl.ClientID AND c.ClientID = l.ClientID
      ${whereClause}
      ORDER BY l.CreatedAt DESC, l.LedgerID DESC
      OFFSET @offset ROWS
      FETCH NEXT @limit ROWS ONLY
    `;

    const request = bind(db.request()).input('offset', sql.Int, offset).input('limit', sql.Int, limit);

    const result = await request.query(query);
    
    const ledger: LoyaltyLedgerWithClient[] = result.recordset.map(row => ({
      ...row,
      CreatedAt: new Date(row.CreatedAt).toISOString()
    }));

    return NextResponse.json({
      ledger,
      pagination: {
        page,
        limit,
        totalCount,
        totalPages: Math.ceil(totalCount / limit)
      }
    });

  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/loyalty/ledger] GET error:', message);
    return NextResponse.json(
      { error: 'فشل في جلب سجل الحركات العام' },
      { status: 500 }
    );
  }
}
