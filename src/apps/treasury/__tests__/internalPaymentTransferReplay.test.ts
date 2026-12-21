import { beforeEach, expect, it, vi } from 'vitest';
import type { Transaction } from 'mssql';
const f = vi.hoisted(() => ({ query:vi.fn(), registry:vi.fn(), post:vi.fn() }));
vi.mock('@/lib/db', () => ({
  sql: {Int:'int', Date:'date', NVarChar:()=> 'nvarchar', UniqueIdentifier:'guid', Request:class {
    bindings: Record<string, unknown> = {};
    input(name:string,_type:unknown,value:unknown) { this.bindings[name]=value; return this; }
    query(statement:string) { return f.query(statement,this.bindings); }
  }},
}));
vi.mock('@/modules/operations/infra/businessDayLock', () => ({lockOperationalWrite:vi.fn()}));
vi.mock('@/platform/masterData/tenantScope', () => ({requireMasterDataTenantId:(id:string)=>id}));
vi.mock('@/apps/treasury/internal/postMovement', () => ({postMoneyMovement:f.post}));
vi.mock('@/apps/treasury/internal/idempotencyStore', () => ({
  findRegistryRowsByTransferGroup:f.registry,
  TreasuryIdempotencyConflictError:class extends Error {},
}));
import { executeTreasuryTransfer, type TreasuryTransferInput } from '@/lib/actions/treasuryActions';
const key='treasury.transfer:4:test';
const input={
  treasuryPorts:{tenantId:'tenant',actor:{}},transferDate:'2026-12-21',transferGroupKey:key,
  branchId:4,businessDayId:45,shiftMoveId:null,amount:100,fromPaymentMethodId:1,toPaymentMethodId:2,userId:1,notes:'fixture',
} as unknown as TreasuryTransferInput;
const registry=[
  {Id:1,Kind:'transfer_out',CashMoveId:71,SourceRef:key,IdempotencyKey:key+':out'},
  {Id:2,Kind:'transfer_in',CashMoveId:72,SourceRef:key,IdempotencyKey:key+':in'},
];
const movement={BranchID:4,BusinessDayID:45,ShiftMoveID:null,BusinessDate:'2026-12-21',GrandTolal:100};
const tx={} as Transaction;
beforeEach(() => {
  vi.clearAllMocks();
  f.registry.mockResolvedValue(registry);
  f.query.mockImplementation(async (statement:string) => {
    if(statement.includes('TblPaymentMethods')) return {recordset:[{PaymentID:1,PaymentMethod:'بطاقة'},{PaymentID:2,PaymentMethod:'نقدي'}]};
    if(statement.includes('AS BusinessDate')) return {recordset:[
      {...movement,ID:71,PaymentMethodID:1,inOut:'out',invType:'مصروفات',Notes:'تحويل إلى نقدي: fixture'},
      {...movement,ID:72,PaymentMethodID:2,inOut:'in',invType:'ايرادات',Notes:'تحويل من بطاقة: fixture'},
    ]};
    if(statement.includes(' AS balance')) return {recordset:[{balance:0}]};
    if(statement.includes('SELECT ID, invID')) return {recordset:[{ID:71,invID:5011},{ID:72,invID:5012}]};
    throw Error('Unexpected fixture query');
  });
});
it('replays the original pair without checking a depleted source or writing', async () => {
  const result=await executeTreasuryTransfer(tx,input);
  expect(result).toMatchObject({expenseId:71,incomeId:72,expenseInvID:5011,incomeInvID:5012,amount:100});
  expect(f.query.mock.calls.some(([q])=>/AS balance|INSERT|TblExpINCat/.test(q))).toBe(false);
  expect(f.post).not.toHaveBeenCalled();
});
it('returns conflict for a changed or incomplete same-key input and cannot replace either leg', async () => {
  await expect(executeTreasuryTransfer(tx,{...input,amount:99})).rejects.toMatchObject({statusCode:409});
  f.registry.mockResolvedValueOnce(registry.slice(0,1));
  await expect(executeTreasuryTransfer(tx,input)).rejects.toMatchObject({statusCode:409});
  expect(f.post).not.toHaveBeenCalled();
});
it('checks only the source balance of the authorized branch for a fresh transfer', async () => {
  f.registry.mockResolvedValueOnce([]);
  await expect(executeTreasuryTransfer(tx,input)).rejects.toMatchObject({statusCode:409});
  expect(f.query.mock.calls.find(([q])=>q.includes('AS balance'))).toEqual([
    expect.stringContaining('PaymentMethodID = @pm AND BranchID = @branchId'),
    {branchId:4,pm:1,asOfDate:'2026-12-21'},
  ]);
  expect(f.post).not.toHaveBeenCalled();
});
