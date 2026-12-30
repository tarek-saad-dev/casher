/**
 * Booking Phase 6 — transactional public booking create.
 */
import 'server-only';
import {createHash} from 'node:crypto';
import { getPool, sql } from '@/lib/db';
import {
  PublicBookingSelectionError,
  evaluatePublicBookingSelection,
  type PublicSelectionEvaluation,
  type PublicSelectionMode,
} from '@/lib/booking/publicBookingSelectionEvaluator';
import {
  BOOKING_PLAN_CONTRACT_VERSION,
  buildPlanContentDigest,
  verifyPlanToken,
} from '@/lib/booking/publicBookingPlanFingerprint';
import { resolveBarberPublicImageUrl } from '@/lib/booking/publicBookingBarberPolicy';
import { getBarberNameEnByArabicName } from '@/lib/barberImages';
import {
  PUBLIC_BOOKING_ERROR_CATALOG,
  type PublicBookingErrorCode,
} from '@/lib/booking/publicBookingErrorCatalog';
import {
  buildContractCompatibilityMetadata,
  isPublicBookingEnforceMode,
  logLegacyContractUsed,
  type ContractCompatibilityFlags,
} from '@/lib/booking/publicBookingContractMode';
import {
  acquireBookingAppLock,
  anyBarberAssignmentLockResource,
  empIntervalLockResource,
  hashServiceSet,
  BookingCreateLockError,
} from '@/lib/booking/publicBookingCreateLocks';
import {
  buildCreateRequestFingerprint,
  claimIdempotencyKeyAutonomous,
  completeIdempotencySuccess,
  ensurePublicBookingCreateIdempotencyTable,
  markIdempotencyFailed,
  markIdempotencyNotificationSent,
  IdempotencyConflictError,
} from '@/lib/booking/publicBookingCreateIdempotency';
import {
  assertEmployeeIntervalAvailable,
  ScheduleConflictError,
} from '@/lib/scheduleIntegrity';
import {
  generateBookingCode,
  getGlobalTimingDefaults,
  isUsableCustomerPhone,
  isValidDate,
  isValidPhone,
  isValidTime,
  normalizePublicBookingPhone,
  PLACEHOLDER_CUSTOMER_PHONES,
  upsertCustomer,
} from '@/lib/publicBookingHelpers';
import { scheduleBookingWhatsAppAfterCommit } from '@/lib/bookingPostCommitNotification';
import { scheduleBookingTeamGroupNotify } from '@/lib/bookingGroupWhatsAppNotify';
import { scheduleStaffBookingPush } from '@/lib/employee-portal/staffBookingPush';
import { invalidatePublicBookingAvailabilityCache } from '@/lib/booking/publicBookingAvailability';
import { ensureBookingPublicWorkDateColumns } from '@/lib/booking/ensureBookingPublicWorkDateColumns';
import type { SchedulingPortHooks } from '@/apps/booking/internal/schedulingPortAdapter';
import {
  bridgeAcquireAnyBarberLock,
  bridgeAcquireEmpIntervalLock,
  bridgeAssertEmployeeFree,
  bridgeCommitOccupancy,
  bridgePublishCreatedEvent,
  bridgeUpsertCustomer,
} from '@/lib/booking/schedulingPortLegacyBridge';
import {
  appendBookingDiagnosticNote,
  evaluateCustomerIdentityForBooking,
  isTestOrSmokeCustomerName,
  maskPhoneForLog,
  resolveBookingCreatePath,
  shouldPersistSubmittedCustomerName,
} from '@/lib/booking/customerIdentityGuard';

const MAX_NOTES = 500;
const MAX_SERVICES = 20;
const MAX_NAME = 80;
const CODE_ATTEMPTS = 5;

/**
 * Verifier-only test hooks.  These can only be armed by an exported setter that
 * requires BOOKING_PHASE_6C_VERIFIER=enabled, so public production requests can
 * never activate them.
 */
type BookingCreateTestHooks = {
  generateBookingCode?: () => string;
  postBookingHeadInsert?: (args: {
    bookingId: number;
    transaction: sql.Transaction;
    idempotencyRequestId: number | null;
  }) => Promise<void> | void;
};

let activeTestHooks: BookingCreateTestHooks | null = null;

export function setBookingCreateTestHooks(hooks: BookingCreateTestHooks): void {
  if (process.env.BOOKING_PHASE_6C_VERIFIER !== 'enabled') {
    throw new Error('BOOKING_PHASE_6C_VERIFIER is required to arm test hooks');
  }
  activeTestHooks = hooks;
}

export function clearBookingCreateTestHooks(): void {
  activeTestHooks = null;
}

function generateBookingCodeWithInjection(): string {
  if (activeTestHooks?.generateBookingCode) {
    return activeTestHooks.generateBookingCode();
  }
  return generateBookingCode();
}

async function runPostBookingHeadInsertHook(args: {
  bookingId: number;
  transaction: sql.Transaction;
  idempotencyRequestId: number | null;
}): Promise<void> {
  if (activeTestHooks?.postBookingHeadInsert) {
    await activeTestHooks.postBookingHeadInsert(args);
  }
}

export class PublicBookingCreateError extends Error {
  readonly code: PublicBookingErrorCode;
  readonly metadata: Record<string, unknown>;
  constructor(code: PublicBookingErrorCode, metadata: Record<string, unknown> = {}) {
    super(code);
    this.name = 'PublicBookingCreateError';
    this.code = code;
    this.metadata = metadata;
  }
}

/** A CUT referral code from an invite link, or null. Same shape the POS accepts. */
export function normalizeInviteReferralCode(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 40) return null;
  const code = raw.trim().toUpperCase();
  return /^CUT-[0-9A-F]{24}$/.test(code) ? code : null;
}

export type PlanTokenStatus = 'valid' | 'absent_legacy' | 'expired_revalidated';

export type PublicBookingCreateInput = {
  branchCode?: string | null;
  date?: string | null;
  time?: string | null;
  dayOffset?: unknown;
  serviceIds?: unknown;
  packageId?: unknown;
  addonProIds?: unknown;
  empId?: unknown;
  mode?: unknown;
  planToken?: string | null;
  customer?: { name?: string; phone?: string | null } | null;
  notes?: string | null;
  /**
   * The friend's CUT referral code from an invite link. Saved on the customer when the
   * customer has none yet, so the POS fills it in at payment (it still checks it there).
   */
  referralCode?: string | null;
  clientRequestId?: string | null;
  idempotencyKeyHeader?: string | null;
  previewQueryParam?: string | null;
  /** When set, skip WhatsApp (smoke). */
  suppressNotification?: boolean;
  /** Verifier-only internal preview auth. Public routes must never pass this. */
  auth?: { userId: number; canOperate?: boolean } | null;
  /** Verifier-only purpose override. Defaults to public_booking. */
  purpose?: 'public_booking' | 'internal_preview';
  /** Persisted Bookings.Source — public stays online; ops/admin set by authenticated route. */
  bookingSource?: 'online' | 'operations' | 'admin';
  /**
   * Internal staff lead channel (admin bookings/new).
   * Only honored when purpose=internal_preview and bookingSource is admin|operations.
   * Persisted as Bookings.Source when valid; public callers must not set this.
   */
  leadSource?: 'phone' | 'whatsapp' | 'website' | 'admin' | 'walk_in' | null;
  /** Optional 5-minute slot hold key to consume on success (Phase G). */
  holdKey?: string | null;
  /** Internal server-derived digest of the ephemeral scoped hold capability. Never request body. */
  scopedHoldHolderDigest?: string | null;
  /** DRVO-004 extracted scheduling port hooks (composition root). */
  schedulingPortHooks?: SchedulingPortHooks;
  /** When true, emit PlatformOutbox only — no legacy WhatsApp notify row. */
  useExtractedEventDelivery?: boolean;
  /** DRVO-019: tenant resolved by the route; branch, services and barber must belong to it. */
  expectedTenantId?: string | null;
  /** Internal-only exact legacy staff bridge; never mapped from public request JSON. */
  staffLegacyExistingClientId?: number;
  staffLegacyExpectedEndTime?: string|null;
};

