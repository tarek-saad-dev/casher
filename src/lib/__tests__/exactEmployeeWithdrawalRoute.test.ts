import { afterEach,beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
const m = vi.hoisted(() => ({
  map: vi.fn(), verified: vi.fn(), post: vi.fn(), debit: vi.fn(), notify: vi.fn(),
  commit: vi.fn(), rollback: vi.fn(), page: vi.fn(), enabled: vi.fn(), allocate:vi.fn(), historyGuard:vi.fn(),
}));
vi.mock('@/lib/services/productTargetWithdrawalPurpose',()=>({allocateExistingProductWithdrawal:m.allocate}));
vi.mock('@/lib/services/productPayoutCashMutationGuard',()=>({assertProductPayoutCashCanMutate:m.historyGuard}));
vi.mock('@/lib/api-auth', () => ({ requirePageAccess: m.page, isAuthResult: (v: { ok?: boolean }) => v.ok === true }));
vi.mock('@/lib/employeeLedgerConfig', () => ({ isEmployeeLedgerDualWriteEnabled: m.enabled }));
vi.mock('@/platform/masterData/tenantScope', () => ({ tenantIdForBranchContext: async () => 'da1bbe10-94ab-42b3-88bf-76dd0905b201' }));
vi.mock('@/lib/hr/exactEmployeeWithdrawal', () => ({ resolveExactEmployeeWithdrawal: m.map, isExactEmployeeWithdrawalPosted: m.verified }));
vi.mock('@/lib/db', () => {
  class Request {
    input() { return this; }
    async query() { return { recordset: [{ invID: 90, ExpINID: 35, CatName: 'Synthetic' }] }; }
  }
  return { getPool: async () => ({ request: () => new Request() }), sql: { Request, Int: 1 } };
});
vi.mock('@/platform/public', () => ({
 withUnitOfWork: async (work: (unit: {transaction: object}) => Promise<unknown>) => {
  try { const result = await work({ transaction: {} }); m.commit(); return result; }
  catch (error) { m.rollback(); throw error; }
 },
}));
vi.mock('@/lib/bookingSchedulingComposition', () => ({ buildStaffActorContext: async () => ({}) }));
vi.mock('@/lib/treasuryComposition', () => ({ buildTreasuryWritePorts: async () => ({}) }));
vi.mock('@/apps/treasury/application/createExpense', () => ({ createExpenseThroughTreasury: m.post }));
vi.mock('@/lib/session', () => ({ getSession: async () => ({ UserID:1, TenantId:'da1bbe10-94ab-42b3-88bf-76dd0905b201' }) }));
vi.mock('@/lib/services/employeeLedgerDualWrite', () => ({
  EmployeeLedgerDualWriteError: Error, formatLedgerEntryDate: (s: string) => s, maybeSyncAdvanceLedgerForExpenseCashMove: m.debit,
}));
vi.mock('@/lib/services/employeeAdvanceWhatsAppNotify', () => ({ maybeScheduleAdvanceWhatsAppFromExpenseCategory: m.notify }));
vi.mock('@/lib/branch/operationalGates', () => ({
  branchErrorResponse: () => null,
  resolveBranchDayAndShiftForWrite: async () => ({ ok:true, branch:{ branchId:7 }, shift:{ userId:1 } }),
}));
vi.mock('@/lib/branch/financialOwnershipPolicy', () => ({
  finalizeCurrentFinancialWrite: () => ({ ok:true, ownership:{ branchId:7, businessDayId:6, shiftMoveId:11, businessDate:'2026-12-23' } }),
}));
import { POST } from '@/app/api/expenses/route';
const post = (change: object = {}) => POST(new NextRequest('http://localhost/api/expenses', {
  method:'POST', body:JSON.stringify({ expINID:35, paymentMethodId:4, amount:100.50,
    idempotencyKey:'b7604ed0-2c38-44d2-952e-62336b6fe58f', employeeWithdrawal:{ employeeId:12, expectedBranchId:7 }, ...change }),
}));
beforeEach(() => {
  vi.clearAllMocks();
  m.page.mockResolvedValue({ ok:true,userId:1,tenantId:'da1bbe10-94ab-42b3-88bf-76dd0905b201' });
  m.enabled.mockReturnValue(true);
  m.map.mockResolvedValue({categoryId:35});
  m.verified.mockResolvedValue(true);
  m.post.mockResolvedValue({ cashMoveId:70,idempotentReplay:false });
  m.debit.mockResolvedValue({ ledgerDualWrite:true,outcome:'inserted' });
  m.notify.mockResolvedValue({ scheduled:false });
  m.allocate.mockResolvedValue({allocation:{AmountMinor:10050}}); m.historyGuard.mockResolvedValue(undefined);
  vi.stubEnv('PRODUCT_TARGET_RELEASE_MODE','approved');vi.stubEnv('PRODUCT_TARGET_RELEASE_SCOPES_JSON',JSON.stringify([{tenantId:'da1bbe10-94ab-42b3-88bf-76dd0905b201',branchId:7}]));
  vi.stubEnv('PRODUCT_TARGET_LEDGER_ENABLED','false');vi.stubEnv('PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED','false');
});
afterEach(()=>vi.unstubAllEnvs());
it('commits one normal Treasury expense and typed debit in the same transaction',async()=>{
  expect((await post()).status).toBe(201);
  expect(m.debit).toHaveBeenCalledTimes(1);
  expect(m.verified).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({employeeId:12,cashMoveId:70,amount:100.5}));
  expect(m.commit).toHaveBeenCalledTimes(1);
});
it('rolls back if the typed debit cannot be proven',async()=>{
  m.verified.mockResolvedValue(false);
  expect((await post()).status).toBe(409);
  expect(m.commit).not.toHaveBeenCalled();
  expect(m.rollback).toHaveBeenCalledTimes(1);
  expect(m.notify).not.toHaveBeenCalled();
});
it('rejects missing mapping and cash-only/closed authorization before issuing expense',async()=>{
  m.map.mockResolvedValue(null);
  expect((await post()).status).toBe(409);
  m.enabled.mockReturnValue(false);
  expect((await post()).status).toBe(409);
  expect((await post({employeeWithdrawal:{employeeId:12,expectedBranchId:8}})).status).toBe(403);
  expect(m.post).not.toHaveBeenCalled();
});
it('only reads existing typed debit on a replay; an unverified receipt cannot be repointed',async()=>{
  m.post.mockResolvedValue({cashMoveId:70,idempotentReplay:true});
  expect((await post()).status).toBe(200);
  expect(m.debit).not.toHaveBeenCalled();
  expect(m.notify).not.toHaveBeenCalled();
  m.verified.mockResolvedValue(false);
  expect((await post()).status).toBe(409);
  expect(m.rollback).toHaveBeenCalled();
});

