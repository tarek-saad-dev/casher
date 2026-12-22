import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requireAdmin, requirePageAccess } from '@/lib/api-auth';
import { branchNow } from '@/lib/branch';
import { branchAdminTenantScopeResponse, isActiveBranchContext, requireActiveBranchContext } from '@/lib/branch/context';
import {
  PartnersManagementFeeError,
  listPartnersManagementFeePeriods,
  previewPartnersManagementFeePeriod,
  resolvePartnersManagementFee,
  setPartnersManagementFeePeriod,
} from '@/lib/branch/partnerManagementFee';
import { getPartnersManagementFeePercent } from '@/lib/reports/monthlyFinancialEquations';

export const runtime = 'nodejs';

const FEE_PAGE_PATH = '/admin/partners';
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * GET  /api/admin/partners/fee?year=&month=&branchId=  — the fee for a report month, and the periods
 * POST /api/admin/partners/fee                          — open a fee period (dryRun supported)
 *
 * The fee is what the partner settlement deducts before the split. It is resolved from
 * `dbo.TblBranchPartnerManagementFee` and falls back to the rule the code shipped with (5%, 10% from
 * December 2026) when no period covers the date or the table is not migrated yet.
 */

function isIsoDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

function todayInBranchZone(at: Date = branchNow()): string {
  const zone = process.env.BRANCH_TIME_ZONE?.trim() || 'Africa/Cairo';
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

async function resolveBranch(auth: { tenantId: string }, rawBranchId: unknown) {
  if (rawBranchId !== undefined && rawBranchId !== null && String(rawBranchId).trim() !== '') {
    const branchId = Number(rawBranchId);
    if (!Number.isInteger(branchId) || branchId <= 0) {
      return NextResponse.json({ ok: false, error: 'معرف فرع غير صالح' }, { status: 400 });
    }
    const outOfTenant = await branchAdminTenantScopeResponse(auth, branchId);
    if (outOfTenant) return outOfTenant;
    return { branchId };
  }
  const active = await requireActiveBranchContext();
  if (!isActiveBranchContext(active)) return active;
  return { branchId: active.branchId };
}

function domainError(err: unknown): NextResponse {
  if (err instanceof PartnersManagementFeeError) {
    return NextResponse.json({ ok: false, code: err.code, error: err.message }, { status: 400 });
  }
  const message = err instanceof Error ? err.message : 'Unknown error';
  console.error('[api/admin/partners/fee] error:', message);
  return NextResponse.json({ ok: false, error: message }, { status: 500 });
}

function readNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function readString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text === '' ? null : text;
}

function isTrue(value: unknown): boolean {
  return value === true || value === 'true';
}

export async function GET(req: NextRequest) {
  try {
    const auth = await requirePageAccess(FEE_PAGE_PATH);
    if (!isAuthResult(auth)) return auth;

    const url = new URL(req.url);
    const branch = await resolveBranch(auth, url.searchParams.get('branchId'));
    if (branch instanceof NextResponse) return branch;

    const now = branchNow();
    const year = Number(url.searchParams.get('year') ?? now.getFullYear());
    const month = Number(url.searchParams.get('month') ?? now.getMonth() + 1);
    if (!Number.isInteger(year) || year < 2000 || year > 2100) {
      return NextResponse.json({ ok: false, error: 'year غير صالح' }, { status: 400 });
    }
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      return NextResponse.json({ ok: false, error: 'month غير صالح' }, { status: 400 });
    }

    const [resolution, listed] = await Promise.all([
      resolvePartnersManagementFee(branch.branchId, year, month),
      listPartnersManagementFeePeriods(branch.branchId),
    ]);

    return NextResponse.json(
      {
        ok: true,
        branchId: branch.branchId,
        year,
        month,
        feePercent: resolution.feePercent,
        source: resolution.source,
        resolvedOn: resolution.on,
        periodId: resolution.periodId,
        note: resolution.note,
        rulePercent: getPartnersManagementFeePercent(year, month),
        tableReady: listed.tableReady,
        periods: listed.periods,
        today: todayInBranchZone(now),
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (err: unknown) {
    return domainError(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAdmin();
    if (!isAuthResult(auth)) return auth;

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ ok: false, error: 'Body must be a JSON object' }, { status: 400 });
    }

    const branch = await resolveBranch(auth, body.branchId);
    if (branch instanceof NextResponse) return branch;

    const feePercent = readNumber(body.feePercent);
    const effectiveFrom = readString(body.effectiveFrom);
    const effectiveTo = readString(body.effectiveTo);
    const notes = readString(body.notes);
    const dryRun = isTrue(body.dryRun);
    const closePrevious = body.closePrevious === undefined ? true : isTrue(body.closePrevious);

    if (feePercent === null) {
      return NextResponse.json({ ok: false, error: 'feePercent is required' }, { status: 400 });
    }
    if (!effectiveFrom || !isIsoDate(effectiveFrom)) {
      return NextResponse.json({ ok: false, error: 'effectiveFrom must be a YYYY-MM-DD date' }, { status: 400 });
    }
    if (effectiveTo && !isIsoDate(effectiveTo)) {
      return NextResponse.json({ ok: false, error: 'effectiveTo must be a YYYY-MM-DD date' }, { status: 400 });
    }

    const input = {
      branchId: branch.branchId,
      feePercent,
      effectiveFrom,
      effectiveTo: effectiveTo ?? null,
      closePrevious,
      notes,
      userId: auth.userId,
    };

    if (dryRun) {
      const preview = await previewPartnersManagementFeePeriod(input);
      return NextResponse.json({
        ok: true,
        dryRun: true,
        branchId: branch.branchId,
        before: await resolvePartnersManagementFee(
          branch.branchId,
          Number(effectiveFrom.slice(0, 4)),
          Number(effectiveFrom.slice(5, 7)),
        ),
        after: { feePercent, effectiveFrom, effectiveTo: effectiveTo ?? null },
        wouldCreate: preview.wouldCreate,
        wouldClose: preview.wouldClose,
      });
    }

    const result = await setPartnersManagementFeePeriod(input);
    const after = await resolvePartnersManagementFee(
      branch.branchId,
      Number(effectiveFrom.slice(0, 4)),
      Number(effectiveFrom.slice(5, 7)),
    );

    return NextResponse.json({
      ok: true,
      dryRun: false,
      branchId: branch.branchId,
      created: result.created,
      closed: result.closed,
      after,
    });
  } catch (err: unknown) {
    return domainError(err);
  }
}
