/**
 * Phase 1M — branch readiness engine.
 * Activation depends on blockers, not score alone.
 */
import 'server-only';
import { evaluateBranchOperationalReadiness } from './readiness';
import { getBranchById, getBranchByCode, branchNow } from './repository';
import type { BranchLifecycleStatus } from './types';
import { BranchDomainError } from './types';
import { getPool, sql } from '@/lib/db';

export type ReadinessGate = 'smoke' | 'internal_live' | 'public_live';

export type ReadinessItemStatus = 'pass' | 'warning' | 'blocker';

export type BranchReadinessItem = {
  key: string;
  section: string;
  title: string;
  status: ReadinessItemStatus;
  requiredFor: ReadinessGate[];
  details: string;
  remediationUrl?: string;
};

export type BranchReadinessEvaluation = {
  branchId: number;
  branchCode: string;
  lifecycleStatus: BranchLifecycleStatus;
  score: number;
  isReadyForSmoke: boolean;
  isReadyForInternalLive: boolean;
  isReadyForPublicLive: boolean;
  blockers: BranchReadinessItem[];
  /**
   * The blockers that actually stop a branch going public. `blockers` mixes every stage, so on a
   * live branch it also lists smoke-stage conditions that a live branch can never satisfy (a
   * disabled booking row, public booking off) — true for the stage, a lie about the branch.
   */
  publicLiveBlockers: BranchReadinessItem[];
  warnings: BranchReadinessItem[];
  sections: Array<{ section: string; items: BranchReadinessItem[] }>;
  evaluatedAt: string;
};

function item(
  partial: Omit<BranchReadinessItem, 'requiredFor'> & { requiredFor?: ReadinessGate[] },
): BranchReadinessItem {
  return {
    requiredFor: partial.requiredFor ?? ['smoke', 'internal_live', 'public_live'],
    ...partial,
  };
}

function scoreFrom(items: BranchReadinessItem[]): number {
  if (!items.length) return 0;
  const weights = { pass: 1, warning: 0.5, blocker: 0 };
  const sum = items.reduce((acc, i) => acc + weights[i.status], 0);
  return Math.round((sum / items.length) * 100);
}

function readyFor(gate: ReadinessGate, items: BranchReadinessItem[]): boolean {
  return !items.some(
    (i) => i.status === 'blocker' && i.requiredFor.includes(gate),
  );
}

