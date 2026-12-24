import { describe, expect, it } from 'vitest';
import { buildProductTargetSnapshot, summarizeProductTargets } from '../productTargetContract';

const sale = { tenantId: 'tenant-a', branchId: 7, invoiceType: 'مبيعات', invoiceId: 12 };
const seller = { tenantId: 'tenant-a', branchId: 7, employeeId: 4, active: true };
const product = { lineId: 31, type: 'product' as const, costSnapshotCents: 4000 };
const input = { sale, revision: 1, seller, businessDate: '2026-12-20', finalNetCents: 8003, lines: [product] };
describe('proven prospective product target contract', () => {
  it('uses discounted final invoice net, exact cents, and immutable historical cost', () => {
    expect(buildProductTargetSnapshot(input)).toMatchObject({ sellerId: 4, payrollMonth: '2026-12',
      netCents: 8003, earnedCents: 1601, provenCogsCents: 4000, profitCents: 2402 });
    expect(buildProductTargetSnapshot({ ...input, lines: [{ ...product, costSnapshotCents: null }] }))
      .toMatchObject({ earnedCents: 1601, provenCogsCents: null, profitCents: null });
  });
  it('rejects mixed/unknown invoices and missing/inactive/wrong-tenant or wrong-branch seller', () => {
    for (const evidence of [null, { ...seller, active: false }, { ...seller, tenantId: 'other' }, { ...seller, branchId: 8 }]) {
      expect(buildProductTargetSnapshot({ ...input, seller: evidence })).toBeNull();
    }
    for (const type of ['service', 'unknown'] as const) {
      expect(buildProductTargetSnapshot({ ...input, lines: [product, { ...product, lineId: 32, type }] })).toBeNull();
    }
    expect(buildProductTargetSnapshot({ ...input, businessDate: '2026-02-30' })).toBeNull();
  });
  it('uses only already-proven payout allocations and exposes excess after a revision', () => {
    const snapshot = buildProductTargetSnapshot(input)!;
    expect(summarizeProductTargets([snapshot], [])).toEqual({ earnedCents: 1601, paidCents: 0,
      outstandingCents: 1601, excessAllocatedCents: 0 });
    expect(summarizeProductTargets([snapshot], [{ allocationId: 1, cents: 600 }]))
      .toMatchObject({ paidCents: 600, outstandingCents: 1001 });
    expect(summarizeProductTargets([snapshot], [{ allocationId: 1, cents: 600 }, { allocationId: 1, cents: 600 }])).toBeNull();
    expect(summarizeProductTargets([snapshot, snapshot], [])).toBeNull();
    expect(summarizeProductTargets([{ ...snapshot, earnedCents: 100 }], [{ allocationId: 1, cents: 600 }]))
      .toMatchObject({ outstandingCents: 0, excessAllocatedCents: 500 });
  });
});
