/**
 * Pure claim operations on a SlotClaimStoreTx (shared by service + in-TX dual-guard).
 */

import { absoluteSlotStartsForInterval } from '@/lib/booking/claims/slotClaimMath';
import {
  SlotClaimConflictError,
  type SlotClaimRow,
} from '@/lib/booking/claims/BookingSlotClaimTypes';
import type { SlotClaimStoreTx } from '@/lib/booking/claims/BookingSlotClaimStore';

/** Mirrors BOOKING_HOLD_TTL_MS — keep in sync; avoid importing server-only hold module. */
const DEFAULT_HOLD_TTL_MS = 5 * 60_000;

function requireSlots(startAt: Date, endAt: Date): number[] {
  const slots = absoluteSlotStartsForInterval({ startAt, endAt });
  if (!slots.length) {
    throw new SlotClaimConflictError('SLOT_CLAIM_INVALID_INTERVAL', {
      startAt: startAt.toISOString(),
      endAt: endAt.toISOString(),
    });
  }
  return slots;
}

export async function txClaimHoldInterval(
  tx: SlotClaimStoreTx,
  args: {
    empId: number;
    branchId: number;
    startAt: Date;
    endAt: Date;
    holdToken: string;
    ttlMs?: number;
    nowMs?: number;
    ownerKey?: string | null;
  },
): Promise<{ slots: number; claims: SlotClaimRow[] }> {
  const slots = requireSlots(args.startAt, args.endAt);
  const nowMs = args.nowMs ?? Date.now();
  const expiresAtUtcMs = nowMs + (args.ttlMs ?? DEFAULT_HOLD_TTL_MS);

  await tx.deleteExpiredHoldsForSlots({
    empId: args.empId,
    slotStartsUtcMs: slots,
    nowMs,
  });

  const claims: SlotClaimRow[] = [];
  for (const slotMs of slots) {
    claims.push(
      await tx.insert({
        empId: args.empId,
        branchId: args.branchId,
        absoluteSlotStartUtcMs: slotMs,
        claimType: 'HOLD',
        holdToken: args.holdToken,
        ownerKey: args.ownerKey ?? null,
        expiresAtUtcMs,
      }),
    );
  }
  return { slots: claims.length, claims };
}

export async function txConvertHoldToBooking(
  tx: SlotClaimStoreTx,
  args: { holdToken: string; bookingId: number; ownerKey?: string | null },
): Promise<number> {
  const existing = await tx.listByHoldToken(args.holdToken);
  if (!existing.length) {
    throw new SlotClaimConflictError('SLOT_CLAIM_NOT_FOUND', {
      holdToken: args.holdToken,
    });
  }
  return tx.convertHoldToBooking({
    holdToken: args.holdToken,
    bookingId: args.bookingId,
    ownerKey: args.ownerKey ?? null,
  });
}

export async function txClaimBookingInterval(
  tx: SlotClaimStoreTx,
  args: {
    empId: number;
    branchId: number;
    startAt: Date;
    endAt: Date;
    bookingId: number;
    ownerKey?: string | null;
  },
): Promise<{ slots: number; claims: SlotClaimRow[] }> {
  const slots = requireSlots(args.startAt, args.endAt);
  const claims: SlotClaimRow[] = [];
  for (const slotMs of slots) {
    claims.push(
      await tx.insert({
        empId: args.empId,
        branchId: args.branchId,
        absoluteSlotStartUtcMs: slotMs,
        claimType: 'BOOKING',
        bookingId: args.bookingId,
        ownerKey: args.ownerKey ?? null,
      }),
    );
  }
  return { slots: claims.length, claims };
}

/**
 * Secure NEW claims first (slots not already owned), then release OLD-only slots.
 * Never releases first — failure leaves prior claims intact (TX rollback).
 */
export async function txAtomicRescheduleClaims(
  tx: SlotClaimStoreTx,
  args: {
    bookingId: number;
    empId: number;
    branchId: number;
    newStartAt: Date;
    newEndAt: Date;
    ownerKey?: string | null;
    nowMs?: number;
  },
): Promise<{ slots: number }> {
  const newSlots = requireSlots(args.newStartAt, args.newEndAt);
  const newSet = new Set(newSlots);
  const nowMs = args.nowMs ?? Date.now();

  await tx.deleteExpiredHoldsForSlots({
    empId: args.empId,
    slotStartsUtcMs: newSlots,
    nowMs,
  });

  const own = await tx.listByBookingId(args.bookingId);
  const source = own[0];
  const fail = () => new SlotClaimConflictError('SLOT_CLAIM_RESCHEDULE_FAILED');
  if(own.some(r=>!Number.isSafeInteger(r.claimId)||r.claimId<=0||r.bookingId!==args.bookingId||
      r.claimType!=='BOOKING'||r.holdToken!==null||r.expiresAtUtcMs!==null||
      r.empId!==source.empId||r.branchId!==source.branchId||r.ownerKey!==source.ownerKey)||
     new Set(own.map(r=>r.claimId)).size!==own.length||
     new Set(own.map(r=>r.absoluteSlotStartUtcMs)).size!==own.length)throw fail();
  if(source && args.ownerKey!==undefined && args.ownerKey!==source.ownerKey)throw fail();
  const ownerKey=source?source.ownerKey:args.ownerKey??null;

  // A claim key is (employee, absolute UTC slot), not merely the time.
  const ownTarget = new Map(own.filter(r=>r.empId===args.empId).map(r=>[r.absoluteSlotStartUtcMs,r]));
  for (const slotMs of newSlots) {
    if (ownTarget.has(slotMs)) continue;
    await tx.insert({
      empId: args.empId, branchId: args.branchId,
      absoluteSlotStartUtcMs: slotMs, claimType: 'BOOKING',
      bookingId: args.bookingId, ownerKey,
    });
  }

  // New claims are secure first. Retained composite keys move their location;
  // deleted rows are scoped by exact existing identity, never the new row's time.
  for(const row of own) {
    if(row.empId===args.empId&&newSet.has(row.absoluteSlotStartUtcMs)){
      if(row.branchId!==args.branchId){
        if(!tx.moveExactBookingClaimBranch||await tx.moveExactBookingClaimBranch(row,args.branchId)!==1)throw fail();
      }
    }else if(!tx.deleteExactBookingClaim||await tx.deleteExactBookingClaim(row)!==1)throw fail();
  }

  return { slots: newSlots.length };
}

export async function txReleaseBookingClaims(
  tx: SlotClaimStoreTx,
  bookingId: number,
): Promise<number> {
  return tx.deleteByBookingId(bookingId);
}

export async function txRebuildBookingClaims(
  tx: SlotClaimStoreTx,
  args: {
    empId: number;
    branchId: number;
    startAt: Date;
    endAt: Date;
    bookingId: number;
    ownerKey?: string | null;
  },
): Promise<{ slots: number }> {
  const slots = requireSlots(args.startAt, args.endAt);
  await tx.deleteByBookingId(args.bookingId);
  for (const slotMs of slots) {
    await tx.insert({
      empId: args.empId,
      branchId: args.branchId,
      absoluteSlotStartUtcMs: slotMs,
      claimType: 'BOOKING',
      bookingId: args.bookingId,
      ownerKey: args.ownerKey ?? null,
    });
  }
  return { slots: slots.length };
}
