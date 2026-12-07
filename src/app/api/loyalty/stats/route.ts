import { NextRequest, NextResponse } from 'next/server';
import { getPool, sql } from '@/lib/db';
import type { LoyaltyStats } from '@/lib/types';
import { requireTenantSession } from '@/lib/api-auth';

export const runtime = 'nodejs';

// GET /api/loyalty/stats
export async function GET(req: NextRequest) {
  const tenantSession = await requireTenantSession();
  if (tenantSession instanceof NextResponse) return tenantSession;
  try {
    const db = await getPool();

    const result = await db.request()
      .input('tenantId', sql.UniqueIdentifier, tenantSession.TenantId)
      .query(`
        WITH LoyaltyStats AS (
          SELECT 
            COUNT(*) as totalLoyaltyClients,
            ISNULL(SUM(cl.PointsBalance), 0) as totalPointsBalance,
            ISNULL(SUM(cl.LifetimeEarnedPoints), 0) as totalLifetimeEarned,
            ISNULL(SUM(cl.LifetimeAdjustedPoints), 0) as totalLifetimeAdjusted,
            ISNULL(SUM(cl.TotalVisits), 0) as totalVisits,
            ISNULL(SUM(cl.TotalSpend), 0) as totalSpend
          FROM [dbo].[TblClientLoyalty] cl
          INNER JOIN [dbo].[TblClient] c ON c.ClientID = cl.ClientID
          WHERE cl.IsActive = 1 AND c.TenantId = @tenantId
        ),
        TierCounts AS (
          SELECT 
            lt.TierCode,
            COUNT(*) as count
          FROM [dbo].[TblClientLoyalty] cl
          INNER JOIN [dbo].[TblLoyaltyTier] lt ON lt.TierID = cl.TierID
          INNER JOIN [dbo].[TblClient] c ON c.ClientID = cl.ClientID
          WHERE cl.IsActive = 1 AND c.TenantId = @tenantId
          GROUP BY lt.TierCode
        ),
        TodayStats AS (
          SELECT 
            ISNULL(SUM(CASE WHEN l.MovementType = 'EARN_SALE' THEN l.PointsDelta ELSE 0 END), 0) as todayEarnedPoints,
            ISNULL(SUM(CASE WHEN l.MovementType IN ('ADJUST_ADD', 'ADJUST_SUBTRACT') THEN l.PointsDelta ELSE 0 END), 0) as todayManualAdjustments,
            ISNULL(SUM(CASE WHEN l.MovementType = 'REVERSAL' THEN l.PointsDelta ELSE 0 END), 0) as todayReversedPoints
          FROM [dbo].[TblLoyaltyPointLedger] l
          INNER JOIN [dbo].[TblClientLoyalty] cl ON cl.ClientLoyaltyID = l.ClientLoyaltyID AND cl.ClientID = l.ClientID
          INNER JOIN [dbo].[TblClient] c ON c.ClientID = cl.ClientID
          WHERE c.TenantId = @tenantId
            AND l.CreatedAt >= CONVERT(date, GETDATE())
            AND l.CreatedAt < DATEADD(day, 1, CONVERT(date, GETDATE()))
        )
        SELECT 
          ls.totalLoyaltyClients,
          ls.totalPointsBalance,
          ls.totalLifetimeEarned,
          ls.totalLifetimeAdjusted,
          ls.totalVisits,
          ls.totalSpend,
          ISNULL((SELECT count FROM TierCounts WHERE TierCode = 'BRONZE'), 0) as bronzeCount,
          ISNULL((SELECT count FROM TierCounts WHERE TierCode = 'SILVER'), 0) as silverCount,
          ISNULL((SELECT count FROM TierCounts WHERE TierCode = 'GOLD'), 0) as goldCount,
          ISNULL((SELECT count FROM TierCounts WHERE TierCode = 'VIP'), 0) as vipCount,
          ts.todayEarnedPoints,
          ts.todayManualAdjustments,
          ts.todayReversedPoints
        FROM LoyaltyStats ls
        CROSS JOIN TodayStats ts
      `);

    const stats: LoyaltyStats = result.recordset[0] || {
      totalLoyaltyClients: 0,
      totalPointsBalance: 0,
      totalLifetimeEarned: 0,
      totalLifetimeAdjusted: 0,
      totalVisits: 0,
      totalSpend: 0,
      bronzeCount: 0,
      silverCount: 0,
      goldCount: 0,
      vipCount: 0,
      todayEarnedPoints: 0,
      todayManualAdjustments: 0,
      todayReversedPoints: 0
    };

    return NextResponse.json(stats);

  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/loyalty/stats] GET error:', message);
    return NextResponse.json(
      { error: 'فشل في جلب إحصائيات الولاء' },
      { status: 500 }
    );
  }
}
