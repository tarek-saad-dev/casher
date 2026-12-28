/**
 * Shared lifecycle admission for member moves. Reuses the reviewed cancellation
 * admission for authoritative owner, current interval and unsupported financial
 * state; no duplicate checks or writer. Caller retains the same SERIALIZABLE tx.
 */
import 'server-only';
import type { Transaction } from 'mssql';
import { assertMemberCancellationAdmission, type MemberCancellationBinding } from './memberBookingCancellationGuard';
import { readMemberRescheduleLockedSource } from './memberRescheduleLockedSource';
import { deriveMemberMoveRevision } from './memberRescheduleRevision';

export async function admitMemberRescheduleSource(tx: Transaction, binding: MemberCancellationBinding, code: string) {
  const source = await readMemberRescheduleLockedSource(tx,binding.sessionToken,code);
  if (!source || source.owner.clientId !== binding.clientId ||
      source.owner.tenantId !== binding.tenantId.toLowerCase() ||
      source.owner.accountId !== binding.accountId.toLowerCase()) throw Error('NOT_AUTHORIZED');
  // The shared guard must execute before any scheduling mutation and under the
  // same booking row lock. It also rejects prior cancelled/legacy stale intervals.
  await assertMemberCancellationAdmission(tx,binding,source.booking.bookingId,source.booking.bookingCode);
  // Queue is separately checked by the move-specific reader and cannot be inferred
  // from the payment lifecycle admission alone.
  if (source.linkedReservations === 'blocked' || source.financialEligibility === 'blocked') throw Error('REVIEW_REQUIRED');
  const revision = deriveMemberMoveRevision(source);
  if (!revision) throw Error('REVIEW_REQUIRED');
  return {
    ...source,
    revision,
    financialEligibility: 'clear' as const,
    linkedReservations: 'clear' as const,
    // Still not write-admitted: canonical slot, offer, and claims must be proven.
    writeEligibility: 'SCHEDULING_UNPROVEN' as const,
  };
}
