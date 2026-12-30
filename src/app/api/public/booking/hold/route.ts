/**
 * POST /api/public/booking/hold — create 5-minute slot hold (Phase G)
 * DELETE — release hold by holdKey
 */
import { NextRequest, NextResponse } from 'next/server';
import {
  releaseBookingHold,
  HOLD_CONFLICT,
  BOOKING_HOLD_TTL_MS,
} from '@/lib/booking/bookingHold';
import {
  holdBooking,
  releaseHoldBooking,
  isBookingSchedulingPortEnabled,
} from '@/apps/booking/public';
import {
  resolvePublicTenantForBranchId,
  resolvePublicTenantForHoldKey,
} from '@/lib/booking/publicBookingTenant';
import {
  describePlatformBootstrapFailure,
  isPlatformBootstrapFailure,
  PUBLIC_PLATFORM_BOOTSTRAP_MESSAGE,
} from '@/lib/booking/platformBootstrapErrors';
import { PUBLIC_BOOKING_ERROR_CATALOG } from '@/lib/booking/publicBookingErrorCatalog';
import {
  PublicBookingBranchContextError,
  resolvePublicBookingBranchContext,
} from '@/lib/booking/publicBookingBranchContext';
import {
  isPublicBookingAvailableForTenant,
  isPublicBookingTenantEmployee,
} from '@/lib/booking/publicBookingTenancy';
import { logBookingAvailabilityMetric } from '@/lib/availability/bookingAvailabilityMetrics';

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const branchCode = String(body.branchCode ?? '').trim();
    const empId = Number(body.empId);
    const businessDate = String(body.date ?? body.businessDate ?? '');
    const startAt = new Date(String(body.startAt ?? ''));
    const endAt = new Date(String(body.endAt ?? ''));
    const holdKey = String(body.holdKey ?? '').trim();
    const sessionKey =
      typeof body.sessionKey === 'string' ? body.sessionKey.slice(0, 120) : null;

    const {cutScopedClaimsModeConfigured}=await import('@/lib/booking/claims/cutScopedClaimsPolicy');
    if (!branchCode || (!holdKey&&!cutScopedClaimsModeConfigured()) || !Number.isInteger(empId) || empId <= 0) {
      return NextResponse.json(
        { ok: false, code: 'INVALID_INPUT', messageAr: 'بيانات الحجز المؤقت غير صالحة' },
        { status: 400 },
      );
    }
    if (Number.isNaN(startAt.getTime()) || Number.isNaN(endAt.getTime())) {
      return NextResponse.json(
        { ok: false, code: 'INVALID_INTERVAL', messageAr: 'الفترة غير صالحة' },
        { status: 400 },
      );
    }

    let ctx;
    try {
      ctx = await resolvePublicBookingBranchContext({
        branchCode,
        purpose: 'public_booking',
      });
    } catch (err) {
      if (err instanceof PublicBookingBranchContextError) {
        const def = PUBLIC_BOOKING_ERROR_CATALOG[err.code];
        return NextResponse.json(
          { ok: false, code: def.code, messageAr: def.messageAr },
          { status: def.httpStatus },
        );
      }
      throw err;
    }
    if (!(await isPublicBookingTenantEmployee(ctx.tenantId, empId))) {
      const def = PUBLIC_BOOKING_ERROR_CATALOG.BARBER_NOT_FOUND;
      return NextResponse.json(
        { ok: false, code: def.code, messageAr: def.messageAr },
        { status: def.httpStatus },
      );
    }
    if (!ctx.bookingEnabled || !ctx.publicBookingEnabled) {
      logBookingAvailabilityMetric({
        event: 'public_booking_gate_failure',
        reasonCode: 'BOOKING_TEMPORARILY_DISABLED',
        branchCode,
      });
      return NextResponse.json(
        {
          ok: false,
          code: 'BOOKING_TEMPORARILY_DISABLED',
          messageAr: 'الحجز متوقف مؤقتًا لهذا الفرع',
        },
        { status: 409 },
      );
    }

    const {cutScopedClaimsRequested,mintScopedHolderCapability,resolveCutScopedClaimModeInTx}=await import('@/lib/booking/claims/cutScopedClaimsPolicy');
    if(cutScopedClaimsRequested(ctx.tenantId)){
      const {gatePublicBookingRoute,finalizePublicBookingError,finalizePublicBookingJson,requirePublicBookingRouteTenancy}=await import('@/lib/booking/publicBookingRouteGate');
      const {gate,blocked}=gatePublicBookingRoute(req,'create');
      if(blocked)return blocked;
      const tenancy=await requirePublicBookingRouteTenancy(req,gate,{branchCode});
      if(tenancy instanceof NextResponse)return tenancy;
      if(tenancy.tenantId.toLowerCase()!==ctx.tenantId.toLowerCase())return finalizePublicBookingError(req,gate,'BRANCH_NOT_FOUND');
      const {validateHoldAgainstBookingPolicy}=await import('@/lib/booking/claims/holdPolicyValidation');
      try{await validateHoldAgainstBookingPolicy({empId,branchId:ctx.branchId,businessDate,startAt,endAt,includeBusyCheck:true,requireEnforcement:true});}
      catch{return finalizePublicBookingError(req,gate,'HOLD_CONFLICT');}
      const {getPool,sql}=await import('@/lib/db');
      const {createStrictScopedClaimHoldInTx}=await import('@/lib/booking/claims/strictScopedClaimHold');
      const holder=mintScopedHolderCapability(),tx=new sql.Transaction(await getPool());
      await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      try{
        if(await resolveCutScopedClaimModeInTx(tx,{tenantId:ctx.tenantId,branchId:ctx.branchId,empId})!=='cut_enforce')throw Error('SCOPED_CLAIMS_UNPROVEN');
        const result=await createStrictScopedClaimHoldInTx(tx,{tenantId:ctx.tenantId,holderDigest:holder.holderDigest},{branchId:ctx.branchId,empId,businessDate,startAt,endAt});
        await tx.commit();
        return finalizePublicBookingJson(req,gate,{ok:true,hold:{holdKey:result.holdToken,holdProof:holder.proof,expiresAt:result.expiresAt.toISOString(),ttlMs:BOOKING_HOLD_TTL_MS}},{cacheControl:'no-store'});
      }catch{try{await tx.rollback();}catch{}return finalizePublicBookingError(req,gate,'HOLD_CONFLICT');}
    }
    if(!holdKey)return NextResponse.json({ok:false,code:'INVALID_INPUT'},{status:400});
    const publicTenant = isBookingSchedulingPortEnabled()
      ? await resolvePublicTenantForBranchId(ctx.branchId, 'public/booking/hold')
      : null;
    if (isBookingSchedulingPortEnabled() && !publicTenant) {
      const def = PUBLIC_BOOKING_ERROR_CATALOG.BRANCH_NOT_FOUND;
      return NextResponse.json(
        { ok: false, code: def.code, messageAr: def.messageAr },
        { status: def.httpStatus },
      );
    }

    const hold = publicTenant
      ? await holdBooking({
          tenantId: publicTenant.tenantId,
          branchId: ctx.branchId,
          empId,
          businessDate,
          startAt,
          endAt,
          holdKey,
          sessionKey,
          clientRequestId:
            typeof body.clientRequestId === 'string' ? body.clientRequestId : null,
          ttlMs: BOOKING_HOLD_TTL_MS,
        })
      : await (async () => {
          const { createBookingHold } = await import('@/lib/booking/bookingHold');
          return createBookingHold({
            branchId: ctx.branchId,
            empId,
            businessDate,
            startAt,
            endAt,
            holdKey,
            sessionKey,
            clientRequestId:
              typeof body.clientRequestId === 'string' ? body.clientRequestId : null,
            ttlMs: BOOKING_HOLD_TTL_MS,
          });
        })();

    return NextResponse.json({
      ok: true,
      hold: {
        holdId: hold.holdId,
        holdKey: hold.holdKey,
        expiresAt: hold.expiresAt.toISOString(),
        ttlMs: BOOKING_HOLD_TTL_MS,
      },
    });
  } catch (err) {
    if (isPlatformBootstrapFailure(err)) {
      console.error(
        '[public/booking/hold] PLATFORM_BOOTSTRAP_REQUIRED',
        describePlatformBootstrapFailure(err),
        err,
      );
      const def = PUBLIC_BOOKING_ERROR_CATALOG.PLATFORM_BOOTSTRAP_REQUIRED;
      return NextResponse.json(
        {
          ok: false,
          code: def.code,
          messageAr: def.messageAr,
          messageEn: PUBLIC_PLATFORM_BOOTSTRAP_MESSAGE,
        },
        { status: def.httpStatus },
      );
    }
    const code =
      err && typeof err === 'object' && 'code' in err
        ? String((err as { code: string }).code)
        : err instanceof Error
          ? err.message
          : 'HOLD_FAILED';
    if (code === HOLD_CONFLICT) {
      return NextResponse.json(
        {
          ok: false,
          code: HOLD_CONFLICT,
          messageAr: 'هذه الفترة محجوزة مؤقتًا — اختر موعدًا آخر أو أعد المحاولة بعد دقائق',
          recoverySuggestionAr: 'اختر وقتًا آخر أو انتظر انتهاء الحجز المؤقت',
        },
        { status: 409 },
      );
    }
    if (
      code === 'OUTSIDE_WORKING_WINDOW' ||
      code === 'outside_working_hours' ||
      code === 'insufficient_continuous_time' ||
      code === 'booking_conflict' ||
      code === 'queue_conflict' ||
      code === 'break' ||
      code === 'BLOCKED_BY_RANGE' ||
      code === 'EMPLOYEE_ABSENT' ||
      code === 'BRANCH_CLOSED' ||
      code === 'SLOT_TOO_SOON' ||
      code === 'SLOT_TOO_FAR' ||
      code === 'SLOT_UNAVAILABLE' ||
      code === 'NOT_ASSIGNED_TO_BRANCH' ||
      code === 'EMPLOYEE_OFF_DAY' ||
      code === 'DAY_CLOSED' ||
      code === 'EMPLOYEE_INACTIVE' ||
      code === 'SCHEDULE_NOT_CONFIGURED' ||
      code === 'MIN_NOTICE_NOT_MET' ||
      code === 'MAX_AHEAD'
    ) {
      return NextResponse.json(
        {
          ok: false,
          code,
          messageAr: 'هذه الفترة غير متاحة للحجز حسب سياسة العمل',
          recoverySuggestionAr: 'اختر وقتًا داخل ساعات العمل الفعلية للموظف',
        },
        { status: 409 },
      );
    }
    console.error('[public/booking/hold]', err);
    return NextResponse.json(
      { ok: false, code: 'HOLD_FAILED', messageAr: 'تعذر إنشاء الحجز المؤقت' },
      { status: 500 },
    );
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const holdKey = searchParams.get('holdKey') ?? '';
    if (!holdKey) {
      return NextResponse.json({ ok: false, code: 'INVALID_INPUT' }, { status: 400 });
    }
    const {scopedHoldTokenReserved,scopedHolderDigest,cutScopedClaimsModeConfigured}=await import('@/lib/booking/claims/cutScopedClaimsPolicy');
    if(scopedHoldTokenReserved(holdKey)){
      if(!cutScopedClaimsModeConfigured())return NextResponse.json({ok:false,code:'HOLD_RELEASE_FAILED'},{status:409,headers:{'Cache-Control':'no-store'}});
      const tenantId=holdKey.slice(2,38);
      let digest:string;
      try{digest=scopedHolderDigest(req.headers.get('x-booking-hold-proof'));}
      catch{return NextResponse.json({ok:false,code:'HOLD_RELEASE_FAILED'},{status:409,headers:{'Cache-Control':'no-store'}});}
      const {getPool,sql}=await import('@/lib/db');
      const {releaseStrictScopedClaimHoldByTokenInTx}=await import('@/lib/booking/claims/strictScopedClaimHold');
      const tx=new sql.Transaction(await getPool());await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      try{
        await releaseStrictScopedClaimHoldByTokenInTx(tx,{tenantId,holderDigest:digest},holdKey);
        await tx.commit();return NextResponse.json({ok:true,released:true},{headers:{'Cache-Control':'no-store'}});
      }catch{try{await tx.rollback();}catch{}return NextResponse.json({ok:false,code:'HOLD_RELEASE_FAILED'},{status:409,headers:{'Cache-Control':'no-store'}});}
    }
    const released = isBookingSchedulingPortEnabled()
      ? await (async () => {
          const holdTenant = await resolvePublicTenantForHoldKey(holdKey, 'public/booking/hold:delete');
          if (!holdTenant || !(await isPublicBookingAvailableForTenant(holdTenant.tenantId))) {
            return false;
          }
          await releaseHoldBooking(holdTenant.tenantId, holdKey);
          return true;
        })()
      : await releaseBookingHold(holdKey);
    return NextResponse.json({ ok: true, released });
  } catch (err) {
    if (isPlatformBootstrapFailure(err)) {
      console.error(
        '[public/booking/hold DELETE] PLATFORM_BOOTSTRAP_REQUIRED',
        describePlatformBootstrapFailure(err),
        err,
      );
      const def = PUBLIC_BOOKING_ERROR_CATALOG.PLATFORM_BOOTSTRAP_REQUIRED;
      return NextResponse.json(
        {
          ok: false,
          code: def.code,
          messageAr: def.messageAr,
          messageEn: PUBLIC_PLATFORM_BOOTSTRAP_MESSAGE,
        },
        { status: def.httpStatus },
      );
    }
    console.error('[public/booking/hold DELETE]', err);
    return NextResponse.json({ ok: false, code: 'HOLD_RELEASE_FAILED' }, { status: 500 });
  }
}
