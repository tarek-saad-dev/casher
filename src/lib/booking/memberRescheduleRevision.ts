/** Internal deterministic digest of proven locked source, not authorization or an offer. */
import 'server-only';
import { createHash } from 'node:crypto';
import type { readMemberRescheduleLockedSource } from './memberRescheduleLockedSource';
import { isBusinessDateString } from '@/lib/booking/domain/BusinessDate';

type LockedSource = NonNullable<Awaited<ReturnType<typeof readMemberRescheduleLockedSource>>>;
type Evidence = {
  owner: Omit<LockedSource['owner'], 'active'>;
  booking: LockedSource['booking'];
  serviceRows: LockedSource['serviceRows'];
};
const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const positive = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const uuid = (value: unknown): value is string => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

/** Retained terms exclude only line employee, which the source revision binds separately. */
export function deriveMemberMoveRevision(input: Evidence) {
  const { owner, booking, serviceRows } = input;
  if (!uuid(owner.tenantId) || !uuid(owner.accountId) || !positive(owner.clientId) ||
      !positive(booking.bookingId) || !positive(booking.branchId) || !positive(booking.employeeId) ||
      typeof booking.bookingCode !== 'string' || !booking.bookingCode ||
      typeof booking.branchCode !== 'string' || !booking.branchCode || booking.status !== 'confirmed' ||
      !positive(booking.startMs) || !positive(booking.endMs) ||
      typeof booking.workDate !== 'string' || !isBusinessDateString(booking.workDate) ||
      (booking.dayOffset !== 0 && booking.dayOffset !== 1) || !serviceRows.length) return null;
  const lines = [...serviceRows].sort((a,b) => a.lineId - b.lineId);
  if (new Set(lines.map(x => x.lineId)).size !== lines.length || lines.some(r =>
    !positive(r.lineId) || !positive(r.serviceId) || r.employeeId !== booking.employeeId ||
    r.quantity !== 1 || !Number.isFinite(r.price) || r.price <= 0 ||
    !positive(r.durationMinutes)
  )) return null;
  const durationMinutes = lines.reduce((sum,r) => sum + (r.durationMinutes ?? 0), 0);
  if (!positive(durationMinutes) || booking.endMs - booking.startMs !== durationMinutes * 60000) return null;
  const serviceTermsFingerprint = sha(['member-reschedule-terms-v1',lines.map(r => [
    r.lineId,r.serviceId,r.quantity,r.price,r.durationMinutes,
  ])]);
  const sourceRevision = sha(['member-reschedule-source-v1',owner.tenantId.toLowerCase(),owner.accountId.toLowerCase(),
    owner.clientId,booking.bookingId,booking.bookingCode,booking.branchId,booking.branchCode,booking.employeeId,
    booking.status,booking.startMs,booking.endMs,booking.workDate,booking.dayOffset,booking.updatedAtMs,serviceTermsFingerprint]);
  return { sourceRevision, serviceTermsFingerprint, durationMinutes };
}
