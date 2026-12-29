import {productTargetReleaseConfig} from '@/lib/sales/productTargetReleasePolicy';
import { ProductTargetCaptureError } from '@/lib/sales/productTargetCapture';
import { NextRequest, NextResponse } from "next/server";
import { getPool, sql } from "@/lib/db";
import {InvoiceAllocatorBusyError} from '@/lib/sales/sqlDeadlockRetry';
import { STAGING_VOUCHER_INVOICE_FLAG, requireCutClubZeroPayment, cutClubReservedPaymentMethod } from "@/lib/cut-club/stagingInvoiceClaim";
import { ReferralCheckoutError, parseReferralCheckoutRequest, parseReferralRewardVoucherId, priceFirstVisitReferral, priceReferralRewardVoucher } from '@/lib/referrals/referralCheckoutPolicy';
import {hasUnsupportedDynamicQuote} from '@/lib/referrals/dynamicPosPreviewContract';
import {stagingVoucherPilotScopeEnabled,stagingCreditSpendPilotEnabled} from '@/lib/referrals/programStagingVoucherPilotPolicy';
import {disposableDynamicCheckoutEnabled,disposableDynamicCreditEnabled} from '@/lib/referrals/programWriterRollbackGuard';
import {readDisposableDynamicCheckoutPricing} from '@/lib/referrals/programWriterRollbackTransaction';
import {readDisposableProgramVoucherPricing} from '@/lib/referrals/programVoucherFixtureRedemption';
import {readDisposableCreditPricing} from '@/lib/referrals/programCreditFixtureLedger';
import {DraftError} from '@/lib/referrals/programDraftContract';
import { referralRefundEnabled } from '@/lib/referrals/referralInvoiceRefund.service';
import { createSaleIdempotencyIntent, lookupCommittedSaleReplay, SaleIdempotencyError } from '@/lib/sales/saleRequestIdempotency.service';
import { getStagingZeroPaymentMethod } from "@/lib/campaigns/december-exam/stagingZeroPayment";
import { quoteDecember, DecemberCheckoutError, type DecemberClaim } from "@/lib/campaigns/december-exam/stagingCheckout";
import { requirePageAccess, isAuthResult } from "@/lib/api-auth";
import { getSession } from "@/lib/session";
import type { CreateSalePayload } from "@/lib/types";
import { resolveSplitPaymentConfig } from "@/lib/clearingMethod";
import {
  computeInvoiceItemsTotals,
} from "@/lib/sales/service-line-totals";
import { roundMoney } from "@/lib/reportMonthUtils";
import {
  resolveBranchDayAndShiftForWrite,
} from "@/lib/branch/operationalGates";
import { finalizeCurrentFinancialWrite } from "@/lib/branch/financialOwnershipPolicy";
import {
  createSale,
  isPosPortEnabled,
} from '@/apps/pos/public';
import { createSaleLegacyFromRoute } from '@/lib/sales/legacyRouteSaleCreate';
import { findForeignServiceIds } from '@/lib/catalog/tenantCatalogGuards';

import { validateReplacementEventId } from '@/lib/sales/invoiceCorrectionReplacement';
import { InvoiceCorrectionError } from '@/lib/sales/invoiceCorrectionGuard';
import { CutPassError, parseCutPassUnitIds } from '@/lib/cut-pass/model';
import { CommerceRuleError } from '@/lib/commerce/model';
import { parseCommerceOrderId } from '@/lib/commerce/posPickup.service';

export const runtime = "nodejs";