const product={employeeWithdrawal:{employeeId:12,expectedBranchId:7,purpose:'product',creditPostingId:801}};
it('rejects product purpose while disabled, and then records one existing debit plus allocation in a single transaction',async()=>{
  expect((await post(product)).status).toBe(409);expect(m.post).not.toHaveBeenCalled();
  vi.stubEnv('PRODUCT_TARGET_LEDGER_ENABLED','true');vi.stubEnv('PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED','true');
  const response=await post(product);
  expect(response.status).toBe(201);expect((await response.json()).productTargetAllocatedMinor).toBe(10050);
  expect(m.post).toHaveBeenCalledTimes(1);expect(m.debit).toHaveBeenCalledTimes(1);expect(m.allocate).toHaveBeenCalledTimes(1);
  expect(m.allocate).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({tenantId:'da1bbe10-94ab-42b3-88bf-76dd0905b201',branchId:7,actorUserId:1}),expect.objectContaining({creditPostingId:801,cashMoveId:70,amountMinor:10050,employeeId:12,payrollMonth:'2026-12',idempotentReplay:false}));
  expect(m.commit).toHaveBeenCalledTimes(1);expect(m.notify).not.toHaveBeenCalled();
});
it('rolls back cash and linked debit if product attribution cannot be proved',async()=>{
  vi.stubEnv('PRODUCT_TARGET_LEDGER_ENABLED','true');vi.stubEnv('PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED','true');
  m.allocate.mockRejectedValue(Object.assign(new Error('allocation invalid'),{statusCode:409}));
  expect((await post(product)).status).toBe(409);expect(m.rollback).toHaveBeenCalledTimes(1);expect(m.commit).not.toHaveBeenCalled();expect(m.notify).not.toHaveBeenCalled();
});
it('requires the original exact allocation on a replay and never repeats debit',async()=>{
  vi.stubEnv('PRODUCT_TARGET_LEDGER_ENABLED','true');vi.stubEnv('PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED','true');
  m.post.mockResolvedValue({cashMoveId:70,idempotentReplay:true});
  expect((await post(product)).status).toBe(200);expect(m.debit).not.toHaveBeenCalled();
  expect(m.allocate).toHaveBeenCalledWith(expect.anything(),expect.anything(),expect.objectContaining({idempotentReplay:true}));
  m.historyGuard.mockRejectedValue(Object.assign(new Error('existing product history'),{statusCode:409}));
  expect((await post()).status).toBe(409);expect(m.rollback).toHaveBeenCalled();
});

it('refuses product allocation for an unapproved scope even with global flags on',async()=>{
 vi.stubEnv('PRODUCT_TARGET_LEDGER_ENABLED','true');vi.stubEnv('PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED','true');
 vi.stubEnv('PRODUCT_TARGET_RELEASE_SCOPES_JSON',JSON.stringify([{tenantId:'da1bbe10-94ab-42b3-88bf-76dd0905b201',branchId:8}]));
 expect((await post({employeeWithdrawal:{employeeId:12,expectedBranchId:7,purpose:'product',creditPostingId:2}})).status).toBe(409);
 expect(m.post).not.toHaveBeenCalled();expect(m.allocate).not.toHaveBeenCalled();
 expect((await post()).status).toBe(201);
});
