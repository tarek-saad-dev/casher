import { NextRequest, NextResponse } from 'next/server';
import { requirePageAccess, isAuthResult } from '@/lib/api-auth';
import { requireBranchReportAccess, isActiveBranchContext } from '@/lib/branch/context';
import { getPool, sql } from '@/lib/db';
import { appointmentWindow, parseGrowthWindow, summarizeBookingGrowth, type GrowthRow } from '@/lib/growth/bookingGrowth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' };
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers });
const protectedResponse = (response: NextResponse) => {
  for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
  return response;
};
export async function GET(req: NextRequest) {
  try {
    const auth = await requirePageAccess('/admin/growth');
    if (!isAuthResult(auth)) return protectedResponse(auth);
    const branch = await requireBranchReportAccess();
    if (!isActiveBranchContext(branch)) return protectedResponse(branch);
    if (!branch.canViewReports || branch.userId !== auth.userId || branch.branchId !== auth.activeBranchId || !branch.tenantId || branch.tenantId.toLowerCase() !== auth.tenantId.toLowerCase()) {
      return reply({ ok: false, code: 'SCOPE_DENIED' }, 403);
    }
    const params = new URL(req.url).searchParams;
    if ([...params.keys()].some(key => key !== 'days') || params.getAll('days').length > 1) return reply({ ok: false, code: 'INVALID_FILTER' }, 400);
    const days = parseGrowthWindow(params.get('days'));
    if (!days) return reply({ ok: false, code: 'INVALID_WINDOW' }, 400);
    const period = appointmentWindow(days, new Date(), branch.timeZone);
    const result = await (await getPool()).request()
      .input('tenant', sql.UniqueIdentifier, auth.tenantId)
      .input('branch', sql.Int, branch.branchId)
      .input('from', sql.Date, period.from)
      .input('end', sql.Date, period.endExclusive)
      .query(`
        WITH Scoped AS (
          SELECT
            CASE WHEN LOWER(LTRIM(RTRIM(b.Source))) IN (N'online',N'website',N'whatsapp',N'phone',N'walk_in',N'admin',N'operations')
              THEN LOWER(LTRIM(RTRIM(b.Source))) ELSE N'other' END AS source,
            CASE WHEN LOWER(LTRIM(RTRIM(b.Status))) IN (N'confirmed',N'pending',N'arrived',N'queued',N'in_service',N'in_progress',N'rescheduled',N'cancelled',N'canceled',N'completed',N'done',N'no_show',N'noshow',N'expired')
              THEN LOWER(LTRIM(RTRIM(b.Status))) ELSE N'unknown' END AS status,
            CASE WHEN b.ConvertedInvID > 0 AND NULLIF(LTRIM(RTRIM(b.ConvertedInvType)),N'') IS NOT NULL THEN 1 ELSE 0 END AS linked
          FROM dbo.Bookings b
          WHERE b.BranchID = @branch AND b.BookingDate >= @from AND b.BookingDate < @end
            AND EXISTS (SELECT 1 FROM dbo.Location l WHERE l.TenantId = @tenant AND l.LegacyBranchId = b.BranchID)
        )
        SELECT source, status, COUNT_BIG(*) AS count, SUM(CONVERT(bigint,linked)) AS linked
        FROM Scoped GROUP BY source, status;
      `);
    const summary = summarizeBookingGrowth(result.recordset as GrowthRow[]);
    return reply({ ok: true, branch: { code: branch.branchCode, name: branch.branchName }, period, ...summary,
      generatedAt: new Date().toISOString(),
      externalSources: { searchConsole: 'not_connected', ga4: 'not_connected', bing: 'not_connected', businessProfile: 'not_connected' },
    });
  } catch {
    return reply({ ok: false, code: 'GROWTH_UNAVAILABLE' }, 503);
  }
}