export type PublicBookingCreateResult = {
  httpStatus: 201;
  body: {
    ok: true;
    booking: Record<string, unknown>;
    meta: {
      idempotentReplay: boolean;
      planTokenStatus: PlanTokenStatus;
      createdAt: string;
      assignmentStrategy: string;
    };
    message: string;
    whatsapp?: { scheduled: boolean; skipped: boolean; reason: string };
    compatibility?: ContractCompatibilityFlags;
  };
};

function nextDate(ymd: string): string {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

function formatCairoHhmm(epochMs: number, timezone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date(epochMs));
    const h = parts.find((p) => p.type === 'hour')?.value ?? '00';
    const m = parts.find((p) => p.type === 'minute')?.value ?? '00';
    return `${h}:${m}`;
  } catch {
    const d = new Date(epochMs);
    return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
  }
}

function normalizeMode(raw: unknown, empId: number | null): PublicSelectionMode {
  const m = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (m === 'any_barber' || m === 'nearest') return 'any_barber';
  if (m === 'specific_barber' || m === 'specific') {
    if (!empId) throw new PublicBookingCreateError('BARBER_NOT_FOUND');
    return 'specific_barber';
  }
  return empId ? 'specific_barber' : 'any_barber';
}

const INTERNAL_LEAD_SOURCES = new Set([
  'phone',
  'whatsapp',
  'website',
  'admin',
  'walk_in',
]);

/**
 * Resolve Bookings.Source for insert.
 * Public: always bookingSource (online).
 * Internal admin/ops: optional leadSource (phone/whatsapp/…) when valid; else bookingSource.
 */
export function resolvePersistedBookingSource(input: {
  purpose?: 'public_booking' | 'internal_preview';
  bookingSource?: 'online' | 'operations' | 'admin';
  leadSource?: string | null;
}): string {
  const isInternal =
    input.purpose === 'internal_preview' &&
    (input.bookingSource === 'admin' || input.bookingSource === 'operations');
  if (isInternal) {
    const lead = String(input.leadSource ?? '').trim().toLowerCase();
    if (INTERNAL_LEAD_SOURCES.has(lead)) return lead;
  }
  return input.bookingSource ?? 'online';
}

function parseOptionalEmpId(raw: unknown): number | null {
  if (raw == null || raw === '') return null;
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new PublicBookingCreateError('BARBER_NOT_FOUND');
  return n;
}

function validatePlanTokenAgainstRequest(
  token: string,
  args: {
    branchCode: string;
    workDate: string;
    time: string;
    dayOffset: 0 | 1;
    serviceIds: number[];
    mode: PublicSelectionMode;
    empId: number | null;
    totalDurationMinutes: number;
    subtotal: number;
    packageId?: number | null;
    addonProIds?: number[];
  },
): PlanTokenStatus {
  const verified = verifyPlanToken(token);
  if (!verified.ok) {
    if (verified.reason === 'expired') {
      throw new PublicBookingCreateError('PLAN_TOKEN_EXPIRED');
    }
    throw new PublicBookingCreateError('PLAN_TOKEN_INVALID');
  }
  const p = verified.payload;
  const expectedFp = buildPlanContentDigest({
    contractVersion: BOOKING_PLAN_CONTRACT_VERSION,
    branchCode: args.branchCode,
    serviceIds: args.serviceIds,
    mode: args.mode,
    empId: args.mode === 'specific_barber' ? args.empId : null,
    workDate: args.workDate,
    time: args.time,
    dayOffset: args.dayOffset,
    totalDurationMinutes: args.totalDurationMinutes,
    subtotal: args.subtotal,
    packageId: args.packageId ?? null,
    addonProIds: args.addonProIds ?? [],
  });
  const tokenPackageId = p.packageId == null ? null : Number(p.packageId);
  const tokenAddons = Array.isArray(p.addonProIds)
    ? (p.addonProIds as unknown[]).map(Number)
    : [];
  const same =
    String(p.contractVersion) === BOOKING_PLAN_CONTRACT_VERSION &&
    String(p.branchCode) === args.branchCode &&
    String(p.workDate) === args.workDate &&
    String(p.time) === args.time &&
    Number(p.dayOffset) === args.dayOffset &&
    String(p.mode) === args.mode &&
    Number(p.totalDurationMinutes) === args.totalDurationMinutes &&
    Number(p.subtotal) === args.subtotal &&
    String(p.fingerprint) === expectedFp &&
    JSON.stringify(p.serviceIds) === JSON.stringify(args.serviceIds) &&
    (tokenPackageId ?? null) === (args.packageId ?? null) &&
    JSON.stringify(tokenAddons) === JSON.stringify(args.addonProIds ?? []) &&
    (args.mode === 'specific_barber'
      ? Number(p.empId) === args.empId
      : p.empId == null || p.empId === null);

  if (!same) {
    throw new PublicBookingCreateError('PLAN_TOKEN_REQUEST_MISMATCH');
  }
  return 'valid';
}

function buildPublicResponse(args: {
  evaluation: PublicSelectionEvaluation;
  bookingId: number;
  bookingCode: string;
  selectedEmpId: number;
  selectedNameAr: string;
  assignmentStrategy: string;
  calendarDate: string;
  endTimeHhmm: string;
  idempotentReplay: boolean;
  planTokenStatus: PlanTokenStatus;
  createdAt: string;
  bookingAccessToken?: string;
  compatibility?: ContractCompatibilityFlags | null;
}): PublicBookingCreateResult['body'] {
  const e = args.evaluation;
  const branch = e.branchContext;
  return {
    ok: true,
    booking: {
      id: args.bookingId,
      code: args.bookingCode,
      status: 'confirmed',
      branch: {
        branchCode: branch.branchCode,
        branchName: branch.branchName,
        address: branch.address,
        phone: branch.phone,
      },
      barber: {
        empId: args.selectedEmpId,
        nameAr: args.selectedNameAr,
        nameEn:
          args.evaluation.specificBarber?.nameEn ??
          getBarberNameEnByArabicName(args.selectedNameAr),
        imageUrl:
          args.evaluation.specificBarber?.imageUrl ??
          resolveBarberPublicImageUrl(null, args.selectedNameAr),
      },
      assignmentStrategy: args.assignmentStrategy,
      date: e.workDate,
      calendarDate: args.calendarDate,
      time: e.requestedTime,
      dayOffset: e.requestedDayOffset,
      startDateTime: e.startDateTime,
      endDateTime: e.endDateTime,
      endTime: args.endTimeHhmm,
      services: e.selectedServices.map((s) => ({
        serviceId: s.serviceId,
        nameAr: s.nameAr,
        nameEn: s.nameEn,
        price: s.price,
        durationMinutes: s.durationMinutes,
      })),
      totalDurationMinutes: e.totalDurationMinutes,
      subtotal: e.subtotal,
      discount: 0,
      total: e.subtotal,
      currency: 'EGP',
      pricingScope: e.pricingScope,
      package: e.packageBooking
        ? {
            packageId: e.packageBooking.packageId,
            nameEn: e.packageBooking.nameEn,
            nameAr: e.packageBooking.nameAr,
            packagePrice: e.packageBooking.packagePrice,
            requiredServiceIds: e.packageBooking.requiredServiceIds,
            addonProIds: e.packageBooking.addonProIds,
            addonTotal: e.packageBooking.addonTotal,
            total: e.packageBooking.totalPrice,
          }
        : null,
      ...(args.bookingAccessToken
        ? { bookingAccessToken: args.bookingAccessToken }
        : {}),
    },
    meta: {
      idempotentReplay: args.idempotentReplay,
      planTokenStatus: args.planTokenStatus,
      createdAt: args.createdAt,
      assignmentStrategy: args.assignmentStrategy,
    },
    ...(args.compatibility ? { compatibility: args.compatibility } : {}),
    message: 'تم تأكيد الحجز بنجاح',
  };
}

