import { describe, expect, it } from 'vitest';
import { decideStaffEpoch, staffEpochForRenewal, MAX_STAFF_EPOCH, type StaffEpochRead } from './staffSessionEpoch';

const rollout = { nowSec: 1000, legacyUntilSec: 2000 };
const claim = { userId: 41, issuedAt: 900, epoch: 3 };
const read = (epoch: number, userId = 41): StaffEpochRead => ({ kind: 'current', userId, epoch });

describe('staff credential epoch proposal', () => {
  it('accepts only the exact current epoch for the same account', () => {
    expect(decideStaffEpoch(claim, read(3), rollout)).toEqual({ ok: true, epoch: 3, legacy: false });
    expect(decideStaffEpoch(claim, read(4), rollout)).toEqual({ ok: false, reason: 'revoked' });
    expect(decideStaffEpoch(claim, read(2), rollout)).toEqual({ ok: false, reason: 'revoked' });
    expect(decideStaffEpoch(claim, read(3, 42), rollout)).toEqual({ ok: false, reason: 'identity' });
  });
  it('never treats a failed lookup or inactive account as an unrevoked epoch', () => {
    expect(decideStaffEpoch(claim, { kind: 'unavailable' }, rollout)).toEqual({ ok: false, reason: 'unavailable' });
    expect(decideStaffEpoch(claim, { kind: 'account_inactive' }, rollout)).toEqual({ ok: false, reason: 'inactive' });
  });
  it('permits legacy cookies only in the explicit compatibility window and at epoch zero', () => {
    const old = { userId: 41, issuedAt: 900 };
    expect(decideStaffEpoch(old, read(0), rollout)).toEqual({ ok: true, epoch: 0, legacy: true });
    expect(decideStaffEpoch(old, read(1), rollout)).toEqual({ ok: false, reason: 'revoked' });
    expect(decideStaffEpoch(old, read(0), { ...rollout, nowSec: 2000 })).toEqual({ ok: false, reason: 'legacy_expired' });
  });
  it('denies malformed epochs instead of treating them as legacy', () => {
    for (const value of [null, '3', -1, 1.5, NaN, Infinity, MAX_STAFF_EPOCH + 1]) {
      expect(decideStaffEpoch({ ...claim, epoch: value }, read(3), rollout)).toEqual({ ok: false, reason: 'invalid' });
    }
    expect(decideStaffEpoch(claim, read(-1), rollout)).toEqual({ ok: false, reason: 'invalid' });
    expect(decideStaffEpoch(claim, read(3), { ...rollout, nowSec: NaN })).toEqual({ ok: false, reason: 'invalid' });
  });
  it('never upgrades a revoked cookie during branch renewal', () => {
    expect(staffEpochForRenewal(claim, read(4), rollout)).toEqual({ ok: false, reason: 'revoked' });
    expect(staffEpochForRenewal(claim, read(3), rollout)).toEqual({ ok: true, userId: 41, issuedAt: 900, epoch: 3 });
    expect(staffEpochForRenewal({ userId: 41, issuedAt: 900 }, read(0), rollout)).toEqual({ ok: true, userId: 41, issuedAt: 900, epoch: 0 });
  });
  it('a different account keeps its own session after a revocation', () => {
    const other = { userId: 42, issuedAt: 910, epoch: 1 };
    expect(decideStaffEpoch(claim, read(4), rollout).ok).toBe(false);
    expect(decideStaffEpoch(other, read(1, 42), rollout).ok).toBe(true);
  });
});
