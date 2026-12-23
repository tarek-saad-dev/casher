import { beforeEach, describe, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({
  query: vi.fn(), sync: vi.fn(), funding: vi.fn(), fuzzy: vi.fn(), peer: vi.fn(), hardDelete: vi.fn(),
  actor: vi.fn(), ports: vi.fn(), reverse: vi.fn(), branchTenant: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/db', () => ({ sql: {
  Int: 0, Decimal: () => 0, NVarChar: () => 0, MAX: 0,
  Request: class { input() { return this; } query(statement: string) { return f.query(statement); } },
} }));
vi.mock('@/lib/treasury/liveCashMoveSql', () => ({ liveCashMovePredicate: () => '1=1' }));
vi.mock('@/lib/services/employeeLedgerDualWrite', () => ({ maybeSyncAdvanceLedgerForExpenseCashMove: f.sync, formatLedgerEntryDate: () => '2026-12-20' }));
vi.mock('@/lib/services/employeeLedgerFundingSyncService', () => ({ syncEmployeeFundingFromCashMove: f.funding }));
vi.mock('@/lib/services/cashMoveHardDeleteService', () => ({ deleteCashMoveWithLinkedLedgerEntries: f.hardDelete }));
vi.mock('@/lib/actions/deductionSettlementPairing', () => ({ syncPairedDeductionSettlement: f.fuzzy, findPairedDeductionSettlementId: f.peer }));
vi.mock('@/lib/bookingSchedulingComposition', () => ({ buildStaffActorContext: f.actor }));
vi.mock('@/lib/treasuryComposition', () => ({ buildTreasuryWritePorts: f.ports }));
vi.mock('@/apps/treasury/application/reverseTreasuryMovement', () => ({ reverseTreasuryOwnedMovement: f.reverse }));
vi.mock('@/platform/tenant/tenantContext', () => ({ assertLegacyBranchInTenant: vi.fn(), isTenantContextError: vi.fn(), requireActorTenantId: vi.fn() }));
vi.mock('@/platform/masterData/tenantScope', () => ({ resolveLegacyBranchTenantId: f.branchTenant }));
import { updateExpense, updateExpenseCategory, deleteExpense } from '@/lib/actions/expenseActions';
import { updateIncome, deleteIncome } from '@/lib/actions/incomeActions';
const tx = {} as never;
const expenseInput = { expINID: 1, grandTotal: 15, paymentMethodId: 2, editedByUserId: 1, editedByUserName: 'test' };
const incomeInput = { invDate:'2026-12-20', amount:15, expInId:1, paymentMethodId:2 };
const opts = { tenantId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',userId:1 };
let blocked = 1, transfer = 0, settlement = 0, product = 0, writes = 0;
let amount = 20;
beforeEach(() => {
  vi.resetAllMocks(); blocked = 1; transfer = 0; settlement = 0; product = 0; writes = 0; amount = 20;
  f.query.mockImplementation(async (q: string) => {
    if (q.includes('TreasuryMovementRegistry')) return { recordset:[{ LinkedTransfer:transfer, ProtectedDeduction:blocked }] };
    if (q.includes('ProductTargetPayoutAllocation')) { if(product) throw Object.assign(new Error('blocked allocation'),{number:51461}); return {recordset:[]}; }
    if (q.includes('TblEmpBranchSettlement')) { if(settlement) throw Object.assign(new Error('blocked settlement'),{number:51007}); return {recordset:[]}; }
    if (/UPDATE\s+dbo\.TblCashMove/.test(q)) { writes++; amount = 15; return { recordset:[] }; }
    if (/SELECT TOP 1\s+ID, invID/.test(q)) return { recordset:[{ID:123,invID:456,invDate:'2026-12-20',invType:q.includes("invType = N'ايرادات'")?'ايرادات':'مصروفات',inOut:'out',ExpINID:1,GrandTolal:amount,PaymentMethodID:2,Notes:null,ShiftMoveID:3,BranchID:4,BusinessDayID:5,EditHistory:null}] };
    if (q.includes('SELECT TOP 1 e.EmpName')) return {recordset:[]};
    throw new Error('Unexpected SQL: '+q);
  });
});
function assertNoMutation() { expect(writes).toBe(0); expect(f.sync).not.toHaveBeenCalled(); expect(f.funding).not.toHaveBeenCalled(); expect(f.hardDelete).not.toHaveBeenCalled(); expect(f.reverse).not.toHaveBeenCalled(); expect(f.fuzzy).not.toHaveBeenCalled(); expect(f.peer).not.toHaveBeenCalled(); }
describe('deduction guard before any single cash mutation', () => {
  it('rejects 20→15 expense edit rather than creating another advance debit', async () => {
    await expect(updateExpense(tx,123,expenseInput,4)).rejects.toMatchObject({statusCode:409}); assertNoMutation();
  });
  it('blocks category edit', async () => { await expect(updateExpenseCategory(tx,123,2,4,1)).rejects.toMatchObject({statusCode:409}); assertNoMutation(); });
  it('blocks legacy candidate deletion without inferring a reciprocal proof', async () => { await expect(deleteExpense(tx,123,4,opts)).rejects.toMatchObject({statusCode:409}); assertNoMutation(); });
  it('blocks offset income edit', async () => { await expect(updateIncome(tx,123,incomeInput,4)).rejects.toMatchObject({statusCode:409}); assertNoMutation(); });
  it('blocks offset income deletion', async () => { await expect(deleteIncome(tx,123,4,opts)).rejects.toMatchObject({statusCode:409}); assertNoMutation(); });
  it('keeps existing transfer protection', async () => { blocked=0; transfer=1; await expect(updateExpense(tx,123,expenseInput,4)).rejects.toMatchObject({statusCode:409}); assertNoMutation(); });
  it('blocks an employee settlement even when deduction and payment transfer guards clear', async () => { blocked=0; settlement=1; await expect(updateExpense(tx,123,expenseInput,4)).rejects.toMatchObject({statusCode:409}); assertNoMutation(); });
  it('blocks allocated expense edit, category change and delete without changing cash or ledger', async () => {
    blocked=0; product=1;
    await expect(updateExpense(tx,123,expenseInput,4)).rejects.toMatchObject({statusCode:409});
    await expect(updateExpenseCategory(tx,123,2,4,1)).rejects.toMatchObject({statusCode:409});
    await expect(deleteExpense(tx,123,4,opts)).rejects.toMatchObject({statusCode:409}); assertNoMutation();
    expect(f.query.mock.calls.some(([q])=>String(q).includes('ProductTargetPayoutAllocation'))).toBe(true);
  });
  it('still edits an ordinary expense exactly once without fuzzy peer mutation', async () => { blocked=0; await expect(updateExpense(tx,123,expenseInput,4)).resolves.toMatchObject({GrandTolal:15}); expect(writes).toBe(1); expect(f.sync).toHaveBeenCalledTimes(1); expect(f.fuzzy).not.toHaveBeenCalled(); expect(f.peer).not.toHaveBeenCalled(); });
  it('denies branch mismatch before guard or writes', async () => { await expect(updateExpense(tx,123,expenseInput,5)).rejects.toThrow('غير موجود'); expect(f.query).toHaveBeenCalledTimes(1); assertNoMutation(); });
  it('guards exact candidate tenant, branch, method/time/date/amount and active typed deduction even when old amount differs', async () => {
    await expect(updateExpense(tx,123,expenseInput,4)).rejects.toMatchObject({statusCode:409});
    const sql = String(f.query.mock.calls[1]?.[0]);
    for (const fragment of ['peerCat.TenantId = cat.TenantId','peer.BranchID = cm.BranchID','peer.invDate = cm.invDate','peer.invTime = cm.invTime','peer.BusinessDayID = cm.BusinessDayID','peer.ShiftMoveID = cm.ShiftMoveID','peer.PaymentMethodID = cm.PaymentMethodID','peer.GrandTolal = cm.GrandTolal','ledger.BranchID = cm.BranchID','ledger.CashMoveID = cm.ID',"ledger.EntryReason = N''deduction''",'UPDLOCK, HOLDLOCK']) expect(sql).toContain(fragment);
    expect(sql).not.toContain('ledger.Amount = cm.GrandTolal');
  });
});