import { describe, expect, it, vi } from 'vitest';
import type { Transaction } from 'mssql';

vi.mock('server-only', () => ({}));
const query = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => ({ sql: { Request: class { input() { return this; } query(q: string) { query(q); throw new Error('no read expected'); } }, Int: 0, UniqueIdentifier: 0, NVarChar: () => 0, Bit: 0, BigInt: 0 } }));

describe('product target is part of the employee balance', () => {
  it('lets an ordinary withdrawal through without reading or splitting product-target money', async () => {
    const { authorizeEmployeeWithdrawalPurpose } = await import('@/lib/services/productTargetWithdrawalPurpose');
    await expect(authorizeEmployeeWithdrawalPurpose({} as Transaction,
      { tenantId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', branchId: 1, actorUserId: 1 }, 5, '2026-12', 15000, { kind: 'ordinary' })).resolves.toBeUndefined();
    expect(query).not.toHaveBeenCalled();
  });
  it('still refuses a non-positive amount', async () => {
    const { authorizeEmployeeWithdrawalPurpose } = await import('@/lib/services/productTargetWithdrawalPurpose');
    await expect(authorizeEmployeeWithdrawalPurpose({} as Transaction,
      { tenantId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', branchId: 1, actorUserId: 1 }, 5, '2026-12', 0, { kind: 'ordinary' })).rejects.toThrow();
  });
  it('carries the whole balance over with no product-target limit', async () => {
    const { ordinaryMonthCarryoverCapacity } = await import('@/lib/services/employeeMonthCarryoverService');
    await expect(ordinaryMonthCarryoverCapacity({} as Transaction as never, { tenantId: 'x', userId: 1, empId: 5, branchId: 1, sourceMonth: '2026-12', destinationMonth: '2027-01' })).resolves.toBeNull();
  });
});