// POST /api/sales — Create a new sale (head + details + payment + cash move)
export async function POST(req: NextRequest) {
  let referralRequest = false;
  let rewardVoucherRequest = false;
  try {
    const body: CreateSalePayload & {replacementCorrectionEventId?:unknown} = await req.json();
    const replacementCorrectionEventId=validateReplacementEventId(body.replacementCorrectionEventId);
    if(replacementCorrectionEventId && (body.referralCode!=null||body.referralVoucherId!=null||hasUnsupportedDynamicQuote(body)||body.handoffId!=null||(body as unknown as Record<string,unknown>).cutClubVoucherCode!=null||(body as unknown as Record<string,unknown>).decemberExam!=null||String(body.notes2??'').includes('[groomPackage]')))
      throw new InvoiceCorrectionError('إعادة التسجيل المطابقة لا تجمع مع حجز أو عرض أو إحالة جديدة');
    const cutPassUnitIds=parseCutPassUnitIds((body as unknown as Record<string,unknown>).cutPassUnitIds);
    if(replacementCorrectionEventId&&cutPassUnitIds.length)
      throw new InvoiceCorrectionError('إعادة التسجيل المطابقة لا تجمع مع زيارات CUT PASS');
    const commerceOrderId=parseCommerceOrderId((body as unknown as Record<string,unknown>).commerceOrderId);
    if(replacementCorrectionEventId&&commerceOrderId!=null)
      throw new InvoiceCorrectionError('إعادة التسجيل المطابقة لا تجمع مع طلب المتجر');

    // Validation
    if (!body.items || body.items.length === 0) {
      return NextResponse.json(
        { error: "يجب إضافة خدمة واحدة على الأقل" },
        { status: 400 },
      );
    }

    const sessionUser = await getSession();
    if (!sessionUser?.TenantId) {
      return NextResponse.json({ error: "غير مصرح" }, { status: 401 });
    }

    // A diagnostic quote is not a checkout authorization. Refuse before replay,
    // pricing, or either sale writer can interpret it as the legacy 50% offer.
    const dynamic=hasUnsupportedDynamicQuote(body);
    const dynamicQuote=(body as CreateSalePayload&{dynamicReferralQuote?:unknown}).dynamicReferralQuote;
    const stagingVoucherPilot=dynamic&&stagingVoucherPilotScopeEnabled({tenantId:String(sessionUser.TenantId),branchId:sessionUser.ActiveBranchID});
    if(dynamic&&!stagingVoucherPilot&&!disposableDynamicCheckoutEnabled())return NextResponse.json({error:'العرض الديناميكي للمعاينة فقط',code:'DYNAMIC_CHECKOUT_NOT_READY'},{status:503});
    if(dynamic&&((body.referralCode!=null&&body.referralVoucherId!=null)||((stagingVoucherPilot?!stagingCreditSpendPilotEnabled({tenantId:String(sessionUser.TenantId),branchId:sessionUser.ActiveBranchID}):!disposableDynamicCreditEnabled())&&body.referralCode==null&&body.referralVoucherId==null)||Number(body.dis??0)!==0||Number(body.disVal??0)!==0||
      (body as CreateSalePayload&{decemberExam?:unknown}).decemberExam!==undefined||
      (body as CreateSalePayload&{cutClubVoucherCode?:unknown}).cutClubVoucherCode!=null||
      String(body.notes2??'').includes('[groomPackage]')))
      throw new ReferralCheckoutError('REFERRAL_DISCOUNT_CONFLICT','العرض الديناميكي لا يجتمع مع خصم آخر',409);
    // Seller is an explicit employee selection, never inferred from the cashier.
    // A committed scoped replay remains available even after a release pause;
    // reject new unapproved writes after the exact replay lookup.
    const rawSeller = (body as CreateSalePayload & { productSellerEmpId?: unknown }).productSellerEmpId;
    if (rawSeller !== undefined && (typeof rawSeller !== 'number' || !Number.isSafeInteger(rawSeller) || rawSeller < 1 || rawSeller > 2147483647))
      return NextResponse.json({error:'تسجيل بائع المنتجات غير متاح لهذا الطلب',code:'PRODUCT_TARGET_UNAVAILABLE'}, {status:409});
    const productTarget = typeof rawSeller === 'number' ? { sellerEmpId: rawSeller } : undefined;
    if(productTarget && !body.requestId && productTargetReleaseConfig({tenantId:String(sessionUser.TenantId),branchId:sessionUser.ActiveBranchID}).state!=='ready')
      return NextResponse.json({error:'تسجيل بائع المنتجات غير متاح لهذا الطلب',code:'PRODUCT_TARGET_UNAVAILABLE'}, {status:409});
    const idempotency = createSaleIdempotencyIntent({
      tenantId: String(sessionUser.TenantId), userId: sessionUser.UserID, branchId: sessionUser.ActiveBranchID,
      rawRequestId: body.requestId, payload: body as unknown as Record<string, unknown>,
    });
    if (productTarget && !idempotency && productTargetReleaseConfig({tenantId:String(sessionUser.TenantId),branchId:sessionUser.ActiveBranchID}).state!=='ready')
      return NextResponse.json({error:'تسجيل بائع المنتجات غير متاح لهذا الطلب',code:'PRODUCT_TARGET_UNAVAILABLE'}, {status:409});
    if (productTarget && !idempotency)
      throw new SaleIdempotencyError('IDEMPOTENCY_KEY_REQUIRED', 'يجب إعادة المحاولة بنفس معرّف الفاتورة', 400);
    if (idempotency) {
      const auth = await requirePageAccess('/income/pos');
      if (!isAuthResult(auth)) return auth;
      if (auth.tenantId.toLowerCase() !== idempotency.tenantId.toLowerCase() || auth.activeBranchId !== idempotency.branchId)
        throw new SaleIdempotencyError('IDEMPOTENCY_CONFLICT', 'جلسة الفرع غير صالحة', 403);
      const prior = await lookupCommittedSaleReplay(await getPool(), idempotency);
      if (prior) return NextResponse.json({...prior,handoffSync:body.handoffId?'needs_reconciliation':'not_applicable'}, { status: 200 });
    }
    if(productTarget && productTargetReleaseConfig({tenantId:String(sessionUser.TenantId),branchId:sessionUser.ActiveBranchID}).state!=='ready')
      return NextResponse.json({error:'تسجيل بائع المنتجات غير متاح لهذا الطلب',code:'PRODUCT_TARGET_UNAVAILABLE'}, {status:409});
    referralRequest = dynamic || body.referralCode != null || body.referralVoucherId != null;
    // Previously committed legacy requests may still replay, but a new first-visit
    // sale must use the admitted campaign quote when dynamic checkout is selected.
    if(!dynamic&&body.referralCode!=null&&(disposableDynamicCheckoutEnabled()||process.env.REFERRAL_DYNAMIC_POS_PREVIEW_ENABLED==='true'))
      throw new DraftError('DYNAMIC_QUOTE_REQUIRED',409);
    // Release only with durable replay and audited refund protection.
    if (referralRequest && (!idempotency || !referralRefundEnabled()))
      throw new ReferralCheckoutError('REFERRALS_DISABLED','خصم الإحالة غير متاح حاليًا',503);
    const referralCode = parseReferralCheckoutRequest(body.referralCode,body.clientId);
    const referralVoucherId = parseReferralRewardVoucherId(body.referralVoucherId,referralCode);
    if (referralVoucherId != null && (!Number.isSafeInteger(body.clientId)||Number(body.clientId)<=0||Number(body.clientId)>2147483647))
      throw new ReferralCheckoutError('REFERRAL_CLIENT_REQUIRED','اختار العميل قبل استخدام المكافأة',400);
    if (referralRequest && ((body as CreateSalePayload & {decemberExam?:unknown}).decemberExam !== undefined || String(body.notes2??'').includes('[groomPackage]')))
      throw new ReferralCheckoutError('REFERRAL_DISCOUNT_CONFLICT','خصم الإحالة لا يجتمع مع عرض آخر',409);

    // Lines may only name services/products of the caller's tenant.
    {
      const lineProIds = body.items.map((i) => Number(i.proId));
      const foreign = await findForeignServiceIds(await getPool(), sessionUser.TenantId, lineProIds);
      if (foreign.length > 0) {
        return NextResponse.json({ error: "خدمة غير موجودة" }, { status: 404 });
      }
    }

    // Home-visit tiers are mutually exclusive on one invoice.
    {
      const { listHomeVisitProIds } = await import('@/lib/catalog/publicPackagesCatalog');
      const { hasConflictingHomeVisitProIds } = await import(
        '@/lib/catalog/groomOptionalAddons'
      );
      const homeVisitProIds = await listHomeVisitProIds(sessionUser.TenantId);
      const lineProIds = body.items.map((i) => Number(i.proId));
      if (hasConflictingHomeVisitProIds(lineProIds, homeVisitProIds)) {
        return NextResponse.json(
          {
            error:
              'لا يمكن اختيار أكثر من مستوى واحد لزيارة تجهيز العريس في نفس الفاتورة',
            code: 'HOME_VISIT_EXCLUSIVE',
          },
          { status: 400 },
        );
      }
    }

    // ──── Session enforcement ────
    const userID = sessionUser?.UserID ?? 0;

    const db = await getPool();

    // DEBUG: confirm DB
    const dbNameResult = await db.request().query("SELECT DB_NAME() AS dbName");
    const dbName = dbNameResult.recordset[0].dbName;
    console.log(
      `[pos-api] ──── SAVE SALE START ──── DB=${dbName}, UserID=${userID}`,
    );

    // ──── Enforce active branch business day + user shift; stamp financial ownership ────
    const gated = await resolveBranchDayAndShiftForWrite(userID);
    if (!gated.ok) return gated.response;
    const owned = finalizeCurrentFinancialWrite("sale.create", gated, body);
    if (!owned.ok) return owned.response;
    if (!gated.shift || owned.ownership.shiftMoveId == null) {
      console.error(
        `[pos-api]   ❌ REJECTED: no active shift for UserID=${userID} branch=${gated.branch.branchCode}`,
      );
      return NextResponse.json(
        { error: "لا يوجد وردية مفتوحة لهذا المستخدم — لا يمكن إنشاء فاتورة" },
        { status: 400 },
      );
    }
    // Server-owned: OPEN ShiftSession → BranchID + BusinessDayID + ShiftMoveID.
    // Never trust browser branchId — ownership comes only from validated session context.
    const branchId = owned.ownership.branchId;
    if (idempotency && idempotency.branchId !== branchId)
      throw new SaleIdempotencyError('IDEMPOTENCY_CONFLICT', 'فرع الفاتورة تغير', 409);
    const businessDayId = owned.ownership.businessDayId!;
    const activeDay = { ID: businessDayId, NewDay: owned.ownership.businessDate! };
    const invDate = owned.ownership.businessDate!;
    const shiftMoveID = owned.ownership.shiftMoveId;
    console.log(
      `[pos-api]   Active Day: ID=${activeDay.ID}, NewDay=${invDate}, Branch=${gated.branch.branchCode}`,
    );
    console.log(
      `[pos-api]   Active Shift: ID=${shiftMoveID}, UserID=${gated.shift.userId} (verified owner)`,
    );

    // Reject EmpIDs not assigned to the active branch
    {
      const { isEmployeeEligibleForBranchBookings } = await import(
        '@/lib/branch/bookingQueueOwnership'
      );
      const uniqueEmpIds = [
        ...new Set(
          body.items
            .map((item) => Number(item.empId))
            .filter((id) => Number.isFinite(id) && id > 0),
        ),
      ];
      for (const empId of uniqueEmpIds) {
        const ok = await isEmployeeEligibleForBranchBookings({
          empId,
          branchId,
          operationalDate: invDate,
          requireCanReceiveBookings: false,
        });
        if (!ok) {
          return NextResponse.json(
            { error: `الموظف #${empId} غير معيَّن على فرع ${gated.branch.branchCode}` },
            { status: 400 },
          );
        }
      }
    }

    let decemberClaim: DecemberClaim | undefined;
    let decemberZeroMethod: number | undefined;
    let decemberQuote: Awaited<ReturnType<typeof quoteDecember>> | undefined;
    const requested = (body as CreateSalePayload & {decemberExam?: unknown}).decemberExam;
    const voucherRequest=(body as CreateSalePayload & {cutClubVoucherCode?:unknown}).cutClubVoucherCode;
    rewardVoucherRequest=voucherRequest!==undefined&&voucherRequest!==null&&voucherRequest!=='';
    if(rewardVoucherRequest&&(typeof voucherRequest!=='string'||! /^[A-Z0-9-]{6,100}$/.test(voucherRequest.trim().toUpperCase())))
      return NextResponse.json({error:'كود قسيمة CUT CLUB غير صحيح'},{status:400});
    const voucherCode=typeof voucherRequest==='string'?voucherRequest.trim().toUpperCase():undefined;
    if(voucherCode){
      if(requested!==undefined||referralRequest)return NextResponse.json({error:'لا يمكن الجمع بين الإحالة أو عرض ديسمبر وقسيمة CUT CLUB'},{status:409});
      if(process.env[STAGING_VOUCHER_INVOICE_FLAG]!=='true'||!idempotency)
        return NextResponse.json({error:'استخدام قسيمة CUT CLUB داخل الفاتورة غير متاح'},{status:409});
      const auth=await requirePageAccess('/income/pos');
      if(!isAuthResult(auth))return auth;
      if(auth.tenantId.toLowerCase()!==String(sessionUser.TenantId).toLowerCase()||auth.activeBranchId!==branchId)
        return NextResponse.json({error:'غير مصرح باستخدام القسيمة'},{status:403});
      if(Number(body.dis??0)!==0||Number(body.disVal??0)!==0||String(body.notes2??'').includes('[groomPackage]'))
        return NextResponse.json({error:'لا يمكن الجمع بين القسيمة وخصم آخر على الفاتورة'},{status:409});
    }
    if (requested !== undefined) {
      const auth = await requirePageAccess('/income/pos');
      if (!isAuthResult(auth)) return auth;
      if (auth.tenantId.toLowerCase() !== String(sessionUser.TenantId).toLowerCase() || auth.activeBranchId !== branchId)
        throw new DecemberCheckoutError('DECEMBER_IDENTITY_REVIEW',403);
      if (!requested || typeof requested !== 'object' || !('expectedDiscountMinor' in requested) ||
        typeof requested.expectedDiscountMinor !== 'number' || !Number.isSafeInteger(requested.expectedDiscountMinor) ||
        requested.expectedDiscountMinor <= 0 || Number(body.dis ?? 0) !== 0 || Number(body.disVal ?? 0) !== 0 ||
        String(body.notes2 ?? '').includes('[groomPackage]'))
        throw new DecemberCheckoutError('DECEMBER_INVALID_CART',400);
      decemberQuote = await quoteDecember({tenantId:auth.tenantId,branchId,clientId:body.clientId,items:body.items});
      if (decemberQuote.discountPiasters !== requested.expectedDiscountMinor)
        throw new DecemberCheckoutError('DECEMBER_QUOTE_CHANGED');
      if (decemberQuote.payablePiasters === 0)
        decemberZeroMethod = await getStagingZeroPaymentMethod();
      decemberClaim = {tenantId:auth.tenantId,expectedDiscountMinor:requested.expectedDiscountMinor};
    }
    // ──── Server-side totals from line items + optional header discount ────
    const lines = body.items.map((item) => ({
        sPrice: item.sPrice,
        qty: item.qty,
        discountPercent: item.dis,
        discountValue: item.disVal,
        bonus: item.bonus,
      }));
    const computed = dynamic && referralCode==null && referralVoucherId==null ? await readDisposableCreditPricing({
      tenantId:String(sessionUser.TenantId),clientId:body.clientId!,branchId,
      lines:body.items.map((item,index)=>({...lines[index],proId:item.proId})),
    },dynamicQuote) : dynamic && referralVoucherId!=null ? await readDisposableProgramVoucherPricing({
      tenantId:String(sessionUser.TenantId),clientId:body.clientId!,branchId,voucherId:referralVoucherId,
      lines:body.items.map((item,index)=>({...lines[index],proId:item.proId})),
    },dynamicQuote) : dynamic ? await readDisposableDynamicCheckoutPricing({
      tenantId:String(sessionUser.TenantId),clientId:body.clientId!,branchId,code:referralCode!,
      lines:body.items.map((item,index)=>({...lines[index],proId:item.proId})),
    },dynamicQuote) : referralCode ? priceFirstVisitReferral(lines,{discountPercent:body.dis,discountValue:body.disVal})
      : referralVoucherId != null ? priceReferralRewardVoucher(lines,{discountPercent:body.dis,discountValue:body.disVal})
      : computeInvoiceItemsTotals(lines, {
        discountPercent: decemberQuote?.percent ?? body.dis,
        discountValue: decemberQuote ? decemberQuote.discountPiasters / 100 : body.disVal,
      },
    );
    const subTotal = computed.subTotal;
    const disPercent = computed.headerDiscountPercent;
    const disVal = computed.headerDiscountValue;
    const grandTotal = computed.grandTotal;

    // Soft-check client totals (log only — server values win)
    if (
      body.subTotal != null &&
      Math.abs(roundMoney(Number(body.subTotal)) - subTotal) > 0.01
    ) {
      console.warn(
        `[pos-api]   ⚠️ client subTotal=${body.subTotal} ≠ server ${subTotal}`,
      );
    }
    if (
      body.grandTotal != null &&
      Math.abs(roundMoney(Number(body.grandTotal)) - grandTotal) > 0.01
    ) {
      console.warn(
        `[pos-api]   ⚠️ client grandTotal=${body.grandTotal} ≠ server ${grandTotal}`,
      );
    }

    // ──── Resolve split-payment clearing config early (needed for validation) ────
    const splitCfg = await resolveSplitPaymentConfig(db);

    // ──── Payment allocation validation ────
    const rawAllocations = body.paymentAllocations || [];
    if (!Array.isArray(rawAllocations)) return NextResponse.json({error:'بيانات الدفع غير صحيحة'},{status:400});
    const cutClubReserved = cutClubReservedPaymentMethod();
    if (cutClubReserved !== undefined && rawAllocations.some(pa=>Number(pa.paymentMethodId)===cutClubReserved))
      return NextResponse.json({error:'طريقة عدم التحصيل مخصصة لقسائم CUT CLUB فقط',code:'CUT_CLUB_RESERVED_PAYMENT_METHOD'},{status:400});
    let cutClubZeroMethod: number | undefined;
    if (voucherCode) {
      if (grandTotal !== 0 || rawAllocations.some(pa=>pa.amount!==0) ||
          Number(body.payCash??0)!==0 || Number(body.payVisa??0)!==0)
        return NextResponse.json({error:'قسيمة CUT CLUB تتطلب فاتورة خدمة مجانية دون تحصيل',code:'CUT_CLUB_VOUCHER_ZERO_COLLECTION_REQUIRED'},{status:400});
      try { cutClubZeroMethod=await requireCutClubZeroPayment(db,String(sessionUser.TenantId),branchId); }
      catch { return NextResponse.json({error:'استبدال قسائم CUT CLUB غير متاح حاليًا',code:'CUT_CLUB_ZERO_PAYMENT_NOT_READY'},{status:409}); }
      if (cutClubZeroMethod===splitCfg.clearingMethodId)
        return NextResponse.json({error:'إعداد عدم التحصيل غير صالح',code:'CUT_CLUB_ZERO_PAYMENT_NOT_READY'},{status:409});
    }

    // The dedicated no-collection method must never be accepted as a regular
    // payment allocation, even if it appears in the legacy selector.
    const reservedZeroMethod=Number(process.env.DECEMBER_EXAM_ZERO_PAYMENT_METHOD_ID);
    if(Number.isSafeInteger(reservedZeroMethod)&&reservedZeroMethod>0&&rawAllocations.some(pa=>Number(pa.paymentMethodId)===reservedZeroMethod)){
      return NextResponse.json({error:'طريقة عدم التحصيل مخصصة لفواتير العرض المجانية فقط',code:'DECEMBER_RESERVED_PAYMENT_METHOD'},{status:400});
    }

    // Reject if client attempts to submit the internal clearing method
    const clientSubmittedClearing = rawAllocations.some(
      (pa) => pa.paymentMethodId === splitCfg.clearingMethodId,
    );
    if (clientSubmittedClearing) {
      return NextResponse.json(
        { error: "طريقة الدفع المختارة غير مسموح بها" },
        { status: 400 },
      );
    }

    // Filter to non-zero, valid allocations — no negatives, no NaN
    const activeAllocations = rawAllocations.filter((pa) => {
      const amt = Number(pa.amount);
      return isFinite(amt) && amt > 0 && Number.isInteger(pa.paymentMethodId * 1);
    });

    if (decemberZeroMethod !== undefined && (rawAllocations.some(pa=>Number(pa.amount)!==0) || Number(body.payCash??0)!==0 || Number(body.payVisa??0)!==0 || decemberZeroMethod===splitCfg.clearingMethodId))
      throw new DecemberCheckoutError('DECEMBER_ZERO_PAYMENT_INVALID',400);
    // A 100% discount (a CUT PASS visit, a full discount) leaves nothing to collect. Such an invoice
    // keeps the cashier's chosen method on its header, has no payment rows and no cash movement.
    let plainZeroMethod: number | undefined;
    if (activeAllocations.length === 0 && decemberZeroMethod === undefined && cutClubZeroMethod === undefined &&
        Math.round(grandTotal * 100) === 0 && !decemberClaim) {
      const chosen = Number(body.paymentMethodId);
      const reservedCutClub = cutClubReservedPaymentMethod();
      if (!Number.isSafeInteger(chosen) || chosen <= 0 || chosen === splitCfg.clearingMethodId ||
          chosen === reservedCutClub || chosen === reservedZeroMethod ||
          rawAllocations.some(pa => Number(pa.amount) !== 0) || Number(body.payCash ?? 0) !== 0 || Number(body.payVisa ?? 0) !== 0)
        return NextResponse.json({ error: "اختر طريقة الدفع", code: "ZERO_TOTAL_PAYMENT_METHOD_REQUIRED" }, { status: 400 });
      const known = await db.request().input("tenant", sql.UniqueIdentifier, String(sessionUser.TenantId)).input("id", sql.Int, chosen)
        .query<{ ok: number }>(`SELECT COUNT(*) AS ok FROM dbo.TblPaymentMethods WHERE TenantId=@tenant AND PaymentID=@id`);
      if ((known.recordset[0]?.ok ?? 0) !== 1)
        return NextResponse.json({ error: "طريقة الدفع المختارة غير موجودة", code: "ZERO_TOTAL_PAYMENT_METHOD_REQUIRED" }, { status: 400 });
      plainZeroMethod = chosen;
    }
    if (activeAllocations.length === 0 && decemberZeroMethod === undefined && cutClubZeroMethod === undefined && plainZeroMethod === undefined) {
      return NextResponse.json(
        { error: "يجب إدخال مبلغ لطريقة دفع واحدة على الأقل" },
        { status: 400 },
      );
    }

    // Duplicate payment methods check
    const methodIds = activeAllocations.map((pa) => pa.paymentMethodId);
    if (new Set(methodIds).size !== methodIds.length) {
      return NextResponse.json(
        { error: "لا يمكن تكرار طريقة الدفع" },
        { status: 400 },
      );
    }

    // Decimal-safe total comparison (round to 2dp)
    const totalAllocated = Math.round(
      activeAllocations.reduce((sum, pa) => sum + Number(pa.amount), 0) * 100,
    ) / 100;
    const grandTotalRounded = Math.round(grandTotal * 100) / 100;

    if (decemberClaim || referralRequest || rewardVoucherRequest ? Math.round(totalAllocated*100)!==Math.round(grandTotalRounded*100) : Math.abs(totalAllocated - grandTotalRounded) > 0.01) {
      console.error(
        `[pos-api]   ❌ REJECTED: payment total mismatch. Allocated=${totalAllocated}, GrandTotal=${grandTotalRounded}`,
      );
      return NextResponse.json(
        {
          error: `إجمالي المدفوع (${totalAllocated.toFixed(2)}) لا يساوي إجمالي الفاتورة (${grandTotalRounded.toFixed(2)})`,
        },
        { status: 400 },
      );
    }

    // Determine if this is truly a mixed (split) payment
    const isSplitPayment = activeAllocations.length > 1;

    // For single payment: use the actual payment method
    // For split payment: use the internal clearing account in the header
    const headerPaymentMethodId = cutClubZeroMethod ?? decemberZeroMethod ?? plainZeroMethod ?? (isSplitPayment
      ? splitCfg.clearingMethodId
      : activeAllocations[0].paymentMethodId);

    // PayCash / PayVisa backward-compat fields (best-effort by name lookup)
    const payCash = Math.max(0, body.payCash || 0);
    const payVisa = Math.max(0, body.payVisa || 0);

    console.log(
      `[pos-api]   Discount: dis=${disPercent}%, disVal=${disVal}, subTotal=${subTotal}, grandTotal=${grandTotal}`,
    );
    console.log(
      `[pos-api]   Payment: headerMethodId=${headerPaymentMethodId}, isSplit=${isSplitPayment}, allocations=${activeAllocations.length}`,
    );

    // Store a durable handoff reference INSIDE the same paid invoice write.
    // If post-sale handoff status synchronization fails or the browser closes,
    // the cashier recovery queue can locate this existing invoice safely.
    const sourceHandoffId = Number(body.handoffId);
    const handoffNoteMarker =
      Number.isSafeInteger(sourceHandoffId) && sourceHandoffId > 0
        ? '\nCUT_HANDOFF:' + sourceHandoffId + '|'
        : '';

    const saleInput = {
      replacementCorrectionEventId,
      tenantId:String(sessionUser.TenantId),
      cutClubVoucherCode:voucherCode,
      cutPassUnitIds,
      commerceOrderId,
      idempotency,
      ...(productTarget ? { productTarget } : {}),
      referralCode,
      referralVoucherId,
      ...(dynamic?{dynamicReferralQuote:dynamicQuote}:{}),
      items: body.items.map((item) => ({
        proId: item.proId,
        empId: item.empId,
        sPrice: item.sPrice,
        bonus: item.bonus,
        qty: item.qty,
        dis: item.dis,
        disVal: item.disVal,
        notes: item.notes,
      })),
      clientId: body.clientId,
      notes: body.notes,
      notes2: String(body.notes2 ?? '').slice(0, 3800) + handoffNoteMarker,
      payCash,
      payVisa,
      paymentAllocations: rawAllocations,
      computed,
      decemberClaim,
      branchId,
      businessDayId,
      shiftMoveID,
      invDate,
      userID,
      splitCfg,
      activeAllocations,
      isSplitPayment,
      headerPaymentMethodId,
      branchName: gated.branch.branchName,
    };

    const result = isPosPortEnabled()
      ? await createSale(saleInput)
      : await createSaleLegacyFromRoute(saleInput);

    if (result.replayed) return NextResponse.json({...result,handoffSync:body.handoffId?'needs_reconciliation':'not_applicable'}, { status: 200 });
    const handoffId = Number(body.handoffId);
    let handoffSync: 'not_applicable' | 'linked' | 'needs_reconciliation' = 'not_applicable';
    if (Number.isInteger(handoffId) && handoffId > 0) {
      try {
        const { markHandoffCharged } = await import('@/lib/booking/cashierHandoff');
        const linked = await markHandoffCharged({
          handoffId,
          branchId,
          tenantId: String(sessionUser.TenantId),
          invId: result.invID,
          invType: result.invType,
        });
        handoffSync = linked ? 'linked' : 'needs_reconciliation';
      } catch (handoffErr) {
        handoffSync = 'needs_reconciliation';
        // Sale already succeeded — never fail the cashier path on handoff bookkeeping.
        console.error(
          '[pos-api] handoff charge link failed after sale',
          handoffErr instanceof Error ? handoffErr.message : handoffErr,
        );
      }
    }

    return NextResponse.json({ invID: result.invID, invType: result.invType, handoffSync }, { status: 201 });
  } catch (err: unknown) {
    if(err instanceof ProductTargetCaptureError){
      const error=err.code==='PRODUCT_SELLER_REQUIRED'?'اختار الموظف بائع المنتجات قبل الحفظ':err.code==='PRODUCT_SELLER_NOT_APPLICABLE'?'تارجت المنتجات لفاتورة المنتجات فقط':err.code==='PRODUCT_TARGET_RELEASE_BLOCKED'?'تسجيل مبيعات المنتجات متوقف للمراجعة؛ راجع الإدارة':'تعذر إثبات بيانات بائع المنتجات';
      return NextResponse.json({error,code:err.code},{status:err.status});
    }
    if(typeof err==='object'&&err!==null&&'number' in err&&[51332,51333,51334,51335,51336,51337].includes(Number(err.number)))
      return NextResponse.json({error:'تعذر إثبات البائع أو الفرع أو تفاصيل فاتورة المنتجات',code:'PRODUCT_TARGET_SCOPE_INVALID'},{status:409});
    if(err instanceof InvoiceCorrectionError)return NextResponse.json({error:err.message},{status:409});
    if(err instanceof InvoiceAllocatorBusyError){
      return NextResponse.json({error:'الخزينة مشغولة مؤقتًا. أعد المحاولة بنفس طلب الفاتورة.',code:err.code},
        {status:503,headers:{'Retry-After':'1'}});
    }
    if (err instanceof DraftError) return NextResponse.json({error:'تعذر اعتماد عرض الإحالة. أعد مراجعة العرض.',code:err.code},{status:err.status});
    if (err instanceof ReferralCheckoutError)
      return NextResponse.json({error:err.message,code:err.code},{status:err.status});
    if (err instanceof SaleIdempotencyError)
      return NextResponse.json({error:err.message,code:err.code},{status:err.status});
    if (err instanceof CommerceRuleError)
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    if (err instanceof CutPassError)
      return NextResponse.json({error:err.messageAr,code:err.code},{status:err.status});
    if (err instanceof DecemberCheckoutError)
      return NextResponse.json({error:'تعذر اعتماد خصم ديسمبر. راجع الاستحقاق وأعد حساب الفاتورة.',code:err.code},{status:err.status});
    const { InventoryDomainError } = await import(
      '@/lib/inventory/inventoryMutation.service'
    );
    if (err instanceof InventoryDomainError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode },
      );
    }
    const { branchErrorResponse } = await import('@/lib/branch/operationalGates');
    const mapped = branchErrorResponse(err);
    if (mapped) return mapped;
    if (referralRequest) {
      console.error('[pos-api] Referral checkout failed',err instanceof Error?err.name:'unknown');
      return NextResponse.json({error:'تعذر حفظ فاتورة الإحالة. أعد المحاولة بنفس الطلب بعد مراجعة الفاتورة.',code:'REFERRAL_CHECKOUT_FAILED'},{status:500});
    }
    if (rewardVoucherRequest) {
      console.error('[pos-api] CUT CLUB voucher checkout failed',err instanceof Error?err.name:'unknown');
      return NextResponse.json({error:'تعذر حفظ فاتورة قسيمة CUT CLUB. راجع الفاتورة وأعد المحاولة بنفس الطلب.',code:'CUT_CLUB_VOUCHER_CHECKOUT_FAILED'},{status:500});
    }
    const message = err instanceof Error ? err.message : "Unknown error";
    const stack = err instanceof Error ? err.stack : "";
    console.error(`[pos-api] ❌ POST /api/sales FAILED: ${message}`);
    if (stack) console.error(`[pos-api]   Stack: ${stack}`);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
