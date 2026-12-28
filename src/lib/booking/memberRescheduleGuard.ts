/**
 * Preparatory policy for member rescheduling. NOT a route or mutation adapter.
 *
 * All inputs must be server-derived, inside a single transaction after the
 * session, booking, related rows and scheduling locks are acquired. The
 * approved offer must have been authenticated and loaded by the server;
 * never pass a client-supplied evidence object to this function.
 */
import 'server-only';
import {
  BOOKING_TZ, businessDateTimeToEpochMs, isBusinessDateString, isHhmm, shiftBusinessDate,
} from '@/lib/booking/domain/BusinessDate';
import { PUBLIC_CANCELLATION_CUTOFF_MINUTES } from '@/lib/booking/publicBookingCancellationPolicy';

type Evidence = 'clear' | 'blocked' | 'unknown';
type Owner = { tenantId: string; accountId: string; clientId: number; active: boolean };
type Source = {
  tenantId: string;
  clientId: number;
  bookingCode: string;
  branchCode: string;
  status: string;
  dateSource: string;
  startMs: number;
  endMs: number;
  durationMinutes: number;
  /** Server digest of exact retained service/price/duration terms. */
  serviceTermsFingerprint: string;
  /** Server digest of the locked source revision including policy state. */
  sourceRevision: string;
  /** Clear means all paid, converted, voucher, reward and package guards proved absent. */
  financialEligibility: Evidence;
  /** Clear means all add-on/transfer/separate reservation guards proved absent. */
  linkedReservations: Evidence;
};
type Target = {
  tenantId: string;
  branchCode: string;
  barberId: number;
  workDate: string;
  time: string;
  dayOffset: 0 | 1;
  startMs: number;
  endMs: number;
  /** Confirmed means authoritative employee, branch, service, shift and slot eligibility. */
  eligibility: 'confirmed' | 'blocked' | 'unknown';
  serviceTermsFingerprint: string;
};
type ApprovedOffer = {
  tenantId: string;
  accountId: string;
  clientId: number;
  bookingCode: string;
  sourceRevision: string;
  branchCode: string;
  barberId: number;
  workDate: string;
  time: string;
  dayOffset: 0 | 1;
  startMs: number;
  endMs: number;
  serviceTermsFingerprint: string;
  expiresAtMs: number;
};

export type MemberMoveEvidence = {
  nowMs: number;
  /** Loaded from authoritative current branch booking policy, not customer input. */
  minimumNoticeMinutes: number;
  owner: Owner;
  source: Source;
  target: Target;
  approvedOffer: ApprovedOffer;
};

type DenyReason = 'NOT_AUTHORIZED' | 'NOT_EDITABLE' | 'REVIEW_REQUIRED' |
  'OFFER_CHANGED' | 'WINDOW_CLOSED' | 'INVALID_SLOT';
type Result = { ok: true; startMs: number; endMs: number } | { ok: false; reason: DenyReason };
const denied = (reason: DenyReason): Result => ({ ok: false, reason });
const positiveInteger = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const timeValid = (n: unknown): n is number =>
  positiveInteger(n) && n <= 8_640_000_000_000_000;
const uuid = (s: unknown): s is string =>
  typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
const digest = (s: unknown): s is string =>
  typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
const sameId = (a: unknown, b: unknown) => uuid(a) && uuid(b) && a.toLowerCase() === b.toLowerCase();

function matchesCairoClock(startMs: number, target: Target): boolean {
  if (!isBusinessDateString(target.workDate) || !isHhmm(target.time) ||
      (target.dayOffset !== 0 && target.dayOffset !== 1)) return false;
  try {
    const candidate = businessDateTimeToEpochMs({
      businessDate: target.workDate, clockTimeHhmm: target.time, calendarDayOffset: target.dayOffset,
    });
    if (candidate !== startMs) return false;
    const local = new Intl.DateTimeFormat('en-GB', {
      timeZone: BOOKING_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(startMs));
    const part = (type: Intl.DateTimeFormatPartTypes) => local.find(x => x.type === type)?.value;
    return `${part('year')}-${part('month')}-${part('day')}` === shiftBusinessDate(target.workDate, target.dayOffset) &&
      `${part('hour')}:${part('minute')}` === target.time;
  } catch {
    return false;
  }
}

/**
 * Pure, fail-closed gate for a narrowly scoped same-branch, unchanged-service
 * move. Passing this guard alone does NOT authorize database writes.
 */
export function evaluateMemberRescheduleGuard(input: MemberMoveEvidence): Result {
  const { owner, source, target, approvedOffer: offer, nowMs, minimumNoticeMinutes } = input;
  if (!owner || !source || !target || !offer || owner.active !== true ||
      !uuid(owner.accountId) || !sameId(owner.tenantId, source.tenantId) ||
      !sameId(owner.tenantId, target.tenantId) || !positiveInteger(owner.clientId) ||
      source.clientId !== owner.clientId || !sameId(offer.accountId, owner.accountId) ||
      !sameId(offer.tenantId, owner.tenantId) || offer.clientId !== owner.clientId) {
    return denied('NOT_AUTHORIZED');
  }
  if (source.status !== 'confirmed' || source.dateSource !== 'canonical') return denied('NOT_EDITABLE');
  if (source.financialEligibility !== 'clear' || source.linkedReservations !== 'clear' ||
      !digest(source.sourceRevision) || !digest(source.serviceTermsFingerprint) ||
      !positiveInteger(source.durationMinutes) ||
      !timeValid(source.startMs) || !timeValid(source.endMs) ||
      source.endMs - source.startMs !== source.durationMinutes * 60_000) return denied('REVIEW_REQUIRED');

  if (!source.bookingCode || typeof source.bookingCode !== 'string' ||
      !source.branchCode || typeof source.branchCode !== 'string' ||
      source.branchCode !== target.branchCode || target.eligibility !== 'confirmed' ||
      !positiveInteger(target.barberId) || !timeValid(target.startMs) || !timeValid(target.endMs) ||
      target.endMs - target.startMs !== source.durationMinutes * 60_000 ||
      !matchesCairoClock(target.startMs, target)) return denied('INVALID_SLOT');

  if (target.serviceTermsFingerprint !== source.serviceTermsFingerprint ||
      offer.bookingCode !== source.bookingCode || offer.sourceRevision !== source.sourceRevision ||
      offer.branchCode !== target.branchCode || offer.barberId !== target.barberId ||
      offer.workDate !== target.workDate || offer.time !== target.time || offer.dayOffset !== target.dayOffset ||
      offer.startMs !== target.startMs || offer.endMs !== target.endMs ||
      offer.serviceTermsFingerprint !== target.serviceTermsFingerprint ||
      !timeValid(offer.expiresAtMs) || !timeValid(nowMs) || offer.expiresAtMs <= nowMs) {
    return denied('OFFER_CHANGED');
  }

  // Customer move policy is at least as restrictive as the current cancellation
  // cutoff and target-branch notice. Missing policy evidence fails closed.
  if (!Number.isSafeInteger(minimumNoticeMinutes) || minimumNoticeMinutes < 0 ||
      source.startMs - nowMs <= PUBLIC_CANCELLATION_CUTOFF_MINUTES * 60_000 ||
      target.startMs - nowMs <= Math.max(PUBLIC_CANCELLATION_CUTOFF_MINUTES, minimumNoticeMinutes) * 60_000) {
    return denied('WINDOW_CLOSED');
  }
  return { ok: true, startMs: target.startMs, endMs: target.endMs };
}
