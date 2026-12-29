// GET /api/admin/commerce/report?days=7|30|90   CUT STORE report (read only)
import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requireAdmin } from '@/lib/api-auth';
import { parseReportDays, storeReport } from '@/lib/commerce/report.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const json = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(req: NextRequest) {
  const auth = await requireAdmin();
  if (!isAuthResult(auth)) return auth;
  try {
    return json({ ok: true, report: await storeReport(auth.tenantId, parseReportDays(req.nextUrl.searchParams.get('days'))) });
  } catch (e) {
    console.error('[admin/commerce report GET]', e instanceof Error ? e.message : e);
    return json({ ok: false, error: 'مقدرناش نطلع التقرير' }, 500);
  }
}
