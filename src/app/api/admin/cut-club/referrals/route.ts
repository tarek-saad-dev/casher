import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requireAdmin } from '@/lib/api-auth';
import { readCampaignReferralLedger, type CampaignReferralStatus } from '@/lib/referrals/campaignReferralLedger';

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
  const status = params.get('status');
  const invoice = params.get('invoiceId');
  const invoiceId = invoice === null ? null : Number(invoice);
  if ((status !== null && !['PENDING', 'CONFIRMED', 'REJECTED', 'VOIDED'].includes(status)) ||
      (invoice !== null && (!/^[0-9]{1,10}$/.test(invoice) || invoiceId === null || !Number.isSafeInteger(invoiceId) || invoiceId < 1 || invoiceId > 2147483647)) ||
      !Number.isSafeInteger(page) || page < 1 || page > 10000 ||
      (campaign !== null && !/^[A-Z0-9_-]{1,48}$/.test(campaign))) {
    return reply({ ok: false, code: 'INVALID_FILTER' }, 400);
  }

  try {
    return reply({ ok: true, ...await readCampaignReferralLedger(auth.tenantId, campaign, page, status as CampaignReferralStatus | null, invoiceId) });
  } catch {
    return reply({ ok: false, code: 'LEDGER_UNAVAILABLE' }, 503);
  }
}