/**
 * Create a public booking under SERIALIZABLE + applocks.
 * Notifications run only after commit; never inside the SQL transaction.
 */
export async function createPublicBooking(
  input: PublicBookingCreateInput,
): Promise<PublicBookingCreateResult> {
  const isInternalPreview =
    input.purpose === 'internal_preview' && !!input.auth?.userId;

  const staffBridge=input.staffLegacyExistingClientId!==undefined;
  if(staffBridge){
    const {cutScopedClaimsRequested}=await import('@/lib/booking/claims/cutScopedClaimsPolicy');
    if(!isInternalPreview||input.auth?.canOperate!==true||!input.expectedTenantId||!cutScopedClaimsRequested(input.expectedTenantId)||
      input.schedulingPortHooks?.tenantId.toLowerCase()!==input.expectedTenantId.toLowerCase()||
      !Number.isSafeInteger(input.staffLegacyExistingClientId)||Number(input.staffLegacyExistingClientId)<=0||input.referralCode||!input.clientRequestId)
      throw new PublicBookingCreateError('INVALID_CUSTOMER');
  }
  const customerName = String(input.customer?.name ?? '').trim();
  if (customerName.length < 2 || customerName.length > MAX_NAME) {
    throw new PublicBookingCreateError('INVALID_CUSTOMER');
  }
  const rawPhone = String(input.customer?.phone ?? '');
  let customerPhone = normalizePublicBookingPhone(rawPhone);
  if (!customerPhone || !isValidPhone(customerPhone)) {
    // Only a genuinely blank staff phone is optional. Do not silently replace
    // a non-empty, malformed number with a smoke placeholder and lose it.
    if (isInternalPreview && !rawPhone.trim()) {
      customerPhone = [...PLACEHOLDER_CUSTOMER_PHONES][0]!;
    } else {
      throw new PublicBookingCreateError('INVALID_CUSTOMER_PHONE');
    }
  }

  const notes = (input.notes ?? '').toString().trim();
  if (notes.length > MAX_NOTES) {
    throw new PublicBookingCreateError('INVALID_NOTES');
  }

  let empIdRaw = parseOptionalEmpId(input.empId);
  const modeHint = normalizeMode(input.mode, empIdRaw);
  // Policy: any_barber ignores client empId (server selects under lock).
  if (modeHint === 'any_barber') empIdRaw = null;

  const idempotencyKey = (
    input.clientRequestId?.trim() ||
    input.idempotencyKeyHeader?.trim() ||
    ''
  ).slice(0, 128);

  const hasPlanTokenEarly = !!(input.planToken && String(input.planToken).trim());
  const hasIdempotencyEarly = !!idempotencyKey;
  // Staff/internal create is not the public plan→create contract.
  if (!isInternalPreview && isPublicBookingEnforceMode()) {
    if (!hasPlanTokenEarly) {
      throw new PublicBookingCreateError('PLAN_TOKEN_REQUIRED');
    }
    if (!hasIdempotencyEarly) {
      throw new PublicBookingCreateError('IDEMPOTENCY_KEY_REQUIRED');
    }
  } else if (!isInternalPreview && (!hasPlanTokenEarly || !hasIdempotencyEarly)) {
    logLegacyContractUsed({
      routeFamily: 'create',
      missingRequirement:
        !hasPlanTokenEarly && !hasIdempotencyEarly
          ? 'both'
          : !hasPlanTokenEarly
            ? 'planToken'
            : 'idempotencyKey',
    });
  }
  const createCompatibility = isInternalPreview
    ? undefined
    : buildContractCompatibilityMetadata({
        missingPlanToken: !hasPlanTokenEarly,
        missingIdempotencyKey: !hasIdempotencyEarly,
      });

  // Normalize selection fields for fingerprint before availability (idempotent replay).
  const { parsePublicServiceIdsParam } = await import(
    '@/lib/booking/publicBookingBarberPolicy'
  );
  const workDateEarly = String(input.date ?? '').trim();
  const timeEarly = String(input.time ?? '').trim();
  if (!workDateEarly || !isValidDate(workDateEarly)) {
    throw new PublicBookingCreateError('INVALID_DATE');
  }
  if (!timeEarly || !isValidTime(timeEarly)) {
    throw new PublicBookingCreateError('INVALID_TIME');
  }
  const dayOffsetEarly =
    input.dayOffset === 0 || input.dayOffset === '0'
      ? 0
      : input.dayOffset === 1 || input.dayOffset === '1'
        ? 1
        : null;
  if (dayOffsetEarly == null) {
    throw new PublicBookingCreateError('INVALID_DAY_OFFSET');
  }
  const hasPackage =
    input.packageId != null &&
    String(input.packageId).trim() !== '' &&
    Number(input.packageId) > 0;

  let earlyServiceIds: number[] = [];
  let earlyAddonIds: number[] = [];
  if (hasPackage) {
    if (input.serviceIds != null && String(input.serviceIds).trim() !== '') {
      const parsedServices =
        typeof input.serviceIds === 'string'
          ? parsePublicServiceIdsParam(input.serviceIds)
          : parsePublicServiceIdsParam(
              (Array.isArray(input.serviceIds) ? input.serviceIds : [])
                .map(String)
                .join(','),
            );
      if (parsedServices.ok) earlyServiceIds = parsedServices.ids;
    }
    if (input.addonProIds != null && String(input.addonProIds).trim() !== '') {
      const parsedAddons =
        typeof input.addonProIds === 'string'
          ? parsePublicServiceIdsParam(input.addonProIds)
          : parsePublicServiceIdsParam(
              (Array.isArray(input.addonProIds) ? input.addonProIds : [])
                .map(String)
                .join(','),
            );
      if (parsedAddons.ok) earlyAddonIds = parsedAddons.ids;
    }
  } else {
    const parsedServices =
      typeof input.serviceIds === 'string'
        ? parsePublicServiceIdsParam(input.serviceIds)
        : parsePublicServiceIdsParam(
            (Array.isArray(input.serviceIds) ? input.serviceIds : [])
              .map(String)
              .join(','),
          );
    if (!parsedServices.ok || parsedServices.ids.length === 0) {
      throw new PublicBookingCreateError('SERVICE_NOT_AVAILABLE_AT_BRANCH');
    }
    earlyServiceIds = parsedServices.ids;
  }
  if (!input.branchCode || !String(input.branchCode).trim()) {
    throw new PublicBookingCreateError('BRANCH_REQUIRED');
  }
  const branchCodeEarly = String(input.branchCode).trim().toUpperCase();

  const canonicalRequestFingerprint = buildCreateRequestFingerprint({
    contractVersion: BOOKING_PLAN_CONTRACT_VERSION,
    branchCode: branchCodeEarly,
    workDate: workDateEarly,
    time: timeEarly,
    dayOffset: dayOffsetEarly,
    serviceIds: earlyServiceIds,
    mode: modeHint,
    empId: modeHint === 'specific_barber' ? empIdRaw : null,
    customerPhone,
    packageId: hasPackage ? Number(input.packageId) : null,
    addonProIds: earlyAddonIds,
  });

  const requestFingerprint=staffBridge?createHash('sha256').update(canonicalRequestFingerprint+'\0'+JSON.stringify({
    tenantId:input.expectedTenantId,existingClientId:input.staffLegacyExistingClientId,assertedEnd:input.staffLegacyExpectedEndTime??null,leadSource:input.leadSource,notes,
  })).digest('hex'):canonicalRequestFingerprint;

  // Early idempotency — before availability precheck
  if (idempotencyKey) {
    await ensurePublicBookingCreateIdempotencyTable();
    const dbEarly = await getPool();
    const existing = await dbEarly
      .request()
      .input('key', sql.NVarChar(128), idempotencyKey)
      .query(`
        SELECT TOP 1
          RequestFingerprint, Status, ResponseJson,
          CAST(NotificationSent AS BIT) AS NotificationSent
        FROM dbo.TblPublicBookingCreateRequest
        WHERE IdempotencyKey = @key
      `);
    const row = existing.recordset[0] as
      | {
          RequestFingerprint: string;
          Status: string;
          ResponseJson: string | null;
          NotificationSent: boolean;
        }
      | undefined;

    if (row) {
      if (row.RequestFingerprint !== requestFingerprint) {
        throw new PublicBookingCreateError('IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_REQUEST');
      }
      if (row.Status === 'COMPLETED' && row.ResponseJson) {
        const body = JSON.parse(row.ResponseJson) as PublicBookingCreateResult['body'];
        body.meta = {
          ...body.meta,
          idempotentReplay: true,
          planTokenStatus: input.planToken ? 'valid' : 'absent_legacy',
          createdAt: body.meta?.createdAt ?? new Date().toISOString(),
          assignmentStrategy: String(
            body.meta?.assignmentStrategy ?? body.booking?.assignmentStrategy ?? '',
          ),
        };
        return {
          httpStatus: 201,
          body: {
            ...body,
            ...(createCompatibility ? { compatibility: createCompatibility } : {}),
            whatsapp: {
              scheduled: false,
              skipped: true,
              reason: row.NotificationSent
                ? 'idempotent_replay'
                : 'idempotent_replay_no_prior_notify',
            },
          },
        };
      }
      if (row.Status === 'PENDING') {
        throw new PublicBookingCreateError('IDEMPOTENCY_REQUEST_IN_PROGRESS');
      }
      // FAILED → continue and reclaim in TX
    }
  }

  const evalPurpose =
    input.purpose === 'internal_preview' && input.auth?.userId
      ? 'internal_preview'
      : 'create_precheck';
  let precheck: PublicSelectionEvaluation;
  try {
    precheck = await evaluatePublicBookingSelection({
      branchCode: input.branchCode,
      date: input.date,
      time: input.time,
      dayOffset: input.dayOffset,
      serviceIds: input.serviceIds,
      packageId: input.packageId,
      addonProIds: input.addonProIds,
      empId: empIdRaw,
      mode: modeHint,
      purpose: evalPurpose,
      previewQueryParam: input.previewQueryParam,
      auth: input.auth,
      expectedTenantId: input.expectedTenantId,
    });
  } catch (err) {
    if (err instanceof PublicBookingSelectionError) {
      throw new PublicBookingCreateError(err.code, err.metadata);
    }
    throw err;
  }

  const holdKey = typeof input.holdKey === 'string' ? input.holdKey.trim() : '';
  const allowHeldSlotRetry =
    !!holdKey &&
    (precheck.availabilityCode === 'HOLD_CONFLICT' ||
      precheck.availabilityCode === 'SLOT_UNAVAILABLE');

  if (!precheck.available && !allowHeldSlotRetry) {
    const code = (precheck.availabilityCode ?? 'SLOT_UNAVAILABLE') as PublicBookingErrorCode;
    throw new PublicBookingCreateError(code, precheck.safeMetadata);
  }

  if (precheck.selectedServices.length > MAX_SERVICES) {
    throw new PublicBookingCreateError('SERVICE_NOT_AVAILABLE_AT_BRANCH');
  }

  let planTokenStatus: PlanTokenStatus = 'absent_legacy';
  if (input.planToken && String(input.planToken).trim()) {
    planTokenStatus = validatePlanTokenAgainstRequest(String(input.planToken).trim(), {
      branchCode: precheck.branchContext.branchCode,
      workDate: precheck.workDate,
      time: precheck.requestedTime,
      dayOffset: precheck.requestedDayOffset,
      serviceIds: precheck.selectedServices.map((s) => s.serviceId),
      mode: precheck.mode,
      empId: precheck.specificBarber?.empId ?? null,
      totalDurationMinutes: precheck.totalDurationMinutes,
      subtotal: precheck.subtotal,
      packageId: precheck.packageBooking?.packageId ?? null,
      addonProIds: precheck.packageBooking?.addonProIds ?? [],
    });
  }

  await ensurePublicBookingCreateIdempotencyTable();
  await ensureBookingPublicWorkDateColumns();

  // Preload timing defaults before TX (avoid mid-TX pool chatter on cache miss)
  await getGlobalTimingDefaults();

  // Refresh branch + services before opening write TX (not final busy guarantee)
  const { resolveSelectedBookingServices } = await import(
    '@/lib/booking/bookingServiceDuration'
  );
  const { resolvePublicBookingBranchContext } = await import(
    '@/lib/booking/publicBookingBranchContext'
  );
  const createPurpose = input.purpose === 'internal_preview' ? 'internal_preview' : 'public_booking';
  const branchNow = await resolvePublicBookingBranchContext({
    branchCode: precheck.branchContext.branchCode,
    purpose: createPurpose,
    auth: input.auth,
    expectedTenantId: input.expectedTenantId,
  });
  if (
    !branchNow.bookingEnabled ||
    (createPurpose === 'public_booking' && !branchNow.publicBookingEnabled)
  ) {
    throw new PublicBookingCreateError('BRANCH_BOOKING_DISABLED');
  }

  try {
    const { assertNoHoldConflict } = await import('@/lib/booking/bookingHold');
    const holdEmpId = Number(
      precheck.specificBarber?.empId ?? input.empId ?? 0,
    );
    if (holdEmpId > 0 && precheck.startDateTime && precheck.endDateTime) {
      await assertNoHoldConflict({
        empId: holdEmpId,
        startAt: new Date(precheck.startDateTime),
        endAt: new Date(precheck.endDateTime),
        excludeHoldKey: holdKey || null,
      });
    }
  } catch (holdErr) {
    if (
      holdErr &&
      typeof holdErr === 'object' &&
      'code' in holdErr &&
      (holdErr as { code: string }).code === 'HOLD_CONFLICT'
    ) {
      throw new PublicBookingCreateError('HOLD_CONFLICT');
    }
    throw holdErr;
  }

  let servicesNow: {
    services: PublicSelectionEvaluation['selectedServices'];
    totalDurationMinutes: number;
    totalPrice: number;
  };

  if (precheck.packageBooking) {
    const { resolvePublicPackageBooking } = await import('@/lib/booking/packageBooking');
    try {
      const pkgNow = await resolvePublicPackageBooking({
        packageId: precheck.packageBooking.packageId,
        addonProIds: precheck.packageBooking.addonProIds,
        clientServiceIds: precheck.packageBooking.serviceIds,
        branchContext: branchNow,
        bookingDate: precheck.workDate,
      });
      servicesNow = {
        services: pkgNow.services,
        totalDurationMinutes: pkgNow.totalDurationMinutes,
        totalPrice: pkgNow.totalPrice,
      };
      // Refresh metadata note from fresh resolve
      precheck = {
        ...precheck,
        packageBooking: pkgNow,
        selectedServices: pkgNow.services,
        totalDurationMinutes: pkgNow.totalDurationMinutes,
        subtotal: pkgNow.totalPrice,
      };
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err) {
        throw new PublicBookingCreateError(
          (err as { code: PublicBookingErrorCode }).code,
          (err as { metadata?: Record<string, unknown> }).metadata ?? {},
        );
      }
      throw err;
    }
  } else {
    const servicesResolved = await resolveSelectedBookingServices({
      branchContext: branchNow,
      serviceIds: precheck.selectedServices.map((s) => s.serviceId),
    });
    servicesNow = {
      services: servicesResolved.services,
      totalDurationMinutes: servicesResolved.totalDurationMinutes,
      totalPrice: servicesResolved.totalPrice,
    };
  }
  if (
    servicesNow.totalDurationMinutes !== precheck.totalDurationMinutes ||
    servicesNow.totalPrice !== precheck.subtotal
  ) {
    throw new PublicBookingCreateError('PLAN_CREATE_MISMATCH', {
      precheckDuration: precheck.totalDurationMinutes,
      nowDuration: servicesNow.totalDurationMinutes,
      precheckPrice: precheck.subtotal,
      nowPrice: servicesNow.totalPrice,
    });
  }

  const startMs = new Date(precheck.startDateTime!).getTime();
  const endMs = new Date(precheck.endDateTime!).getTime();
  const calendarDate =
    precheck.requestedDayOffset === 1 ? nextDate(precheck.workDate) : precheck.workDate;
  const timezone = branchNow.timezone || 'Africa/Cairo';
  const endTimeHhmm = formatCairoHhmm(endMs, timezone);
  const startTimeStr = `${precheck.requestedTime}:00`;
  const endTimeStr = `${endTimeHhmm}:00`;
  if(staffBridge&&input.staffLegacyExpectedEndTime!=null&&input.staffLegacyExpectedEndTime!==endTimeHhmm)throw new PublicBookingCreateError('PLAN_CREATE_MISMATCH');

  let idempotencyRequestId: number | null = null;
  let notificationAlreadySent = false;

  // Claim outside the booking TX so PENDING survives rollback and markFailed can persist.
  if (idempotencyKey) {
    try {
      const claim = await claimIdempotencyKeyAutonomous({
        idempotencyKey,
        requestFingerprint,
      });
      if (claim.kind === 'replay') {
        notificationAlreadySent = !!claim.row.NotificationSent;
        const body = JSON.parse(claim.row.ResponseJson!) as PublicBookingCreateResult['body'];
        body.meta = {
          ...body.meta,
          idempotentReplay: true,
          planTokenStatus,
          createdAt: body.meta?.createdAt ?? new Date().toISOString(),
          assignmentStrategy: String(
            body.meta?.assignmentStrategy ?? body.booking?.assignmentStrategy ?? '',
          ),
        };
        return {
          httpStatus: 201,
          body: {
            ...body,
            ...(createCompatibility ? { compatibility: createCompatibility } : {}),
            whatsapp: {
              scheduled: false,
              skipped: true,
              reason: notificationAlreadySent
                ? 'idempotent_replay'
                : 'idempotent_replay_no_prior_notify',
            },
          },
        };
      }
      idempotencyRequestId = claim.requestId;
    } catch (err) {
      if (err instanceof IdempotencyConflictError) {
        throw new PublicBookingCreateError(err.code);
      }
      throw err;
    }
  }

  const db = await getPool();
  const transaction = new sql.Transaction(db);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);

  try {
    // Hold the claimed idempotency row for the duration of the write TX.
    if (idempotencyRequestId != null) {
      await new sql.Request(transaction)
        .input('id', sql.BigInt, idempotencyRequestId)
        .query(`
          SELECT RequestID
          FROM dbo.TblPublicBookingCreateRequest WITH (UPDLOCK, HOLDLOCK)
          WHERE RequestID = @id AND Status = N'PENDING'
        `);
    }

    let selectedEmpId: number;
    let selectedNameAr: string;
    let assignmentStrategy: string;

    if (precheck.mode === 'specific_barber') {
      selectedEmpId = precheck.specificBarber!.empId;
      selectedNameAr = precheck.specificBarber!.nameAr;
      assignmentStrategy = 'fixed_barber';
      await bridgeAcquireEmpIntervalLock(input, transaction, selectedEmpId, startMs, endMs);
      await bridgeAssertEmployeeFree(input, transaction, {
        employeeId: selectedEmpId,
        startMs,
        endMs,
        operationalDate: precheck.workDate,
        branchId: branchNow.branchId,
        excludeHoldKey: typeof input.holdKey === 'string' ? input.holdKey : null,
      });
    } else {
      assignmentStrategy = 'server_selected';
      const svcHash = hashServiceSet(precheck.selectedServices.map((s) => s.serviceId));
      await bridgeAcquireAnyBarberLock(
        input,
        transaction,
        branchNow.branchId,
        startMs,
        endMs,
        svcHash,
      );

      const candidates = [...precheck.candidateBarbers].sort((a, b) => a.empId - b.empId);
      if (!candidates.length) {
        throw new PublicBookingCreateError('NO_ELIGIBLE_BARBER');
      }

      let chosen: { empId: number; nameAr: string } | null = null;
      for (const c of candidates) {
        try {
          await bridgeAcquireEmpIntervalLock(input, transaction, c.empId, startMs, endMs);
          await bridgeAssertEmployeeFree(input, transaction, {
            employeeId: c.empId,
            startMs,
            endMs,
            operationalDate: precheck.workDate,
            branchId: branchNow.branchId,
            excludeHoldKey: holdKey || null,
          });
          chosen = c;
          break;
        } catch (err) {
          if (err instanceof BookingCreateLockError) continue;
          if (err instanceof ScheduleConflictError) continue;
          throw err;
        }
      }
      if (!chosen) {
        throw new PublicBookingCreateError('SLOT_UNAVAILABLE');
      }
      selectedEmpId = chosen.empId;
      selectedNameAr = chosen.nameAr;
    }

    const {resolveCutScopedClaimModeInTx,scopedHoldTokenShape,scopedHoldTokenReserved}=await import('@/lib/booking/claims/cutScopedClaimsPolicy');
    const scopedMode=await resolveCutScopedClaimModeInTx(transaction,{
      tenantId:branchNow.tenantId,branchId:branchNow.branchId,empId:selectedEmpId,
    });
    if(scopedMode==='cut_enforce')await bridgeAssertEmployeeFree(input,transaction,{
      employeeId:selectedEmpId,startMs,endMs,operationalDate:precheck.workDate,branchId:branchNow.branchId,
      excludeHoldKey:holdKey||null,installedSchemaOnly:true,
    });
    if((scopedMode==='cut_enforce'&&holdKey&&(!scopedHoldTokenShape(holdKey)||!input.scopedHoldHolderDigest))||
       (scopedMode!=='cut_enforce'&&scopedHoldTokenReserved(holdKey)))throw new PublicBookingCreateError('HOLD_CONFLICT');
    if(staffBridge&&scopedMode!=='cut_enforce')throw new PublicBookingCreateError('INVALID_CUSTOMER');
    const clientId = staffBridge
      ? await (await import('@/lib/booking/claims/scopedStaffBookingCreate')).lockScopedExistingClientInTx(transaction,{clientId:input.staffLegacyExistingClientId!,tenantId:branchNow.tenantId,name:customerName,phone:customerPhone})
      : await bridgeUpsertCustomer(input,transaction,customerName,customerPhone,branchNow.branchId);

    // Final customer-identity guard: never persist a real booking under a smoke/test name.
    const clientSnap = await new sql.Request(transaction)
      .input('tenantId', sql.UniqueIdentifier, branchNow.tenantId)
      .input('clientId', sql.Int, clientId)
      .query(`
        SELECT [Name], Mobile
        FROM dbo.TblClient WITH (UPDLOCK, HOLDLOCK)
        WHERE ClientID = @clientId AND TenantId = @tenantId
      `);
    const linked = clientSnap.recordset[0] as
      | { Name?: string | null; Mobile?: string | null }
      | undefined;
    if (!linked) {
      throw new PublicBookingCreateError('INVALID_CUSTOMER');
    }
    if (
      isUsableCustomerPhone(customerPhone) &&
      normalizePublicBookingPhone(linked.Mobile ?? '') !== customerPhone
    ) {
      // The number in the booking request must actually be stored on the
      // linked customer row. Fail the TX rather than create a phone-less booking.
      console.error('[publicBookingCreate] customer_phone_persist_failed', {
        clientId,
        phoneMasked: maskPhoneForLog(customerPhone),
      });
      throw new PublicBookingCreateError('INVALID_CUSTOMER_PHONE');
    }

    const bookingPath = resolveBookingCreatePath({
      purpose: input.purpose,
      bookingSource: input.bookingSource,
    });
    const identity = evaluateCustomerIdentityForBooking({
      submittedName: customerName,
      storedName: linked.Name ?? null,
      clientId,
      phone: customerPhone,
      bookingPath,
    });

    if (!identity.ok) {
      console.error('[publicBookingCreate] customer_identity_blocked', {
        clientId,
        bookingPath,
        phoneKind: identity.diagnostic.phoneKind,
        phoneMasked: maskPhoneForLog(customerPhone),
        cause: identity.diagnostic.cause,
        causeConfirmed: identity.diagnostic.causeConfirmed,
        previousName: identity.diagnostic.previousName,
      });
      throw new PublicBookingCreateError('INVALID_CUSTOMER');
    }

    // Guarantee: first-time (and every) real booking registers/keeps the submitted
    // name on TblClient — ops workspace, admin create, and public website API alike.
    const nameToPersist = shouldPersistSubmittedCustomerName(customerName)
      ? customerName
      : identity.finalName.trim();
    const storedNameNow =
      linked.Name != null ? String(linked.Name).trim() : '';
    if (
      !staffBridge && nameToPersist.length >= 2 &&
      storedNameNow.localeCompare(nameToPersist, undefined, { sensitivity: 'accent' }) !== 0
    ) {
      await new sql.Request(transaction)
        .input('tenantId', sql.UniqueIdentifier, branchNow.tenantId)
        .input('clientId', sql.Int, clientId)
        .input('name', sql.NVarChar(200), nameToPersist)
        .query(`
          UPDATE dbo.TblClient
          SET [Name] = @name
          WHERE ClientID = @clientId AND TenantId = @tenantId
        `);
    }

    const inviteCode = normalizeInviteReferralCode(input.referralCode);
    if (inviteCode) {
      await new sql.Request(transaction)
        .input('tenantId', sql.UniqueIdentifier, branchNow.tenantId)
        .input('clientId', sql.Int, clientId)
        .input('code', sql.NVarChar(50), inviteCode)
        .query(`
          UPDATE dbo.TblClient
          SET ReferralCode = @code,
              CameFrom = CASE WHEN CameFrom IS NULL OR LTRIM(RTRIM(CameFrom)) = N''
                              THEN N'referral_code' ELSE CameFrom END
          WHERE ClientID = @clientId AND TenantId = @tenantId
            AND (ReferralCode IS NULL OR LTRIM(RTRIM(ReferralCode)) = N'')
        `);
    }

    if (shouldPersistSubmittedCustomerName(customerName)) {
      const verify = await new sql.Request(transaction)
        .input('tenantId', sql.UniqueIdentifier, branchNow.tenantId)
        .input('clientId', sql.Int, clientId)
        .query(`
          SELECT [Name] FROM dbo.TblClient
          WHERE ClientID = @clientId AND TenantId = @tenantId
        `);
      const afterName =
        verify.recordset[0]?.Name != null ? String(verify.recordset[0].Name).trim() : '';
      if (
        afterName.localeCompare(customerName, undefined, { sensitivity: 'accent' }) !== 0 ||
        isTestOrSmokeCustomerName(afterName)
      ) {
        console.error('[publicBookingCreate] customer_name_persist_failed', {
          clientId,
          bookingPath,
          phoneMasked: maskPhoneForLog(customerPhone),
          afterName,
          submittedName: customerName,
        });
        throw new PublicBookingCreateError('INVALID_CUSTOMER');
      }
    }

    let identityDiagNote = '';
    if (identity.diagnostic) {
      const baseNotesForDiag = [
        notes,
        `[p6] workDate=${precheck.workDate};dayOffset=${precheck.requestedDayOffset}`,
        precheck.packageBooking?.metadataNote ?? null,
      ]
        .filter(Boolean)
        .join(' ');
      const appended = appendBookingDiagnosticNote(
        baseNotesForDiag,
        identity.diagnostic,
        MAX_NOTES,
      );
      identityDiagNote = appended.notes;
      if (appended.overflowLog) {
        console.warn('[publicBookingCreate] customer_identity_diag_overflow', {
          diagRef: appended.diagRef,
          clientId,
          bookingPath,
          phoneMasked: maskPhoneForLog(customerPhone),
          detail: appended.overflowLog,
        });
      }
    }

    const notesPersist = (
      identityDiagNote ||
      [
        notes,
        `[p6] workDate=${precheck.workDate};dayOffset=${precheck.requestedDayOffset}`,
        precheck.packageBooking?.metadataNote ?? null,
      ]
        .filter(Boolean)
        .join(' ')
    ).slice(0, MAX_NOTES);

    let bookingCode = generateBookingCodeWithInjection();
    let bookingId: number | null = null;
    const planFp =
      precheck.planFingerprint ??
      (input.planToken ? String(input.planToken).slice(0, 128) : null);
    for (let attempt = 0; attempt < CODE_ATTEMPTS; attempt++) {
      try {
        const ins = await new sql.Request(transaction)
          .input('clientId', sql.Int, clientId)
          .input('empId', sql.Int, selectedEmpId)
          .input('bDate', sql.Date, calendarDate)
          .input('sTime', sql.VarChar, startTimeStr)
          .input('eTime', sql.VarChar, endTimeStr)
          .input('source', sql.NVarChar, resolvePersistedBookingSource(input))
          .input('notes', sql.NVarChar, notesPersist || null)
          .input('code', sql.NVarChar, bookingCode)
          .input('branchId', sql.Int, branchNow.branchId)
          .input('workDate', sql.Date, precheck.workDate)
          .input('dayOffset', sql.TinyInt, precheck.requestedDayOffset)
          .input('absStart', sql.DateTime2, new Date(startMs))
          .input('absEnd', sql.DateTime2, new Date(endMs))
          .input('planFp', sql.NVarChar(128), planFp)
          .input('idemReqId', sql.BigInt, idempotencyRequestId)
          .input('createdBy', sql.Int, input.auth?.userId ?? 0)
          .query(`
            INSERT INTO [dbo].[Bookings]
              (ClientID, AssignedEmpID, BookingDate, StartTime, EndTime,
               Status, Source, Notes, BookingCode, CreatedByUserID, BranchID,
               PublicWorkDate, PublicDayOffset, AbsoluteStartUtc, AbsoluteEndUtc,
               PlanFingerprint, IdempotencyRequestID)
            OUTPUT INSERTED.BookingID
            VALUES
              (@clientId, @empId, @bDate, @sTime, @eTime,
               'confirmed', @source, @notes, @code, @createdBy, @branchId,
               @workDate, @dayOffset, @absStart, @absEnd,
               @planFp, @idemReqId)
          `);
        bookingId = Number(ins.recordset[0].BookingID);
        await runPostBookingHeadInsertHook({
          bookingId,
          transaction,
          idempotencyRequestId,
        });
        break;
      } catch (codeErr: unknown) {
        const msg = String((codeErr as { message?: string })?.message ?? '');
        const num = (codeErr as { number?: number })?.number;
        const isDup =
          msg.includes('BookingCode') ||
          msg.includes('UNIQUE') ||
          msg.includes('duplicate') ||
          num === 2627 ||
          num === 2601;
        if (!isDup || attempt === CODE_ATTEMPTS - 1) {
          if (isDup) throw new PublicBookingCreateError('BOOKING_CODE_GENERATION_FAILED');
          throw codeErr;
        }
        bookingCode = generateBookingCodeWithInjection();
      }
    }
    if (bookingId == null) {
      throw new PublicBookingCreateError('BOOKING_CREATE_FAILED');
    }

    // Verify the actual booking -> tenant-scoped TblClient relationship before
    // commit. A success response must never hide a missing customer or phone.
    const linkCheck = await new sql.Request(transaction)
      .input('bookingId', sql.Int, bookingId)
      .input('tenantId', sql.UniqueIdentifier, branchNow.tenantId)
      .query(`
        SELECT b.ClientID, c.Mobile
        FROM dbo.Bookings b
        INNER JOIN dbo.TblClient c
          ON c.ClientID = b.ClientID AND c.TenantId = @tenantId
        WHERE b.BookingID = @bookingId
      `);
    const savedLink = linkCheck.recordset[0] as
      | { ClientID: number; Mobile: string | null }
      | undefined;
    if (
      !savedLink ||
      Number(savedLink.ClientID) !== clientId ||
      (isUsableCustomerPhone(customerPhone) &&
        normalizePublicBookingPhone(savedLink.Mobile ?? '') !== customerPhone)
    ) {
      console.error('[publicBookingCreate] booking_customer_link_failed', {
        bookingId,
        clientId,
        phoneMasked: maskPhoneForLog(customerPhone),
      });
      throw new PublicBookingCreateError('BOOKING_CREATE_FAILED');
    }

    for (const line of servicesNow.services) {
      await new sql.Request(transaction)
        .input('bId', sql.Int, bookingId)
        .input('proId', sql.Int, line.serviceId)
        .input('eId', sql.Int, selectedEmpId)
        .input('qty', sql.Decimal(18, 2), 1)
        .input('price', sql.Decimal(18, 2), line.price)
        .input('mins', sql.Int, line.durationMinutes)
        .query(`
          INSERT INTO [dbo].[BookingServices]
            (BookingID, ProID, EmpID, Qty, Price, DurationMinutes)
          VALUES (@bId, @proId, @eId, @qty, @price, @mins)
        `);
    }

    const createdAt = new Date().toISOString();
    const { mintBookingAccessToken } = await import('@/lib/booking/publicBookingAccessToken');
    const { token: bookingAccessToken } = mintBookingAccessToken({
      bookingCode,
      normalizedPhone: customerPhone,
    });
    const body = buildPublicResponse({
      evaluation: {
        ...precheck,
        selectedServices: servicesNow.services,
        totalDurationMinutes: servicesNow.totalDurationMinutes,
        subtotal: servicesNow.totalPrice,
        branchContext: {
          ...precheck.branchContext,
          ...branchNow,
        },
      },
      bookingId,
      bookingCode,
      selectedEmpId,
      selectedNameAr,
      assignmentStrategy,
      calendarDate,
      endTimeHhmm,
      idempotentReplay: false,
      planTokenStatus,
      createdAt,
      bookingAccessToken,
      compatibility: createCompatibility,
    });

    if (idempotencyRequestId != null) {
      await completeIdempotencySuccess(transaction, {
        requestId: idempotencyRequestId,
        bookingId,
        bookingCode,
        responseJson: JSON.stringify(body),
      });
    }

    // B6 dual-guard: UNIQUE EmpID+slot claims inside same SERIALIZABLE TX (enforce only).
    try {
      const {
        claimTxFromBookingTransaction,
        enforceClaimOrConvertBookingInTx,
      } = await import('@/lib/booking/claims/slotClaimIntegration');
      if(scopedMode==='cut_enforce'){
        const claimTx=claimTxFromBookingTransaction(transaction);
        if(holdKey){
          const {consumeStrictScopedClaimHoldInTx}=await import('@/lib/booking/claims/strictScopedClaimHold');
          await consumeStrictScopedClaimHoldInTx(transaction,{tenantId:branchNow.tenantId,holderDigest:input.scopedHoldHolderDigest!},{
            holdToken:holdKey,branchId:branchNow.branchId,empId:selectedEmpId,businessDate:precheck.workDate,
            startAt:new Date(startMs),endAt:new Date(endMs),bookingId,expectedClientId:clientId,
          });
        }else{
          const {txClaimBookingInterval}=await import('@/lib/booking/claims/slotClaimOps');
          await txClaimBookingInterval(claimTx,{empId:selectedEmpId,branchId:branchNow.branchId,startAt:new Date(startMs),endAt:new Date(endMs),bookingId});
        }
      }else await enforceClaimOrConvertBookingInTx(
        claimTxFromBookingTransaction(transaction),
        {
          empId: selectedEmpId,
          branchId: branchNow.branchId,
          startAt: new Date(startMs),
          endAt: new Date(endMs),
          bookingId,
          holdToken: holdKey || null,
        },
      );
    } catch (claimErr) {
      const { isSlotClaimConflictError } = await import(
        '@/lib/booking/claims/slotClaimIntegration'
      );
      if (isSlotClaimConflictError(claimErr)) {
        throw new PublicBookingCreateError('SLOT_UNAVAILABLE');
      }
      throw claimErr;
    }

    if (input.useExtractedEventDelivery) {
      await bridgeCommitOccupancy(input, transaction, {
        employeeId: selectedEmpId,
        startMs,
        endMs,
        bookingId,
        locationId: branchNow.branchId,
      });
      await bridgePublishCreatedEvent(input, transaction, {
        bookingId,
        bookingCode,
        idempotencyKey: input.idempotencyKeyHeader,
      });
    }

    await transaction.commit();

    // B6 shadow: post-commit best-effort (legacy locks remain authority).
    try {
      const { shadowClaimOrConvertBooking } = await import(
        '@/lib/booking/claims/slotClaimIntegration'
      );
      await shadowClaimOrConvertBooking({
        empId: selectedEmpId,
        branchId: branchNow.branchId,
        startAt: new Date(startMs),
        endAt: new Date(endMs),
        bookingId,
        holdToken: typeof input.holdKey === 'string' ? input.holdKey : null,
        businessDate: precheck.workDate,
      });
    } catch {
      /* shadow-safe */
    }

    try {
      const { invalidateOnBookingCreated } = await import(
        '@/lib/booking/cache/HotAvailabilityInvalidation'
      );
      await invalidateOnBookingCreated({
        employeeId: selectedEmpId,
        branchId: branchNow.branchId,
        businessDate: precheck.workDate,
        reason: 'public_create',
      });
    } catch {
      /* hot cache optional */
    }

    invalidatePublicBookingAvailabilityCache();
    try {
      const { invalidatePublicBookingBarberRelatedCaches } = await import(
        '@/lib/booking/publicBookingBarbers'
      );
      invalidatePublicBookingBarberRelatedCaches();
    } catch {
      /* optional */
    }

    let whatsapp: PublicBookingCreateResult['body']['whatsapp'] = {
      scheduled: false,
      skipped: true,
      reason: 'none',
    };

    const shouldNotify =
      !input.suppressNotification &&
      !notificationAlreadySent &&
      isUsableCustomerPhone(customerPhone);

    if (shouldNotify && !input.useExtractedEventDelivery) {
      scheduleBookingWhatsAppAfterCommit({
        phone: customerPhone,
        customerName,
        bookingId,
        bookingDate: calendarDate,
        bookingTime: precheck.requestedTime,
        barberName: selectedNameAr,
        services: servicesNow.services.map((s) => s.nameAr),
        branchName: branchNow.branchName,
      });
      whatsapp = { scheduled: true, skipped: false, reason: 'post_commit' };
      if (idempotencyRequestId != null) {
        await markIdempotencyNotificationSent(idempotencyRequestId).catch(() => undefined);
      }
    } else if (!isUsableCustomerPhone(customerPhone)) {
      whatsapp = { scheduled: false, skipped: true, reason: 'placeholder_or_invalid_phone' };
    } else if (input.suppressNotification) {
      whatsapp = { scheduled: false, skipped: true, reason: 'suppressed' };
    }

    // Suppress *all* outbound messages during isolated staging booking proofs.
    // Previously suppressNotification guarded customer WhatsApp but not team groups.
    if (!input.suppressNotification) {
      scheduleBookingTeamGroupNotify({
        eventKey: 'booking.created',
        bookingId,
        customerName,
        bookingDate: calendarDate,
        bookingTime: precheck.requestedTime,
        barberName: selectedNameAr,
        services: servicesNow.services.map((s) => s.nameAr),
        branchName: branchNow.branchName,
        branchId: branchNow.branchId,
      });
      scheduleStaffBookingPush({
        assignedEmpId: selectedEmpId,
        bookingTime: precheck.requestedTime,
        customerName,
        services: servicesNow.services.map((s) => s.nameAr),
        branchName: branchNow.branchName,
      });
    }

    if (holdKey && scopedMode!=='cut_enforce') {
      try {
        const { consumeBookingHold } = await import('@/lib/booking/bookingHold');
        await consumeBookingHold(holdKey);
      } catch {
        /* hold consume best-effort after commit */
      }
    }

    try {
      const { logCreateOutcomeMetric } = await import(
        '@/lib/availability/bookingAvailabilityMetrics'
      );
      logCreateOutcomeMetric({
        ok: true,
        branchId: branchNow.branchId,
        branchCode: branchNow.branchCode,
        empId: selectedEmpId,
        businessDate: calendarDate,
        dayOffset: precheck.requestedDayOffset ?? 0,
        bookingId,
        bookingCode: String(body.booking?.code ?? ''),
        source: input.bookingSource ?? null,
        purpose: input.purpose ?? null,
      });
    } catch {
      /* metrics optional */
    }

    return {
      httpStatus: 201,
      body: { ...body, whatsapp },
    };
  } catch (err) {
    try {
      await transaction.rollback();
    } catch {
      /* ignore */
    }
    try {
      const { logCreateOutcomeMetric } = await import(
        '@/lib/availability/bookingAvailabilityMetrics'
      );
      const code =
        err instanceof PublicBookingCreateError
          ? err.code
          : err instanceof Error
            ? err.message
            : 'BOOKING_CREATE_FAILED';
      logCreateOutcomeMetric({
        ok: false,
        reasonCode: String(code),
        branchCode: input.branchCode ?? null,
        empId: Number(input.empId) > 0 ? Number(input.empId) : null,
        businessDate: typeof input.date === 'string' ? input.date : null,
        dayOffset: Number(input.dayOffset) === 1 ? 1 : 0,
        source: input.bookingSource ?? null,
        purpose: input.purpose ?? null,
      });
    } catch {
      /* metrics optional */
    }
    if (err instanceof IdempotencyConflictError) {
      throw new PublicBookingCreateError(err.code);
    }
    if (err instanceof BookingCreateLockError) {
      await markIdempotencyFailed(idempotencyRequestId, err.code);
      throw new PublicBookingCreateError(err.code);
    }
    if (err instanceof ScheduleConflictError) {
      await markIdempotencyFailed(idempotencyRequestId, 'SLOT_UNAVAILABLE');
      throw new PublicBookingCreateError('SLOT_UNAVAILABLE');
    }
    try {
      const { isSlotClaimConflictError } = await import(
        '@/lib/booking/claims/slotClaimIntegration'
      );
      if (isSlotClaimConflictError(err)) {
        await markIdempotencyFailed(idempotencyRequestId, 'SLOT_UNAVAILABLE');
        throw new PublicBookingCreateError('SLOT_UNAVAILABLE');
      }
    } catch (mapped) {
      if (mapped instanceof PublicBookingCreateError) throw mapped;
    }
    if (err instanceof PublicBookingSelectionError) {
      await markIdempotencyFailed(idempotencyRequestId, err.code);
      throw new PublicBookingCreateError(err.code, err.metadata);
    }
    if (err instanceof PublicBookingCreateError) {
      await markIdempotencyFailed(idempotencyRequestId, err.code);
      throw err;
    }
    console.error('[publicBookingCreate]', err);
    await markIdempotencyFailed(idempotencyRequestId, 'BOOKING_CREATE_FAILED');
    throw new PublicBookingCreateError('BOOKING_CREATE_FAILED');
  }
}

/** Expose catalog message helper for routes. */
export function createErrorMessage(code: PublicBookingErrorCode): string {
  return PUBLIC_BOOKING_ERROR_CATALOG[code]?.messageAr ?? code;
}
