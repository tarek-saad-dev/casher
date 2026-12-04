import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requireAdmin } from '@/lib/api-auth';
import { readCampaignReferralLedger } from '@/lib/referrals/campaignReferralLedger';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

export async function GET(request: NextRequest) {
  const auth = await requireAdmin();
  if (!isAuthResult(auth)) return auth;

  const params = request.nextUrl.searchParams;
  const campaign = params.get('campaign');
  const page = Number(params.get('page') ?? '1');
  if (!Number.isSafeInteger(page) || page < 1 || page > 10000 ||
      (campaign !== null && !/^[A-Z0-9_-]{1,48}$/.test(campaign))) {
    return reply({ ok: false, code: 'INVALID_FILTER' }, 400);
  }

  try {
    return reply({ ok: true, ...await readCampaignReferralLedger(auth.tenantId, campaign, page) });
  } catch {
    return reply({ ok: false, code: 'LEDGER_UNAVAILABLE' }, 503);
  }
}
