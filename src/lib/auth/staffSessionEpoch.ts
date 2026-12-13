/**
 * Pure policy for the proposed staff credential epoch.
 * Not wired into cookie issuance or verification yet. A caller must supply
 * an authoritative, successful account-level DB read; never substitute 0
 * for a failed query. Employee portal and public booking are separate.
 */
export const MAX_STAFF_EPOCH = 2_147_483_647;

export type StaffEpochRead =
  | { kind: 'current'; userId: number; epoch: number }
  | { kind: 'unavailable' }
  | { kind: 'account_inactive' };

type Claims = { userId: number; issuedAt: number; epoch?: unknown };
type Rollout = { nowSec: number; legacyUntilSec: number };

export type EpochDecision =
  | { ok: true; epoch: number; legacy: boolean }
  | { ok: false; reason: 'unavailable' | 'inactive' | 'identity' | 'invalid' | 'revoked' | 'legacy_expired' };

function validEpoch(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_STAFF_EPOCH;
}

function validSecond(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** The existing cookie signature, expiry and tenant authorization remain mandatory. */
export function decideStaffEpoch(claims: Claims, current: StaffEpochRead, rollout: Rollout): EpochDecision {
  if (current.kind === 'unavailable') return { ok: false, reason: 'unavailable' };
  if (current.kind === 'account_inactive') return { ok: false, reason: 'inactive' };
  if (claims.userId !== current.userId || !Number.isSafeInteger(claims.userId) || claims.userId <= 0)
    return { ok: false, reason: 'identity' };
  if (!validEpoch(current.epoch) || !validSecond(claims.issuedAt) ||
      !validSecond(rollout.nowSec) || !validSecond(rollout.legacyUntilSec))
    return { ok: false, reason: 'invalid' };
  if (claims.epoch === undefined) {
    if (current.epoch !== 0) return { ok: false, reason: 'revoked' };
    if (rollout.nowSec >= rollout.legacyUntilSec) return { ok: false, reason: 'legacy_expired' };
    return { ok: true, epoch: 0, legacy: true };
  }
  if (!validEpoch(claims.epoch)) return { ok: false, reason: 'invalid' };
  return claims.epoch === current.epoch
    ? { ok: true, epoch: current.epoch, legacy: false }
    : { ok: false, reason: 'revoked' };
}

/**
 * Branch/session renewal must carry forward the epoch that was actually
 * authorized and the original issue time. Never fetch a newer epoch and mint
 * a cookie from a revoked session. A fresh password login is a separate path.
 */
export function staffEpochForRenewal(claims: Claims, current: StaffEpochRead, rollout: Rollout) {
  const decision = decideStaffEpoch(claims, current, rollout);
  if (!decision.ok) return decision;
  return { ok: true as const, userId: claims.userId, issuedAt: claims.issuedAt, epoch: decision.epoch };
}
