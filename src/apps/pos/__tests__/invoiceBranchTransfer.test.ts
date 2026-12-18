import { beforeEach, describe, expect, it, vi } from 'vitest';
const { query, lockDay, lockShift, guardCampaign, employeeEligible, replaceTreasury, transferLegacy } = vi.hoisted(() => ({
  query: vi.fn(), lockDay: vi.fn(), lockShift: vi.fn(), guardCampaign: vi.fn(), employeeEligible: vi.fn(), replaceTreasury: vi.fn(), transferLegacy: vi.fn(),
}));
vi.mock('@/apps/treasury/public', () => ({ replaceSaleCashMove: replaceTreasury, transferLegacySaleCashMove: transferLegacy, defaultSaleIdempotencyKey: (id: number, type: string) => `pos-sale:${type}:${id}` }));
vi.mock('@/lib/db', () => ({ sql: { Int: 'int', UniqueIdentifier: 'uuid', NVarChar: () => 'nvarchar', Bit: 'bit', Request: class {
  input() { return this; }
  query(text: string) { return query(text); }
} } }));
vi.mock('@/modules/operations/infra/businessDayLock', () => ({ lockOpenBusinessDay: lockDay, lockShiftSessionForWrite: lockShift }));
vi.mock('@/lib/campaigns/december-exam/stagingInvoiceReferral', () => ({ guardDecemberInvoiceMutation: guardCampaign }));
vi.mock('@/lib/branch/bookingQueueOwnership', () => ({ isEmployeeEligibleForBranchBookings: employeeEligible }));
import { assertInvoiceOwnershipUnchanged, positiveSqlId, transferInvoiceBranch } from '@/lib/sales/transferInvoiceBranch';
import type { Transaction } from 'mssql';
const tx = {} as Transaction;
const args = { actor: { actorType: 'staff' as const, actorId: '4', membershipId: 'm', tenantId: 'tenant', viewLocationId: null }, invoiceId: 1, sourceBranchId: 2, targetBranchId: 3, targetShiftId: 31, userId: 4, tenantId: 'tenant' };
const old = { BranchID: 2, BusinessDayID: 20, ShiftMoveID: 21, invDate: new Date('2026-12-18') };
const next = { ...old, BranchID: 3, BusinessDayID: 30, ShiftMoveID: 31 };
const rows = (recordset: unknown[]) => ({ recordset });
function setQueries(overrides: Record<string, unknown[]> = {}) {
  query.mockImplementation((text: string) => {
    const key = text.includes('COUNT(DISTINCT a.BranchID)') ? 'grants'
      : text.includes('SELECT BranchID, BusinessDayID, ShiftMoveID') ? 'ownership'
      : text.includes('SELECT BusinessDayID FROM') ? 'target'
      : text.includes('DECLARE @blocked') ? 'blocked'
      : text.includes('SELECT DISTINCT EmpID') ? 'employees'
      : text.includes('AS mismatch') ? 'mismatch' : text.includes('TreasuryMovementRegistry r WITH') ? 'registry' : 'update';
    if (key === 'ownership' && query.mock.calls.some(([q]) => q.includes('UPDATE dbo.TblinvServHead'))) return rows([next]);
    if (key === 'update') return { rowsAffected: [1,1,1] };
    return rows(overrides[key] ?? ({ grants: [{ grants: 2 }], ownership: [old],
      target: [{ BusinessDayID: 30 }], blocked: [{ blocked: 0 }], employees: [{ EmpID: 9 }], mismatch: [{ mismatch: 0 }], registry: []
    } as Record<string, unknown[]>)[key]);
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  setQueries();
  lockDay.mockResolvedValue({ newDay: '2026-12-18' });
  employeeEligible.mockResolvedValue(true);
});
describe('invoice branch transfer', () => {
  it('accepts only positive SQL integer IDs', () => {
    for (const id of [0, -1, 1.1, '1', null, 2147483648]) expect(positiveSqlId(id)).toBe(false);
    expect(positiveSqlId(1)).toBe(true);
  });
  it('moves the original invoice and linked payments and cash ownership', async () => {
    expect(await transferInvoiceBranch(tx,args)).toMatchObject(next);
    const update = query.mock.calls.find(([q]) => q.includes('UPDATE dbo.TblinvServHead'))?.[0];
    expect(update).toContain('UPDATE dbo.TblinvServPayment SET ShiftMoveID');
    expect(transferLegacy).toHaveBeenCalledWith(tx, expect.objectContaining({ invoiceId: 1, targetBranchId: 3 }));
    expect(update).not.toMatch(/DELETE FROM|INSERT INTO/);
    expect(lockDay).toHaveBeenCalledTimes(2);
    expect(lockShift).toHaveBeenCalledTimes(2);
  });
  it.each([
    ['grants', [{ grants: 1 }]],
    ['ownership', []],
    ['target', []],
    ['blocked', [{ blocked: 1 }]],
    ['mismatch', [{ mismatch: 1 }]],
  ])('refuses unsafe %s before any update', async (key, data) => {
    setQueries({ [key]: data });
    await expect(transferInvoiceBranch(tx,args)).rejects.toThrow();
    expect(query.mock.calls.some(([q]) => q.includes('UPDATE dbo.TblinvServHead'))).toBe(false);
  });
  it('reposts treasury-owned sales through the existing reversal/replacement service', async () => {
    setQueries({ registry: [{ TenantId: 'tenant', Kind: 'sale', invID: 1, invType: 'مبيعات',
      IdempotencyKey: 'pos-sale:مبيعات:1', SourceRef: 'pos-sale:1', ID: 11, cashCount: 1,
      invDate: '2026-12-18', invTime: '12:00', ClientID: 5, GrandTolal: 120,
      PaymentMethodID: 2, inOut: 'in', Notes: null }] });
    replaceTreasury.mockResolvedValue(12);
    await expect(transferInvoiceBranch(tx,args)).resolves.toMatchObject(next);
    expect(replaceTreasury).toHaveBeenCalledWith(tx,args.actor,expect.objectContaining({ branchId: 3, amount: 120, saleInvId: 1 }));
  });
  it('rejects different business dates', async () => {
    lockDay.mockResolvedValueOnce({ newDay: '2026-12-17' });
    await expect(transferInvoiceBranch(tx,args)).rejects.toThrow();
  });
  it('rejects unassigned destination employees', async () => {
    employeeEligible.mockResolvedValue(false);
    await expect(transferInvoiceBranch(tx,args)).rejects.toThrow();
  });
  it('rejects an edit authorized against stale ownership', async () => {
    await expect(assertInvoiceOwnershipUnchanged(tx,1,{branchId: 2,businessDayId: 20,shiftMoveId: 99})).rejects.toThrow();
  });
});
