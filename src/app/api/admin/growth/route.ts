import { NextRequest, NextResponse } from 'next/server';
import { requirePageAccess, isAuthResult } from '@/lib/api-auth';
import { requireBranchReportAccess, isActiveBranchContext } from '@/lib/branch/context';
import { getPool, sql } from '@/lib/db';
import { appointmentWindow, parseGrowthWindow, summarizeBookingGrowth, type GrowthRow } from '@/lib/growth/bookingGrowth';

import { BOOKING_GROWTH_SQL } from '@/lib/growth/bookingGrowthSql';
import { previousAppointmentMonth, MARKETING_SCHEMA_READY_SQL, MONTHLY_MARKETING_SQL, summarizeMonthlyMarketing } from '@/lib/growth/monthlyMarketingGrowth';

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
    const pool = await getPool();
    const result = await pool.request()
      .input('tenant', sql.UniqueIdentifier, auth.tenantId)
      .input('branch', sql.Int, branch.branchId)
      .input('from', sql.Date, period.from)
      .input('end', sql.Date, period.endExclusive)
      .query(BOOKING_GROWTH_SQL);
    const summary = summarizeBookingGrowth(result.recordset as GrowthRow[]);
    // Optional reporting cannot break the operational report. No column read if off
    // or not installed, and no synthetic zero in either unavailable state.
    const month = previousAppointmentMonth(new Date(), branch.timeZone);
    let marketing: object = { status: 'disabled', period: month };
    if (process.env.GROWTH_MARKETING_REPORT_ENABLED === 'true') {
      marketing = { status: 'unavailable', period: month };
      try {
        const ready = await pool.request().query(MARKETING_SCHEMA_READY_SQL);
        if (Number(ready.recordset[0]?.ok) === 1) {
          const monthly = await pool.request()
            .input('tenant', sql.UniqueIdentifier, auth.tenantId)
            .input('branch', sql.Int, branch.branchId)
            .input('from', sql.Date, month.from)
            .input('end', sql.Date, month.endExclusive)
            .query(MONTHLY_MARKETING_SQL);
          marketing = { status: 'available', period: month, ...summarizeMonthlyMarketing(monthly.recordset) };
        }
      } catch {
        // No raw metadata, error text or false empty result.
      }
    }
    return reply({ ok: true, marketing, branch: { id: branch.branchId, code: branch.branchCode, name: branch.branchName }, period, ...summary,
      generatedAt: new Date().toISOString(),
      externalSources: { searchConsole: 'not_connected', ga4: 'not_connected', bing: 'not_connected', businessProfile: 'not_connected' },
    });
  } catch {
    return reply({ ok: false, code: 'GROWTH_UNAVAILABLE' }, 503);
  }
}