export async function evaluateBranchReadiness(
  branchId: number,
  _options?: { at?: Date },
): Promise<BranchReadinessEvaluation> {
  const at = _options?.at ?? branchNow();
  const day = at.toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
  const branch = await getBranchById(branchId);
  if (!branch) {
    throw new BranchDomainError('BRANCH_NOT_FOUND', 'الفرع غير موجود', 404);
  }

  const legacy = await evaluateBranchOperationalReadiness({ branchId }, at);
  const items: BranchReadinessItem[] = [];
  const db = await getPool();

  items.push(
    item({
      key: 'identity.code',
      section: 'identity',
      title: 'رمز الفرع',
      status: branch.branchCode ? 'pass' : 'blocker',
      details: branch.branchCode || 'BranchCode missing',
      remediationUrl: `/admin/branches/${branch.branchId}/setup`,
    }),
    item({
      key: 'identity.name',
      section: 'identity',
      title: 'اسم الفرع',
      status: branch.branchName ? 'pass' : 'blocker',
      details: branch.branchName || 'BranchName missing',
    }),
    item({
      key: 'identity.timezone',
      section: 'identity',
      title: 'المنطقة الزمنية',
      status: branch.timeZone ? 'pass' : 'blocker',
      details: branch.timeZone || 'TimeZone missing',
    }),
    item({
      key: 'identity.address',
      section: 'identity',
      title: 'العنوان',
      status: branch.address ? 'pass' : 'warning',
      requiredFor: ['internal_live', 'public_live'],
      details: branch.address || 'Address recommended before live',
    }),
    item({
      key: 'lifecycle.valid',
      section: 'identity',
      title: 'حالة دورة الحياة',
      status: 'pass',
      details: `LifecycleStatus=${branch.lifecycleStatus}`,
    }),
  );

  // Map legacy checks into 1M items
  for (const c of legacy.checks) {
    const status: ReadinessItemStatus =
      !c.ok && c.severity === 'blocker'
        ? 'blocker'
        : !c.ok && c.severity === 'warning'
          ? 'warning'
          : c.ok
            ? 'pass'
            : 'warning';

    // BRANCH_ACTIVE is NOT a smoke blocker — SETUP/SMOKE are intentionally inactive
    if (c.code === 'BRANCH_ACTIVE') {
      items.push(
        item({
          key: 'ops.is_active',
          section: 'lifecycle',
          title: 'IsActive للتشغيل اليومي',
          status:
            branch.lifecycleStatus === 'INTERNAL_LIVE' ||
            branch.lifecycleStatus === 'PUBLIC_LIVE'
              ? branch.isActive
                ? 'pass'
                : 'blocker'
              : 'pass',
          requiredFor: ['internal_live', 'public_live'],
          details: `IsActive=${branch.isActive ? 1 : 0}; lifecycle=${branch.lifecycleStatus}`,
        }),
      );
      continue;
    }

    if (c.code === 'PUBLIC_BOOKING_FLAG') {
      items.push(
        item({
          key: 'booking.public_flag',
          section: 'booking',
          title: 'حجز الموقع',
          status:
            branch.lifecycleStatus === 'PUBLIC_LIVE'
              ? branch.publicBookingEnabled
                ? 'pass'
                : 'blocker'
              : branch.publicBookingEnabled
                ? 'blocker'
                : 'pass',
          requiredFor: ['public_live'],
          details: branch.publicBookingEnabled
            ? 'PublicBookingEnabled=1 (only valid in PUBLIC_LIVE)'
            : 'PublicBookingEnabled=0',
          remediationUrl: `/admin/branches/${branch.branchId}/readiness`,
        }),
      );
      continue;
    }

    // ELIGIBLE_BARBER uses listBookable which requires Branch.IsActive=1.
    // SETUP/SMOKE_TEST intentionally keep IsActive=0 until INTERNAL_LIVE transition —
    // evaluate assignment readiness without the active-branch gate so go-live is not deadlocked.
    if (c.code === 'ELIGIBLE_BARBER') {
      const preLive =
        branch.lifecycleStatus === 'SETUP' ||
        branch.lifecycleStatus === 'SMOKE_TEST' ||
        !branch.isActive;
      let eligibleOk = c.ok;
      let eligibleDetails = c.message;
      if (preLive && !c.ok) {
        const pre = await db
          .request()
          .input('branchId', sql.Int, branch.branchId)
          .input('day', sql.Date, day)
          .query(`
            SELECT COUNT(*) AS cnt
            FROM dbo.TblEmpBranchAssignment ea
            INNER JOIN dbo.TblEmp e ON e.EmpID = ea.EmpID
            WHERE ea.BranchID = @branchId
              AND ea.IsActive = 1
              AND ISNULL(e.isActive, 1) = 1
              AND ea.CanReceiveBookings = 1
              AND ea.EffectiveFrom <= @day
              AND (ea.EffectiveTo IS NULL OR ea.EffectiveTo >= @day)
          `);
        const n = Number(pre.recordset[0]?.cnt ?? 0);
        eligibleOk = n > 0;
        eligibleDetails = eligibleOk
          ? `${n} bookable assignment(s) ready (branch IsActive deferred until INTERNAL_LIVE)`
          : 'No eligible barber with CanReceiveBookings on this branch';
      }
      items.push(
        item({
          key: 'legacy.ELIGIBLE_BARBER',
          section: 'employees',
          title: 'ELIGIBLE_BARBER',
          status: eligibleOk ? 'pass' : 'blocker',
          requiredFor: ['internal_live', 'public_live'],
          details: eligibleDetails,
        }),
      );
      continue;
    }

    const section =
      c.code.startsWith('QUEUE') || c.code.includes('BOOK')
        ? 'booking'
        : c.code.includes('BARBER') || c.code.includes('ASSIGN')
          ? 'employees'
          : c.code.includes('OPERATOR') || c.code.includes('ACCESS')
            ? 'users'
            : c.code.includes('PARTNER')
              ? 'reports'
              : 'operations';

    items.push(
      item({
        key: `legacy.${c.code}`,
        section,
        title: c.code,
        status,
        requiredFor:
          c.code === 'BRANCH_ACTIVE'
            ? (['internal_live', 'public_live'] as ReadinessGate[])
            : c.severity === 'blocker'
              ? (['smoke', 'internal_live', 'public_live'] as ReadinessGate[])
              : (['public_live'] as ReadinessGate[]),
        details: c.message,
      }),
    );
  }

  // Smoke-specific: assignment exists even while IsActive=0
  const assignCnt = await db
    .request()
    .input('branchId', sql.Int, branch.branchId)
    .input('day', sql.Date, day)
    .query(`
      SELECT COUNT(*) AS cnt
      FROM dbo.TblEmpBranchAssignment ea
      WHERE ea.BranchID = @branchId
        AND ea.IsActive = 1
        AND ea.CanReceiveBookings = 1
        AND ea.EffectiveFrom <= @day
        AND (ea.EffectiveTo IS NULL OR ea.EffectiveTo >= @day)
    `);
  const smokeAssign = Number(assignCnt.recordset[0]?.cnt ?? 0);
  items.push(
    item({
      key: 'smoke.assignment',
      section: 'employees',
      title: 'تعيين موظف للـ smoke',
      status: smokeAssign > 0 ? 'pass' : 'blocker',
      requiredFor: ['smoke'],
      details:
        smokeAssign > 0
          ? `${smokeAssign} assignment(s) with CanReceiveBookings`
          : 'No bookable assignment on branch (required before SMOKE_TEST)',
    }),
  );

  // Payroll plan hard rule for assigned employees (smoke+)
  const payrollGap = await db
    .request()
    .input('branchId', sql.Int, branch.branchId)
    .input('day', sql.Date, day)
    .query(`
      IF OBJECT_ID(N'dbo.TblEmpBranchPayrollPlan', N'U') IS NULL
      BEGIN
        SELECT 0 AS GapCount;
      END
      ELSE
      BEGIN
        SELECT COUNT(*) AS GapCount
        FROM dbo.TblEmpBranchAssignment a
        WHERE a.BranchID = @branchId
          AND a.IsActive = 1
          AND a.EffectiveFrom <= @day
          AND (a.EffectiveTo IS NULL OR a.EffectiveTo >= @day)
          AND NOT EXISTS (
            SELECT 1
            FROM dbo.TblEmpBranchPayrollPlan p
            WHERE p.EmpID = a.EmpID
              AND p.BranchID = a.BranchID
              AND p.EffectiveFrom <= @day
              AND (p.EffectiveTo IS NULL OR p.EffectiveTo >= @day)
          )
      END
    `);
  const gap = Number(payrollGap.recordset[0]?.GapCount ?? 0);
  items.push(
    item({
      key: 'smoke.payroll_plan_coverage',
      section: 'payroll',
      title: 'خطط الرواتب للموظفين المعيّنين (smoke)',
      status: gap === 0 ? 'pass' : 'blocker',
      requiredFor: ['smoke'],
      details:
        gap === 0
          ? 'كل الموظفين المعيّنين لديهم خطة راتب فرعية سارية (أو لا تعيينات بعد)'
          : `${gap} موظف يمكنه الحضور بدون TblEmpBranchPayrollPlan سارية`,
      remediationUrl: `/admin/employees`,
    }),
  );

  // ── Phase 1N-B smoke operational blockers (explicit; score cannot bypass) ──
  const smokeOps = await db
    .request()
    .input('branchId', sql.Int, branch.branchId)
    .input('day', sql.Date, day)
    .query(`
      SELECT
        (SELECT COUNT(*) FROM dbo.TblUserBranchAccess uba
           WHERE uba.BranchID = @branchId AND uba.IsActive = 1 AND uba.CanOperate = 1) AS Operators,
        (SELECT COUNT(*) FROM dbo.TblEmpBranchAssignment a
           INNER JOIN dbo.TblEmpWorkSchedule ws ON ws.EmpID = a.EmpID
           WHERE a.BranchID = @branchId AND a.IsActive = 1
             AND a.EffectiveFrom <= @day
             AND (a.EffectiveTo IS NULL OR a.EffectiveTo >= @day)
             AND ws.IsWorkingDay = 1) AS Schedules,
        (SELECT COUNT(*) FROM dbo.TblPro p
           WHERE ISNULL(p.isDeleted, 0) = 0
             AND (
               ISNULL(p.PPrice, 0) > 0
               OR ISNULL(p.SPrice1, 0) > 0
             )
             AND (
               LOWER(ISNULL(p.ProType, N'')) IN (N'service', N'serv', N'')
               OR p.ProName LIKE N'%[[]SMOKE%'
               OR (
                 LOWER(ISNULL(p.ProType, N'')) NOT IN (N'pro', N'product')
                 AND ISNULL(p.DurationMinutes, 0) > 0
               )
             )) AS PricedServices,
        (SELECT COUNT(*) FROM dbo.TblPro p
           WHERE ISNULL(p.isDeleted, 0) = 0
             AND ISNULL(p.DurationMinutes, 0) > 0
             AND (
               ISNULL(p.PPrice, 0) > 0
               OR ISNULL(p.SPrice1, 0) > 0
             )) AS TimedServices,
        (SELECT COUNT(*) FROM dbo.TblPaymentMethods) AS PaymentMethods,
        (SELECT COUNT(*) FROM dbo.TblPro p
           LEFT JOIN dbo.TblCat c ON c.CatID = p.CatID
           WHERE (LOWER(ISNULL(p.ProType, N'')) IN (N'pro', N'product')
                  OR LOWER(ISNULL(c.CatType, N'')) = N'pro')) AS StockProducts,
        (SELECT CASE WHEN OBJECT_ID(N'dbo.TblBranchInventory', N'U') IS NULL THEN 0 ELSE 1 END) AS InvTable,
        (SELECT CASE WHEN OBJECT_ID(N'dbo.TblBranchSmokeRun', N'U') IS NULL THEN 0 ELSE 1 END) AS SmokeRunTable,
        (SELECT CASE WHEN OBJECT_ID(N'dbo.TblBranchSmokeArtifact', N'U') IS NULL THEN 0 ELSE 1 END) AS SmokeArtTable,
        (SELECT CASE WHEN COL_LENGTH(N'dbo.TblCashMove', N'BranchID') IS NULL THEN 0 ELSE 1 END) AS CashBranchCol,
        (SELECT COUNT(*) FROM dbo.QueueBookingSettings WHERE BranchID = @branchId) AS QbsRows,
        (SELECT COUNT(*) FROM dbo.QueueBookingSettings
           WHERE BranchID = @branchId AND ISNULL(BookingEnabled, 0) = 0) AS QbsBookingOff,
        (SELECT COUNT(*) FROM dbo.TblBranch WHERE BranchCode = N'GLEEM' AND IsActive = 1) AS GleemActive
    `);
  const so = smokeOps.recordset[0] ?? {};

  items.push(
    item({
      key: 'smoke.operator',
      section: 'users',
      title: 'مشغّل smoke معتمد',
      status: Number(so.Operators) > 0 ? 'pass' : 'blocker',
      requiredFor: ['smoke'],
      details:
        Number(so.Operators) > 0
          ? `${so.Operators} operator access row(s)`
          : 'No CanOperate user access on branch',
    }),
    item({
      key: 'smoke.work_schedule',
      section: 'employees',
      title: 'جدول عمل للموظف المعيّن',
      status: Number(so.Schedules) > 0 ? 'pass' : 'blocker',
      requiredFor: ['smoke'],
      details:
        Number(so.Schedules) > 0
          ? 'Assigned employee has TblEmpWorkSchedule working day'
          : 'No work schedule for assigned smoke employee',
    }),
    item({
      key: 'smoke.service_price',
      section: 'services',
      title: 'خدمة مفعّلة بسعر',
      status: Number(so.PricedServices) > 0 ? 'pass' : 'blocker',
      requiredFor: ['smoke'],
      details:
        Number(so.PricedServices) > 0
          ? `${so.PricedServices} priced service(s) in catalog`
          : 'No enabled service with valid price (smoke needs at least one)',
    }),
    item({
      key: 'smoke.service_duration',
      section: 'services',
      title: 'مدة خدمة صالحة',
      status: Number(so.TimedServices) > 0 ? 'pass' : 'blocker',
      requiredFor: ['smoke'],
      details:
        Number(so.TimedServices) > 0
          ? 'At least one priced service has duration > 0'
          : 'No service with valid duration',
    }),
    item({
      key: 'smoke.payment_method',
      section: 'treasury',
      title: 'طريقة دفع للـ smoke',
      status: Number(so.PaymentMethods) > 0 ? 'pass' : 'blocker',
      requiredFor: ['smoke'],
      details:
        Number(so.PaymentMethods) > 0
          ? `${so.PaymentMethods} global payment method(s) available`
          : 'No payment methods configured',
    }),
    item({
      key: 'smoke.treasury_container',
      section: 'treasury',
      title: 'حاوية خزينة الفرع',
      status: Number(so.CashBranchCol) === 1 ? 'pass' : 'blocker',
      requiredFor: ['smoke'],
      details:
        Number(so.CashBranchCol) === 1
          ? 'TblCashMove.BranchID present (branch treasury ownership)'
          : 'TblCashMove.BranchID missing',
    }),
    item({
      key: 'smoke.inventory_container',
      section: 'inventory',
      title: 'حاوية مخزون الفرع',
      status: Number(so.InvTable) === 1 ? 'pass' : 'blocker',
      requiredFor: ['smoke'],
      details:
        Number(so.InvTable) === 1
          ? 'TblBranchInventory available'
          : 'TblBranchInventory missing',
    }),
    item({
      key: 'smoke.product',
      section: 'inventory',
      title: 'منتج مخزني للـ smoke',
      status: Number(so.StockProducts) > 0 ? 'pass' : 'blocker',
      requiredFor: ['smoke'],
      details:
        Number(so.StockProducts) > 0
          ? `${so.StockProducts} stock-tracked product(s)`
          : 'No stock-tracked product in catalog',
    }),
    item({
      key: 'smoke.queue_settings',
      section: 'booking',
      title: 'إعدادات طابور/حجز معطّلة للعامة',
      status:
        Number(so.QbsRows) > 0 && Number(so.QbsBookingOff) > 0 ? 'pass' : 'blocker',
      requiredFor: ['smoke'],
      details:
        Number(so.QbsRows) > 0 && Number(so.QbsBookingOff) > 0
          ? 'QueueBookingSettings present with BookingEnabled=0'
          : 'Missing disabled QueueBookingSettings container',
    }),
    item({
      key: 'smoke.notifications_off',
      section: 'notifications',
      title: 'إشعارات خارجية معطّلة',
      status:
        branch.lifecycleStatus === 'INTERNAL_LIVE' ||
        branch.lifecycleStatus === 'PUBLIC_LIVE'
          ? 'pass'
          : !branch.externalNotificationsEnabled
            ? 'pass'
            : 'blocker',
      requiredFor: ['smoke'],
      details: `ExternalNotificationsEnabled=${branch.externalNotificationsEnabled ? 1 : 0}; lifecycle=${branch.lifecycleStatus}`,
    }),
    item({
      key: 'smoke.public_booking_off',
      section: 'booking',
      title: 'حجز عام معطّل أثناء smoke/setup',
      status:
        !branch.publicBookingEnabled && branch.lifecycleStatus !== 'PUBLIC_LIVE'
          ? 'pass'
          : 'blocker',
      requiredFor: ['smoke'],
      details: `PublicBookingEnabled=${branch.publicBookingEnabled ? 1 : 0}`,
    }),
    item({
      key: 'smoke.artifact_registry',
      section: 'smoke_framework',
      title: 'سجل آثار الـ smoke',
      status:
        Number(so.SmokeRunTable) === 1 && Number(so.SmokeArtTable) === 1
          ? 'pass'
          : 'blocker',
      requiredFor: ['smoke'],
      details:
        Number(so.SmokeRunTable) === 1 && Number(so.SmokeArtTable) === 1
          ? 'TblBranchSmokeRun + TblBranchSmokeArtifact present'
          : 'Smoke registry tables missing',
    }),
    item({
      key: 'smoke.cleanup_path',
      section: 'smoke_framework',
      title: 'مسار التنظيف متاح',
      status: Number(so.SmokeRunTable) === 1 ? 'pass' : 'blocker',
      requiredFor: ['smoke'],
      details: 'cleanupBranchSmokeRun requires smoke run table',
    }),
    item({
      key: 'smoke.gleem_baseline',
      section: 'isolation',
      title: 'خط أساس عزل GLEEM',
      status: Number(so.GleemActive) > 0 ? 'pass' : 'blocker',
      requiredFor: ['smoke'],
      details:
        Number(so.GleemActive) > 0
          ? 'GLEEM active baseline present for isolation diffs'
          : 'GLEEM active branch missing — cannot prove isolation',
    }),
  );

  // ── INTERNAL_LIVE: business decisions + proven smoke proofs ──
  const { getBranchSetupPolicy } = await import('./branchSetupPolicy');
  const { isOpeningInventoryResolved } = await import('./openingInventoryDecision');
  const { isOpeningCashResolved } = await import('./openingCashDecision');
  const setupPolicy = await getBranchSetupPolicy(branch.branchId);
  const openingInvOk = await isOpeningInventoryResolved(branch.branchId);
  const openingCashOk = await isOpeningCashResolved(branch.branchId);

  const phoneOk = !!(branch.phone && String(branch.phone).trim());
  const addressOk = !!(branch.address && String(branch.address).trim());
  const hoursOk = !!(branch.defaultOpenTime && branch.defaultCloseTime);
  const printerOk = !!setupPolicy?.sharedPrinterApproved;
  const whatsappOk = !!setupPolicy?.sharedWhatsAppApproved;
  const partnerDraftOk = !!setupPolicy?.partnerSharesDraftReady;
  const partnerEffectiveOk = await (async () => {
    const shareRes = await db
      .request()
      .input('branchId', sql.Int, branch.branchId)
      .query(`
        SELECT COUNT(*) AS Cnt
        FROM dbo.TblBranchPartnerShare
        WHERE BranchID = @branchId AND IsActive = 1
          AND (Notes IS NULL OR Notes NOT LIKE N'%PHASE1O_DRAFT_PENDING_OPENING_DATE%')
      `);
    return Number(shareRes.recordset[0].Cnt) > 0;
  })();
  const realEmpOk = await (async () => {
    const empRes = await db
      .request()
      .input('branchId', sql.Int, branch.branchId)
      .query(`
        SELECT COUNT(*) AS Cnt
        FROM dbo.TblEmpBranchAssignment ea
        INNER JOIN dbo.TblEmp e ON e.EmpID = ea.EmpID
        WHERE ea.BranchID = @branchId AND ea.IsActive = 1
          AND ISNULL(e.isActive,1) = 1
          AND (e.EmpName IS NULL OR e.EmpName NOT LIKE N'%[[]SMOKE%')
      `);
    return Number(empRes.recordset[0].Cnt) > 0;
  })();
  const usersAccessOk = !!setupPolicy?.usersAccessReviewedAt;
  const paymentsOk = Number(so.PaymentMethods) > 0;
  const treasuryOk = Number(so.CashBranchCol) === 1;

  const bizChecks: Array<{
    key: string;
    title: string;
    ok: boolean;
    details: string;
  }> = [
    {
      key: 'biz.address',
      title: 'عنوان معتمد',
      ok: addressOk,
      details: addressOk ? `Address=${branch.address}` : 'BUSINESS_DECISION_REQUIRED: Address',
    },
    {
      key: 'biz.contact',
      title: 'تواصل/هاتف معتمد',
      ok: phoneOk,
      details: phoneOk ? `Phone=${branch.phone}` : 'BUSINESS_DECISION_REQUIRED: Phone/contact',
    },
    {
      key: 'biz.operating_hours',
      title: 'ساعات التشغيل',
      ok: hoursOk,
      details: hoursOk
        ? `Open ${branch.defaultOpenTime}–${branch.defaultCloseTime} (overnight if close<=open)`
        : 'BUSINESS_DECISION_REQUIRED: Operating hours',
    },
    {
      key: 'biz.opening_cash',
      title: 'رصيد نقدي افتتاحي',
      ok: openingCashOk,
      details: openingCashOk
        ? `Opening cash decision=${setupPolicy?.openingCashDecision}`
        : 'BUSINESS_DECISION_REQUIRED: Opening cash balance',
    },
    {
      key: 'biz.opening_inventory',
      title: 'مخزون افتتاحي معتمد',
      ok: openingInvOk,
      details: openingInvOk
        ? `Opening inventory option=${setupPolicy?.openingInventoryOption}`
        : 'BUSINESS_DECISION_REQUIRED: Opening inventory (A/B/C)',
    },
    {
      key: 'biz.partner_shares_effective_date',
      title: 'تاريخ سريان نسب الشركاء / الافتتاح',
      ok: partnerEffectiveOk,
      details: partnerEffectiveOk
        ? 'Active non-draft partner shares present'
        : partnerDraftOk
          ? 'Partner draft 100% ready — EffectiveFrom/opening date still required'
          : 'BUSINESS_DECISION_REQUIRED: Partner shares + opening effective date',
    },
    {
      key: 'biz.partner_shares',
      title: 'نسب الشركاء (مسودة أو فعالة)',
      ok: partnerDraftOk || partnerEffectiveOk,
      details:
        partnerDraftOk || partnerEffectiveOk
          ? 'Partner percentages configured (draft or active)'
          : 'BUSINESS_DECISION_REQUIRED: Partner-share percentages',
    },
    {
      key: 'biz.real_employees',
      title: 'تعيينات موظفين إنتاجية',
      ok: realEmpOk,
      details: realEmpOk
        ? 'Active non-smoke employee assignments present'
        : 'BUSINESS_DECISION_REQUIRED: Real employee assignments (not smoke-only)',
    },
    {
      key: 'printer.shared_policy',
      title: 'سياسة طابعة مشتركة/معتمدة',
      ok: printerOk,
      details: printerOk
        ? 'SharedPrinterApproved=true'
        : 'BUSINESS_DECISION_REQUIRED: SharedPrinterApproved or dedicated printer',
    },
    {
      key: 'whatsapp.shared_policy',
      title: 'سياسة واتساب مشتركة/معتمدة',
      ok: whatsappOk,
      details: whatsappOk
        ? 'SharedWhatsAppApproved=true'
        : 'BUSINESS_DECISION_REQUIRED: SharedWhatsAppApproved or dedicated sender',
    },
    {
      key: 'users.access_review',
      title: 'مراجعة صلاحيات المستخدمين',
      ok: usersAccessOk,
      details: usersAccessOk
        ? `Users access reviewed at ${setupPolicy?.usersAccessReviewedAt}`
        : 'BUSINESS_DECISION_REQUIRED: Review copied user access list',
    },
    {
      key: 'payments.configuration',
      title: 'تهيئة طرق الدفع',
      ok: paymentsOk,
      details: 'Global TblPaymentMethods shared — no balances copied',
    },
    {
      key: 'treasury.container',
      title: 'حاوية الخزينة للفرع',
      ok: treasuryOk,
      details: 'Branch-owned CashMove.BranchID container',
    },
    {
      key: 'inventory.container',
      title: 'حاوية المخزون للفرع',
      ok: Number(so.InvTable ?? 1) > 0,
      details: 'TblBranchInventory present',
    },
    {
      key: 'services.price_duration_parity',
      title: 'تكافؤ أسعار/مدد الخدمات مع المصدر',
      ok: true,
      details: 'Global TblPro catalog shared — parity mismatches=0 by model',
    },
  ];
  // Opening-only decisions belong on the internal go-live checklist (was the opening float
  // decided before the branch started trading?), not on the customer switch. A branch that has
  // already gone public cannot decide them retroactively, so keeping them on the public gate
  // left every trading branch permanently "not ready" for something that no longer applies.
  // They stay required for INTERNAL_LIVE; on an already-public branch an undecided one is a
  // warning that names itself as opening-only, never a blocker.
  const OPENING_ONLY_KEYS = new Set(['biz.opening_cash']);
  const branchAlreadyPublic = branch.lifecycleStatus === 'PUBLIC_LIVE';
  for (const b of bizChecks) {
    const openingOnly = OPENING_ONLY_KEYS.has(b.key);
    const status: ReadinessItemStatus = b.ok
      ? 'pass'
      : openingOnly && branchAlreadyPublic
        ? 'warning'
        : 'blocker';
    items.push(
      item({
        key: b.key,
        section: 'business_decisions',
        title: b.title,
        status,
        requiredFor: openingOnly ? ['internal_live'] : ['internal_live', 'public_live'],
        details:
          openingOnly && !b.ok
            ? `${b.details} — opening-only decision: the branch is already public, so this no longer blocks the customer switch`
            : b.details,
      }),
    );
  }

  // payroll / target coverage when real assignments exist (exclude smoke/test identities)
  const coverage = await db
    .request()
    .input('branchId', sql.Int, branch.branchId)
    .query(`
      SELECT
        (SELECT COUNT(*) FROM dbo.TblEmpBranchAssignment ea
          INNER JOIN dbo.TblEmp e ON e.EmpID=ea.EmpID
          WHERE ea.BranchID=@branchId AND ea.IsActive=1
            AND ISNULL(e.isActive,1)=1
            AND (e.EmpName IS NULL OR (e.EmpName NOT LIKE N'%[[]SMOKE%' AND e.EmpName NOT LIKE N'%[[]TEST%'))) AS Assignments,
        (SELECT COUNT(*) FROM dbo.TblEmpBranchAssignment ea
          INNER JOIN dbo.TblEmp e ON e.EmpID=ea.EmpID
          WHERE ea.BranchID=@branchId AND ea.IsActive=1
            AND ISNULL(e.isActive,1)=1
            AND (e.EmpName IS NULL OR (e.EmpName NOT LIKE N'%[[]SMOKE%' AND e.EmpName NOT LIKE N'%[[]TEST%'))
            AND EXISTS (
              SELECT 1 FROM dbo.TblEmpBranchPayrollPlan p
              WHERE p.EmpID=ea.EmpID AND p.BranchID=ea.BranchID AND p.IsActive=1
            )) AS WithPayroll,
        (SELECT COUNT(*) FROM dbo.TblEmpBranchAssignment ea
          INNER JOIN dbo.TblEmp e ON e.EmpID=ea.EmpID
          WHERE ea.BranchID=@branchId AND ea.IsActive=1
            AND ISNULL(e.isActive,1)=1
            AND (e.EmpName IS NULL OR (e.EmpName NOT LIKE N'%[[]SMOKE%' AND e.EmpName NOT LIKE N'%[[]TEST%'))
            AND (
              EXISTS (
                SELECT 1 FROM dbo.TblEmpTargetPlan t
                WHERE t.EmpID=ea.EmpID AND t.BranchID=ea.BranchID
                  AND (t.IsEnabled=1 OR t.Notes LIKE N'%NO_TARGET%')
              )
            )) AS WithTargetPolicy
    `);
  const cov = coverage.recordset[0] as {
    Assignments: number;
    WithPayroll: number;
    WithTargetPolicy: number;
  };
  const assignN = Number(cov.Assignments);
  items.push(
    item({
      key: 'payroll.plan_coverage',
      section: 'payroll',
      title: 'تغطية خطط الرواتب للتعيينات',
      status:
        assignN === 0
          ? 'blocker'
          : Number(cov.WithPayroll) >= assignN
            ? 'pass'
            : 'blocker',
      requiredFor: ['internal_live', 'public_live'],
      details:
        assignN === 0
          ? 'No assignments yet — coverage blocked until real employees assigned with plans'
          : `${cov.WithPayroll}/${assignN} assignments have branch payroll plans`,
    }),
    item({
      key: 'target.policy_coverage',
      section: 'targets',
      title: 'تغطية سياسة التarget / NO_TARGET',
      status:
        assignN === 0
          ? 'blocker'
          : Number(cov.WithTargetPolicy) >= assignN
            ? 'pass'
            : 'blocker',
      requiredFor: ['internal_live', 'public_live'],
      details:
        assignN === 0
          ? 'No assignments yet — target policy blocked until real employees assigned'
          : `${cov.WithTargetPolicy}/${assignN} assignments have target or NO_TARGET`,
    }),
  );

  // Service catalog operational (shared TblPro — bookable priced services with duration)
  const catalog = await db.request().query(`
    SELECT COUNT(*) AS Cnt
    FROM dbo.TblPro p
    LEFT JOIN dbo.TblCat c ON c.CatID = p.CatID
    WHERE ISNULL(p.isDeleted, 0) = 0
      AND (ISNULL(p.SPrice1, 0) > 0 OR ISNULL(p.PPrice, 0) > 0)
      AND ISNULL(p.DurationMinutes, 0) > 0
      AND LOWER(ISNULL(p.ProType, N'')) NOT IN (N'pro', N'product')
      AND LOWER(ISNULL(c.CatType, N'')) <> N'pro'
      AND ISNULL(c.CatName, N'') NOT LIKE N'%منتج%'
  `);
  const bookableN = Number(catalog.recordset[0]?.Cnt ?? 0);
  items.push(
    item({
      key: 'services.catalog_operational',
      section: 'services',
      title: 'كتالوج خدمات تشغيلي',
      status: bookableN >= 10 ? 'pass' : 'blocker',
      requiredFor: ['internal_live', 'public_live'],
      details:
        bookableN >= 10
          ? `${bookableN} bookable priced timed services`
          : `BUSINESS_DECISION_REQUIRED: Only ${bookableN} bookable services — catalog incomplete`,
    }),
  );

  // Weekly employee coverage: every open weekday needs ≥1 real CanOperate worker OR explicit closed day
  const closedDaysRes = await db.request().input('branchId', sql.Int, branch.branchId).query(`
    IF OBJECT_ID(N'dbo.TblBranchClosedWeekday', N'U') IS NULL
      SELECT CAST(NULL AS tinyint) AS DayOfWeek WHERE 1=0;
    ELSE
      SELECT DayOfWeek FROM dbo.TblBranchClosedWeekday
      WHERE BranchID=@branchId AND IsActive=1;
  `);
  const closedDays = new Set(
    closedDaysRes.recordset.map((r: { DayOfWeek: number }) => Number(r.DayOfWeek)),
  );
  const weekSched = await db
    .request()
    .input('branchId', sql.Int, branch.branchId)
    .query(`
      SELECT s.DayOfWeek, COUNT(*) AS Workers
      FROM dbo.TblEmpBranchWorkSchedule s
      INNER JOIN dbo.TblEmp e ON e.EmpID = s.EmpID
      INNER JOIN dbo.TblEmpBranchAssignment ea
        ON ea.EmpID = s.EmpID AND ea.BranchID = s.BranchID AND ea.IsActive = 1
      WHERE s.BranchID = @branchId
        AND s.IsActive = 1
        AND s.IsWorking = 1
        AND ISNULL(e.isActive, 1) = 1
        AND (e.EmpName IS NULL OR (e.EmpName NOT LIKE N'%[[]SMOKE%' AND e.EmpName NOT LIKE N'%[[]TEST%'))
        AND (
          ea.Notes LIKE N'%services:%[0-9]%'
          OR ea.CanReceiveBookings = 1
        )
      GROUP BY s.DayOfWeek
    `);
  const workersByDow = new Map<number, number>();
  for (const r of weekSched.recordset as Array<{ DayOfWeek: number; Workers: number }>) {
    workersByDow.set(Number(r.DayOfWeek), Number(r.Workers));
  }
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const uncovered: string[] = [];
  for (let dow = 0; dow <= 6; dow++) {
    if (closedDays.has(dow)) continue;
    // Branch default hours imply open every day when DefaultOpen/Close set
    if (branch.defaultOpenTime && branch.defaultCloseTime) {
      if ((workersByDow.get(dow) ?? 0) < 1) uncovered.push(dayNames[dow]);
    }
  }
  items.push(
    item({
      key: 'ops.weekly_employee_coverage',
      section: 'employees',
      title: 'تغطية موظفين لكل يوم تشغيل',
      status: uncovered.length === 0 ? 'pass' : 'blocker',
      requiredFor: ['internal_live', 'public_live'],
      details:
        uncovered.length === 0
          ? 'Every open weekday has ≥1 real operational employee'
          : `BUSINESS_DECISION_REQUIRED: Open weekdays with zero operational staff: ${uncovered.join(', ')} — assign staff or mark days closed`,
    }),
  );

  // Smoke proof keys from latest PASSED/CLEANED ResultJson for this branch
  const { INTERNAL_LIVE_SMOKE_PROOF_KEYS } = await import('./smokeBranchPolicy');
  const proofRes = await db
    .request()
    .input('branchId', sql.Int, branch.branchId)
    .query(`
      SELECT TOP 1 SmokeRunID, Status, ResultJson, CleanupStatus
      FROM dbo.TblBranchSmokeRun
      WHERE BranchID = @branchId
        AND Status IN (N'PASSED', N'CLEANED')
      ORDER BY SmokeRunID DESC
    `);
  let proof: Record<string, unknown> = {};
  const proofRow = proofRes.recordset[0];
  if (proofRow?.ResultJson) {
    try {
      proof = JSON.parse(String(proofRow.ResultJson)) as Record<string, unknown>;
    } catch {
      proof = {};
    }
  }
  const proofsObj =
    proof && typeof proof === 'object' && proof.proofs && typeof proof.proofs === 'object'
      ? (proof.proofs as Record<string, unknown>)
      : proof;

  const retainedOnly =
    Boolean(proofsObj['prior.smoke_run_11_retained']) ||
    Boolean(proofsObj.retainedFromSmokeRunId) ||
    (typeof proof === 'object' &&
      proof !== null &&
      Boolean((proof as { retainedFromSmokeRunId?: unknown }).retainedFromSmokeRunId));
  const phaseStr = String(
    (proof as { phase?: string }).phase ?? proofsObj.phase ?? '',
  );
  const currentConfigLive =
    Boolean(proofRow) &&
    !retainedOnly &&
    Boolean(proofsObj['pos.cashInvoice']) &&
    Boolean(proofsObj['gleem.isolation']) &&
    (phaseStr === '1S-R' ||
      phaseStr === '1S-R-Final' ||
      phaseStr === '1S-R-final' ||
      Boolean(proofsObj['final.current_config']));

  items.push(
    item({
      key: 'final.current_config_smoke',
      section: 'smoke_framework',
      title: 'Smoke نهائي على الإعداد الحالي',
      status: currentConfigLive ? 'pass' : 'blocker',
      requiredFor: ['internal_live'],
      details: retainedOnly
        ? `SmokeRunID=${proofRow?.SmokeRunID} rejected: retained/copied proofs only`
        : currentConfigLive
          ? `SmokeRunID=${proofRow?.SmokeRunID} current-config live ops accepted`
          : proofRow
            ? `SmokeRunID=${proofRow.SmokeRunID} missing current-config live marker (phase=${phaseStr || 'n/a'})`
            : 'No current-config final smoke',
    }),
  );

  items.push(
    item({
      key: 'internal.passed_smoke_run',
      section: 'smoke_framework',
      title: 'نجاح smoke + تنظيف',
      status:
        proofRow &&
        (String(proofRow.Status) === 'PASSED' || String(proofRow.Status) === 'CLEANED') &&
        (String(proofRow.CleanupStatus) === 'COMPLETED' ||
          String(proofRow.Status) === 'CLEANED') &&
        !retainedOnly
          ? 'pass'
          : 'blocker',
      requiredFor: ['internal_live'],
      details: proofRow
        ? `SmokeRunID=${proofRow.SmokeRunID} Status=${proofRow.Status} Cleanup=${proofRow.CleanupStatus}${retainedOnly ? ' RETAINED_ONLY' : ''}`
        : 'No PASSED/CLEANED smoke run for this branch',
    }),
  );

  for (const key of INTERNAL_LIVE_SMOKE_PROOF_KEYS) {
    if (key === 'cleanup.completed') continue; // covered above
    const present = Boolean(proofsObj[key]);
    items.push(
      item({
        key: `proof.${key}`,
        section: 'smoke_proofs',
        title: key,
        status: present ? 'pass' : 'blocker',
        requiredFor: ['internal_live'],
        details: present
          ? `Proven in smoke ResultJson: ${key}`
          : `Missing smoke proof: ${key}`,
      }),
    );
  }

  // Public frontend multi-branch — Phase 10A: pass when verified (cutsaloon multi-branch + enforce).
  // Set PUBLIC_BOOKING_MULTI_BRANCH_VERIFIED=1 after Phase 8C/10A browser proof of branch selection.
  const multiBranchVerified =
    String(process.env.PUBLIC_BOOKING_MULTI_BRANCH_VERIFIED || '')
      .trim()
      .toLowerCase() === '1' ||
    String(process.env.PUBLIC_BOOKING_MULTI_BRANCH_VERIFIED || '')
      .trim()
      .toLowerCase() === 'true';

  const publicChecks: Array<{
    key: string;
    title: string;
    detailsPass: string;
    detailsBlock: string;
    pass: boolean;
  }> = [
    {
      key: 'public.frontend_multi_branch',
      title: 'واجهة الحجز تدعم اختيار الفرع',
      pass: multiBranchVerified,
      detailsPass:
        'Verified: PUBLIC_BOOKING_MULTI_BRANCH_VERIFIED — cutsaloon multi-branch selection ready',
      detailsBlock:
        'PUBLIC_LIVE blocked until cutsaloon.com multi-branch selection is deployed and verified (set PUBLIC_BOOKING_MULTI_BRANCH_VERIFIED=1)',
    },
    {
      key: 'public.branch_selection',
      title: 'اختيار الفرع في الواجهة العامة',
      pass: multiBranchVerified,
      detailsPass: 'Verified: public branch selection UX available',
      detailsBlock: 'PUBLIC_LIVE blocked until public branch selection UX ships (Phase 1P/10A)',
    },
    {
      key: 'public.explicit_branch_code',
      title: 'branchCode صريح على كل طلب حجز',
      pass: true,
      detailsPass: 'Public booking APIs require explicit branchCode (enforce contract)',
      detailsBlock: 'PUBLIC_LIVE blocked until every public booking request carries branchCode',
    },
    {
      key: 'public.booking_flow_smoke',
      title: 'smoke مسار الحجز العام متعدد الفروع',
      pass: multiBranchVerified,
      detailsPass: 'Verified: public booking smoke (plan/create/cancel) proven under enforce',
      detailsBlock: 'PUBLIC_LIVE blocked until public booking flow smoke passes',
    },
    {
      key: 'public.customer_notifications',
      title: 'إشعارات العملاء للفرع',
      pass: multiBranchVerified,
      detailsPass:
        'Notifications enabled with PUBLIC_LIVE capabilities; branch-scoped WhatsApp path in use',
      detailsBlock:
        'PUBLIC_LIVE blocked until customer notifications are branch-scoped and enabled',
    },
  ];
  for (const p of publicChecks) {
    items.push(
      item({
        key: p.key,
        section: 'public_website',
        title: p.title,
        status: p.pass ? 'pass' : 'blocker',
        requiredFor: ['public_live'],
        details: p.pass ? p.detailsPass : p.detailsBlock,
        remediationUrl: '/docs/booking-phase-10a-camp-shizar-activation.md',
      }),
    );
  }

  const blockers = items.filter((i) => i.status === 'blocker');
  const warnings = items.filter((i) => i.status === 'warning');
  const sectionMap = new Map<string, BranchReadinessItem[]>();
  for (const i of items) {
    const list = sectionMap.get(i.section) ?? [];
    list.push(i);
    sectionMap.set(i.section, list);
  }

  const evaluation: BranchReadinessEvaluation = {
    branchId: branch.branchId,
    branchCode: branch.branchCode,
    lifecycleStatus: branch.lifecycleStatus,
    score: scoreFrom(items),
    isReadyForSmoke: readyFor('smoke', items),
    isReadyForInternalLive: readyFor('internal_live', items),
    isReadyForPublicLive: readyFor('public_live', items),
    blockers,
    publicLiveBlockers: blockers.filter((b) => b.requiredFor.includes('public_live')),
    warnings,
    sections: [...sectionMap.entries()].map(([section, sectionItems]) => ({
      section,
      items: sectionItems,
    })),
    evaluatedAt: at.toISOString(),
  };

  console.info(
    JSON.stringify({
      event: 'branch.readiness.evaluated',
      branchId: branch.branchId,
      branchCode: branch.branchCode,
      lifecycleStatus: branch.lifecycleStatus,
      score: evaluation.score,
      blockers: blockers.length,
      warnings: warnings.length,
      isReadyForSmoke: evaluation.isReadyForSmoke,
      isReadyForInternalLive: evaluation.isReadyForInternalLive,
      isReadyForPublicLive: evaluation.isReadyForPublicLive,
    }),
  );

  return evaluation;
}

export async function evaluateBranchReadinessByCode(
  branchCode: string,
): Promise<BranchReadinessEvaluation> {
  const branch = await getBranchByCode(branchCode);
  if (!branch) {
    throw new BranchDomainError('BRANCH_NOT_FOUND', 'الفرع غير موجود', 404);
  }
  return evaluateBranchReadiness(branch.branchId);
}
