import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createExpenseThroughTreasury } from '@/apps/treasury/application/createExpense';
import type { TreasuryWritePorts } from '@/lib/treasuryComposition';
import type { Transaction } from 'mssql';

const h=vi.hoisted(()=>({blocked:false,mapped:true,prior:false,post:vi.fn(async()=>42),lookup:vi.fn()}));
vi.mock('@/lib/db',()=>({sql:{
  Request:class{ input(){return this;} async query(q:string){h.lookup(q);if(q.includes('FROM dbo.TblExpINCat')&&!q.includes('TblExpCatEmpMap'))return {recordset:[{ExpINID:8}]};
  if(q.includes('FROM dbo.TblPaymentMethods'))return {recordset:[{ok:1}]};
  if(q.includes('TblExpCatEmpMap'))return {recordset:h.mapped?[{employeeId:5}]:[]};
  if(q.includes('TblEmpExpensePolicy'))return {recordset:[{employeeId:5,allowExpenses:!h.blocked}]};
  throw new Error('unexpected query: '+q);
  }}, Int:0,UniqueIdentifier:0,NVarChar:()=>0,
}}));
vi.mock('@/apps/treasury/internal/idempotencyStore',()=>({findRegistryByKey:vi.fn(async()=>h.prior?{CashMoveId:42}:null)}));
vi.mock('@/lib/services/productTargetWithdrawalPurpose',()=>({authorizeEmployeeWithdrawalPurpose:vi.fn()}));
const untyped=vi.hoisted(()=>vi.fn());
vi.mock('@/lib/services/productPayoutCashMutationGuard',()=>({assertNoUntypedProductWithdrawal:untyped}));
const tx={} as Transaction;
const ports={tenantId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',actor:{actorId:'1'},calendar:{resolveFinancialWriteContext:async()=>({scope:'SHIFT',shiftInstanceId:1,businessDayId:2,businessDate:'2026-12-26'})},moneyMovement:{post:h.post}} as unknown as TreasuryWritePorts;
const input={locationId:1,categoryId:8,paymentMethodId:1,amount:10,idempotencyKey:'x'};
describe('employee expense policy in the treasury creation path',()=>{
  beforeEach(()=>{h.blocked=false;h.mapped=true;h.prior=false;h.post.mockClear();h.lookup.mockClear();});
  it('blocks an ordinary mapped employee expense before cash posting', async()=>{
    h.blocked=true;
    await expect(createExpenseThroughTreasury(tx,ports,input)).rejects.toThrow('هذا الموظف غير مسموح له بالمصروفات');
    expect(h.post).not.toHaveBeenCalled();
  });
  it('blocks an explicitly selected employee regardless of withdrawal purpose',async()=>{
    h.blocked=true;
    await expect(createExpenseThroughTreasury(tx,ports,{...input,employeePurpose:{employeeId:5,branchId:1,actorUserId:1,purpose:{kind:'product',creditPostingId:1,requestId:'x'}}})).rejects.toThrow('هذا الموظف غير مسموح له بالمصروفات');
    expect(h.post).not.toHaveBeenCalled();
  });
  it('allows normal expenses and enabled employee expenses again',async()=>{
    h.blocked=true;h.mapped=false;
    expect(await createExpenseThroughTreasury(tx,ports,input)).toEqual({cashMoveId:42,idempotentReplay:false});
    h.mapped=true;h.blocked=false;
    expect(await createExpenseThroughTreasury(tx,ports,input)).toEqual({cashMoveId:42,idempotentReplay:false});
    expect(h.post).toHaveBeenCalledTimes(2);
  });
  it('preserves a previously committed exact replay after disabling',async()=>{
    h.blocked=true;h.prior=true;
    expect(await createExpenseThroughTreasury(tx,ports,input)).toEqual({cashMoveId:42,idempotentReplay:true});
    expect(h.post).toHaveBeenCalledTimes(1);
    expect(h.lookup.mock.calls.some(([q])=>q.includes('TblEmpExpensePolicy'))).toBe(false);
  });
  it('records an advance for an employee with product target without any purpose check (one balance)',async()=>{
    untyped.mockRejectedValue(Object.assign(new Error('يلزم تحديد الغرض'),{statusCode:409}));
    expect(await createExpenseThroughTreasury(tx,ports,{...input,amount:150})).toEqual({cashMoveId:42,idempotentReplay:false});
    expect(untyped).not.toHaveBeenCalled();
  });
});
