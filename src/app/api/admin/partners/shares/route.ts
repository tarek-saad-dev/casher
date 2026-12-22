import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requireAdmin, requirePageAccess } from '@/lib/api-auth';
import { branchNow } from '@/lib/branch';
import {
  branchAdminTenantScopeResponse,
  isActiveBranchContext,
  requireActiveBranchContext,
} from '@/lib/branch/context';
import {
  PartnerShareConfigError,
  createBranchPartnerSharePeriod,
  endBranchPartnerSharePeriod,
  getBranchPartnerSharePeriod,
  readEffectiveBranchPartnerShares,
  updateBranchPartnerSharePeriod,
  validatePartnerShareCreate,
  type BranchPartnerShareRecord,
} from '@/lib/branch/partnerShares';

export const runtime = 'nodejs';

const SHARES_PAGE_PATH = '/admin/partners';
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SHARE_SUM_TOLERANCE = 0.0001;

/**
 * GET  /api/admin/partners/shares?branchId=&on=YYYY-MM-DD  — effective share rows for a date
 * POST /api/admin/partners/shares                          — open a new share period
 * PATCH /api/admin/partners/shares                         — change a period (percent, name, end date)
 * DELETE /api/admin/partners/shares                        — end a period on a date
 *
 * Every write accepts `dryRun: true`, which runs the same validation and returns the before/after
 * pair without touching a row. That is how the bridge proves a write against production before the
 * owner approves the real one.
 *
 * The branch comes from the request when given, otherwise from the caller's active branch. The
 * agent bridge strips any branch parameter and mints the session for the branch named in the call
 * envelope, so over the bridge the envelope is what selects the branch.
 */

type BranchResolution = { readonly branchId: number } | NextResponse;

function isIsoDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

function todayInBranchZone(at: Date = branchNow()): string {
  const zone = process.env.BRANCH_TIME_ZONE?.trim() || 'Africa/Cairo';
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(at);
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

function dayAfter(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  return next.toISOString().slice(0, 10);
}

async function resolveBranch(
  auth: { tenantId: string },
  rawBranchId: unknown,
): Promise<BranchResolution> {
  if (rawBranchId !== undefined && rawBranchId !== null && String(rawBranchId).trim() !== '') {
    const branchId = Number(rawBranchId);
    if (!Number.isInteger(branchId) || branchId <= 0) {
      return NextResponse.json({ error: 'معرف فرع غير صالح' }, { status: 400 });
    }
    const outOfTenant = await branchAdminTenantScopeResponse(auth, branchId);
    if (outOfTenant) return outOfTenant;
    return { branchId };
  }
  const active = await requireActiveBranchContext();
  if (!isActiveBranchContext(active)) return active;
  return { branchId: active.branchId };
}

type ShareView = {
  branchPartnerShareId: number;
  partnerCode: string;
  partnerName: string;
  sharePercent: number;
  effectiveFrom: string;
  effectiveTo: string | null;
  isActive: boolean;
  partnerUserId: number | null;
  notes: string | null;
};

function toView(row: BranchPartnerShareRecord): ShareView {
  return {
    branchPartnerShareId: row.branchPartnerShareId,
    partnerCode: row.partnerCode,
    partnerName: row.partnerName,
    sharePercent: row.sharePercent,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    isActive: row.isActive,
    partnerUserId: row.partnerUserId,
    notes: row.notes,
  };
}

type ShareSetView = {
  readonly on: string;
  readonly shares: readonly ShareView[];
  readonly total: number;
  readonly valid: boolean;
  readonly code: string | null;
  readonly message: string | null;
};

function setView(
  on: string,
  shares: readonly ShareView[],
  code: string | null = null,
  message: string | null = null,
): ShareSetView {
  const total = shares.reduce((sum, row) => sum + row.sharePercent, 0);
  const rounded = Math.round(total * 1e6) / 1e6;
  if (code) return { on, shares, total: rounded, valid: false, code, message };
  if (shares.length === 0) {
    return {
      on,
      shares,
      total: rounded,
      valid: false,
      code: 'PARTNER_SHARE_MISSING',
      message: `لا توجد نسب شركاء مفعّلة لهذا الفرع في تاريخ ${on}`,
    };
  }
  if (Math.abs(total - 100) > SHARE_SUM_TOLERANCE) {
    return {
      on,
      shares,
      total: rounded,
      valid: false,
      code: 'PARTNER_SHARE_TOTAL_INVALID',
      message: `مجموع نسب الشركاء يجب أن يساوي 100% (الحالي ${total.toFixed(6)}%)`,
    };
  }
  return { on, shares, total: rounded, valid: true, code: null, message: null };
}

async function currentSet(branchId: number, on: string): Promise<ShareSetView> {
  const set = await readEffectiveBranchPartnerShares(branchId, on);
  return setView(on, set.shares.map(toView), set.code, set.message);
}

function appliesOn(row: { effectiveFrom: string; effectiveTo: string | null }, on: string): boolean {
  return row.effectiveFrom <= on && (row.effectiveTo === null || row.effectiveTo >= on);
}

function badRequest(message: string, code = 'INVALID_INPUT'): NextResponse {
  return NextResponse.json({ ok: false, code, error: message }, { status: 400 });
}

function domainError(err: unknown): NextResponse {
  if (err instanceof PartnerShareConfigError) {
    const status = err.code === 'PARTNER_SHARE_NOT_FOUND' ? 404 : 400;
    return NextResponse.json({ ok: false, code: err.code, error: err.message }, { status });
  }
  const message = err instanceof Error ? err.message : 'Unknown error';
  console.error('[api/admin/partners/shares] error:', message);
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

function isDryRun(value: unknown): boolean {
  return value === true || value === 'true';
}

export async function GET(req: NextRequest) {
  try {
    const auth = await requirePageAccess(SHARES_PAGE_PATH);
    if (!isAuthResult(auth)) return auth;

    const url = new URL(req.url);
    const branch = await resolveBranch(auth, url.searchParams.get('branchId'));
    if (branch instanceof NextResponse) return branch;

    const on = readString(url.searchParams.get('on')) ?? todayInBranchZone();
    if (!isIsoDate(on)) return badRequest('on must be a YYYY-MM-DD date');

    const set = await currentSet(branch.branchId, on);
    return NextResponse.json(
      {
        ok: true,
        branchId: branch.branchId,
        on: set.on,
        total: set.total,
        valid: set.valid,
        code: set.code,
        message: set.message,
        partners: set.shares,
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
    if (!body || typeof body !== 'object') return badRequest('Body must be a JSON object');

    const branch = await resolveBranch(auth, body.branchId);
    if (branch instanceof NextResponse) return branch;

    const partnerCode = readString(body.partnerCode);
    const partnerName = readString(body.partnerName);
    const sharePercent = readNumber(body.sharePercent);
    const effectiveFrom = readString(body.effectiveFrom);
    const effectiveTo = readString(body.effectiveTo);
    const partnerUserId = readNumber(body.partnerUserId);
    const notes = readString(body.notes);
    const dryRun = isDryRun(body.dryRun);
    const acknowledgeInvalidTotal = isDryRun(body.acknowledgeInvalidTotal);

    if (!partnerCode) return badRequest('partnerCode is required');
    if (!partnerName) return badRequest('partnerName is required');
    if (sharePercent === null) return badRequest('sharePercent is required');
    if (!effectiveFrom || !isIsoDate(effectiveFrom)) {
      return badRequest('effectiveFrom must be a YYYY-MM-DD date');
    }
    if (effectiveTo && !isIsoDate(effectiveTo)) {
      return badRequest('effectiveTo must be a YYYY-MM-DD date');
    }
    if (partnerUserId !== null && (!Number.isInteger(partnerUserId) || partnerUserId <= 0)) {
      return badRequest('partnerUserId must be a positive integer');
    }

    const input = {
      branchId: branch.branchId,
      partnerCode,
      partnerName,
      sharePercent,
      effectiveFrom,
      effectiveTo: effectiveTo ?? null,
      partnerUserId: partnerUserId === null ? null : Math.trunc(partnerUserId),
      createdByUserId: auth.userId,
      notes,
    };

    // Same validation the write runs, so a dry run cannot pass where the write would fail.
    await validatePartnerShareCreate(input);

    const before = await currentSet(branch.branchId, effectiveFrom);
    const projectedRow: ShareView = {
      branchPartnerShareId: 0,
      partnerCode,
      partnerName,
      sharePercent,
      effectiveFrom,
      effectiveTo: effectiveTo ?? null,
      isActive: true,
      partnerUserId: input.partnerUserId,
      notes,
    };
    const projectedShares = appliesOn(projectedRow, effectiveFrom)
      ? [...before.shares, projectedRow].sort((a, b) => a.partnerCode.localeCompare(b.partnerCode))
      : [...before.shares];
    const projected = setView(effectiveFrom, projectedShares);

    if (dryRun) {
      return NextResponse.json({
        ok: true,
        dryRun: true,
        action: 'create',
        branchId: branch.branchId,
        date: effectiveFrom,
        before,
        after: projected,
        row: { before: null, after: projectedRow },
      });
    }

    if (!projected.valid && !acknowledgeInvalidTotal) {
      return NextResponse.json(
        {
          ok: false,
          code: projected.code ?? 'PARTNER_SHARE_TOTAL_INVALID',
          error:
            `${projected.message ?? 'مجموع النسب غير صحيح'} — لم يتم الحفظ. ` +
            'لو ده جزء من إعادة توزيع على أكتر من خطوة، ابعت acknowledgeInvalidTotal=true.',
          branchId: branch.branchId,
          date: effectiveFrom,
          before,
          after: projected,
        },
        { status: 409 },
      );
    }

    const created = await createBranchPartnerSharePeriod(input);
    const after = await currentSet(branch.branchId, effectiveFrom);

    return NextResponse.json({
      ok: true,
      dryRun: false,
      action: 'create',
      branchId: branch.branchId,
      date: effectiveFrom,
      before,
      after,
      row: { before: null, after: toView(created) },
    });
  } catch (err: unknown) {
    return domainError(err);
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const auth = await requireAdmin();
    if (!isAuthResult(auth)) return auth;

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') return badRequest('Body must be a JSON object');

    const branchPartnerShareId = readNumber(body.branchPartnerShareId);
    if (branchPartnerShareId === null || !Number.isInteger(branchPartnerShareId)) {
      return badRequest('branchPartnerShareId is required');
    }

    const existing = await getBranchPartnerSharePeriod(branchPartnerShareId);
    if (!existing) {
      return NextResponse.json(
        { ok: false, code: 'PARTNER_SHARE_NOT_FOUND', error: 'سجل النسبة غير موجود' },
        { status: 404 },
      );
    }
    const outOfTenant = await branchAdminTenantScopeResponse(auth, existing.branchId);
    if (outOfTenant) return outOfTenant;

    const sharePercent = readNumber(body.sharePercent);
    const partnerName = readString(body.partnerName);
    const notesProvided = Object.prototype.hasOwnProperty.call(body, 'notes');
    const notes = readString(body.notes);
    const endProvided = Object.prototype.hasOwnProperty.call(body, 'effectiveTo');
    const effectiveTo = readString(body.effectiveTo);
    const dryRun = isDryRun(body.dryRun);
    const acknowledgeInvalidTotal = isDryRun(body.acknowledgeInvalidTotal);

    if (sharePercent === null && partnerName === null && !notesProvided && !endProvided) {
      return badRequest('Nothing to update: send sharePercent, partnerName, effectiveTo or notes');
    }
    if (sharePercent !== null && !(sharePercent > 0 && sharePercent <= 100)) {
      return badRequest('sharePercent must be greater than 0 and at most 100', 'PARTNER_SHARE_PERCENT_INVALID');
    }
    if (effectiveTo !== null && !isIsoDate(effectiveTo)) {
      return badRequest('effectiveTo must be a YYYY-MM-DD date');
    }
    if (effectiveTo !== null && effectiveTo < existing.effectiveFrom) {
      return badRequest('effectiveTo is before effectiveFrom', 'PARTNER_SHARE_DATES_INVALID');
    }

    const on = existing.effectiveFrom;
    const before = await currentSet(existing.branchId, on);
    const afterRow: ShareView = {
      ...toView(existing),
      ...(sharePercent !== null ? { sharePercent } : {}),
      ...(partnerName !== null ? { partnerName } : {}),
      ...(notesProvided ? { notes } : {}),
      ...(endProvided ? { effectiveTo } : {}),
    };
    const projectedShares = before.shares
      .map((row) => (row.branchPartnerShareId === branchPartnerShareId ? afterRow : row))
      .filter((row) => appliesOn(row, on));
    const projected = setView(on, projectedShares);

    if (dryRun) {
      return NextResponse.json({
        ok: true,
        dryRun: true,
        action: 'update',
        branchId: existing.branchId,
        date: on,
        before,
        after: projected,
        row: { before: toView(existing), after: afterRow },
      });
    }

    if (!projected.valid && !acknowledgeInvalidTotal) {
      return NextResponse.json(
        {
          ok: false,
          code: projected.code ?? 'PARTNER_SHARE_TOTAL_INVALID',
          error:
            `${projected.message ?? 'مجموع النسب غير صحيح'} — لم يتم الحفظ. ` +
            'لو ده جزء من إعادة توزيع على أكتر من خطوة، ابعت acknowledgeInvalidTotal=true.',
          branchId: existing.branchId,
          date: on,
          before,
          after: projected,
        },
        { status: 409 },
      );
    }

    const updated = await updateBranchPartnerSharePeriod(branchPartnerShareId, {
      ...(sharePercent !== null ? { sharePercent } : {}),
      ...(partnerName !== null ? { partnerName } : {}),
      ...(endProvided ? { effectiveTo } : {}),
      ...(notesProvided ? { notes } : {}),
    });
    const after = await currentSet(existing.branchId, on);

    return NextResponse.json({
      ok: true,
      dryRun: false,
      action: 'update',
      branchId: existing.branchId,
      date: on,
      before,
      after,
      row: { before: toView(existing), after: toView(updated) },
    });
  } catch (err: unknown) {
    return domainError(err);
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const auth = await requireAdmin();
    if (!isAuthResult(auth)) return auth;

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') return badRequest('Body must be a JSON object');

    const branchPartnerShareId = readNumber(body.branchPartnerShareId);
    if (branchPartnerShareId === null || !Number.isInteger(branchPartnerShareId)) {
      return badRequest('branchPartnerShareId is required');
    }
    const effectiveTo = readString(body.effectiveTo);
    if (!effectiveTo || !isIsoDate(effectiveTo)) {
      return badRequest('effectiveTo must be a YYYY-MM-DD date');
    }

    const existing = await getBranchPartnerSharePeriod(branchPartnerShareId);
    if (!existing) {
      return NextResponse.json(
        { ok: false, code: 'PARTNER_SHARE_NOT_FOUND', error: 'سجل النسبة غير موجود' },
        { status: 404 },
      );
    }
    const outOfTenant = await branchAdminTenantScopeResponse(auth, existing.branchId);
    if (outOfTenant) return outOfTenant;

    if (effectiveTo < existing.effectiveFrom) {
      return badRequest('effectiveTo is before effectiveFrom', 'PARTNER_SHARE_DATES_INVALID');
    }
    if (existing.effectiveTo !== null && effectiveTo > existing.effectiveTo) {
      return badRequest('effectiveTo is after the period already ends', 'PARTNER_SHARE_DATES_INVALID');
    }

    // The end date is the last day the share still counts, so the change is visible the day after.
    const on = dayAfter(effectiveTo);
    const before = await currentSet(existing.branchId, on);
    const afterRow: ShareView = { ...toView(existing), effectiveTo };
    const projectedShares = before.shares
      .map((row) => (row.branchPartnerShareId === branchPartnerShareId ? afterRow : row))
      .filter((row) => appliesOn(row, on));
    const projected = setView(on, projectedShares);
    const dryRun = isDryRun(body.dryRun);
    const acknowledgeInvalidTotal = isDryRun(body.acknowledgeInvalidTotal);

    if (dryRun) {
      return NextResponse.json({
        ok: true,
        dryRun: true,
        action: 'end',
        branchId: existing.branchId,
        date: on,
        before,
        after: projected,
        row: { before: toView(existing), after: afterRow },
      });
    }

    if (!projected.valid && !acknowledgeInvalidTotal) {
      return NextResponse.json(
        {
          ok: false,
          code: projected.code ?? 'PARTNER_SHARE_TOTAL_INVALID',
          error:
            `${projected.message ?? 'مجموع النسب غير صحيح'} — لم يتم الحفظ. ` +
            'لو ده جزء من إعادة توزيع على أكتر من خطوة، ابعت acknowledgeInvalidTotal=true.',
          branchId: existing.branchId,
          date: on,
          before,
          after: projected,
        },
        { status: 409 },
      );
    }

    await endBranchPartnerSharePeriod(branchPartnerShareId, effectiveTo, auth.userId);
    const after = await currentSet(existing.branchId, on);
    const ended = await getBranchPartnerSharePeriod(branchPartnerShareId);

    return NextResponse.json({
      ok: true,
      dryRun: false,
      action: 'end',
      branchId: existing.branchId,
      date: on,
      before,
      after,
      row: { before: toView(existing), after: ended ? toView(ended) : afterRow },
    });
  } catch (err: unknown) {
    return domainError(err);
  }
}
