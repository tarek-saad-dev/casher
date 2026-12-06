import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const f=vi.hoisted(()=>({query:vi.fn(),begin:vi.fn(),commit:vi.fn(),rollback:vi.fn(),balance:vi.fn()}));
vi.mock('server-only',()=>({}));
vi.mock('@/lib/db',()=>({getPool:async()=>({}),sql:{
  Transaction:class{begin=f.begin;commit=f.commit;rollback=f.rollback;},
  Request:class{input(){return this;}query=f.query;},
  Int:'Int',UniqueIdentifier:'UUID',NVarChar:()=>'',Decimal:()=>'',Date:'Date',
  ISOLATION_LEVEL:{SERIALIZABLE:'SERIALIZABLE'},
}}));
vi.mock('@/lib/services/employeeLedgerService',()=>({getEmployeeMonthlyBranchBalance:f.balance}));
vi.mock('@/lib/employeeLedgerConfig',()=>({isEmployeeLedgerDualWriteEnabled:()=>true}));
vi.mock('@/lib/businessDate',()=>({getCairoCalendarDate:()=> '2026-11-30'}));
import { executeEmployeeMonthCarryover, reverseEmployeeMonthCarryover } from '../employeeMonthCarryoverService';
const p={tenantId:'00000000-0000-0000-0000-000000000001',userId:1,empId:2,branchId:3,
  sourceMonth:'2026-11',destinationMonth:'2026-12',amount:2098.83,
  expectedSourceBalance:2098.83,expectedDestinationBalance:0,requestKey:'12345678-1234-1234-1234-123456789abc'};
const result=(recordset:unknown[])=>({recordset});
function prepare(){
  f.query.mockResolvedValueOnce(result([{EmpID:2}])).mockResolvedValueOnce(result([]))
    .mockResolvedValueOnce(result([{Locked:false}])).mockResolvedValueOnce(result([{Locked:false}]));
}
describe('employee month carryover transaction',()=>{
  beforeEach(()=>vi.resetAllMocks());
  afterEach(()=>vi.clearAllMocks());
  it('writes both linked noncash entries and checks both resulting balances before commit',async()=>{
    prepare();
    f.query.mockResolvedValueOnce(result([{ID:10,Direction:'debit'},{ID:11,Direction:'credit'}]));
    f.balance.mockResolvedValueOnce(2098.83).mockResolvedValueOnce(0).mockResolvedValueOnce(0).mockResolvedValueOnce(2098.83);
    const r=await executeEmployeeMonthCarryover(p);
    expect(r).toMatchObject({success:true,sourceEntryId:10,destinationEntryId:11,amount:2098.83,idempotentReplay:false});
    expect(f.begin).toHaveBeenCalledWith('SERIALIZABLE');
    const insert=f.query.mock.calls[4][0];
    expect(insert).toContain("N'debit',N'settlement'");
    expect(insert).toContain("N'credit',N'settlement'");
    expect(insert).toContain('@ref,NULL,NULL,NULL');
    expect(f.commit).toHaveBeenCalledOnce();
    expect(f.rollback).not.toHaveBeenCalled();
  });
  it('replays the same linked operation without posting again',async()=>{
    f.query.mockResolvedValueOnce(result([{EmpID:2}])).mockResolvedValueOnce(result([
      {ID:10,EntryDirection:'debit',PayrollMonth:p.sourceMonth,EntryReason:'settlement',Amount:p.amount,IsVoided:false,CashMoveID:null},
      {ID:11,EntryDirection:'credit',PayrollMonth:p.destinationMonth,EntryReason:'settlement',Amount:p.amount,IsVoided:false,CashMoveID:null},
    ]));
    expect(await executeEmployeeMonthCarryover(p)).toMatchObject({idempotentReplay:true,sourceEntryId:10,destinationEntryId:11});
    expect(f.query).toHaveBeenCalledTimes(2);
    expect(f.balance).not.toHaveBeenCalled();
  });
  it('rejects a changed balance after preview before inserting',async()=>{
    prepare(); f.balance.mockResolvedValueOnce(1000).mockResolvedValueOnce(0);
    await expect(executeEmployeeMonthCarryover(p)).rejects.toThrow('تغير الرصيد');
    expect(f.query).toHaveBeenCalledTimes(4);
    expect(f.commit).not.toHaveBeenCalled();
    expect(f.rollback).toHaveBeenCalledOnce();
  });
  it('blocks a locked period',async()=>{
    f.query.mockResolvedValueOnce(result([{EmpID:2}])).mockResolvedValueOnce(result([])).mockResolvedValueOnce(result([{Locked:true}]));
    await expect(executeEmployeeMonthCarryover(p)).rejects.toThrow('مقفول');
    expect(f.balance).not.toHaveBeenCalled();
    expect(f.rollback).toHaveBeenCalledOnce();
  });
  it('rolls back on an incomplete insert or inconsistent balances',async()=>{
    prepare();
    f.query.mockResolvedValueOnce(result([{ID:10,Direction:'debit'}]));
    f.balance.mockResolvedValueOnce(2098.83).mockResolvedValueOnce(0);
    await expect(executeEmployeeMonthCarryover(p)).rejects.toThrow('القيدين');
    expect(f.commit).not.toHaveBeenCalled();
    expect(f.rollback).toHaveBeenCalledOnce();
  });
  it('refuses employees outside the authorized tenant/branch',async()=>{
    f.query.mockResolvedValueOnce(result([]));
    await expect(executeEmployeeMonthCarryover(p)).rejects.toThrow('غير متاح');
    expect(f.query).toHaveBeenCalledTimes(1);
    expect(f.rollback).toHaveBeenCalledOnce();
  });
});

describe('employee month carryover reversal',()=>{
  beforeEach(()=>vi.resetAllMocks());
  const ref='MonthCarryover:'+p.requestKey;
  const command={tenantId:p.tenantId,userId:p.userId,empId:p.empId,branchId:p.branchId,reference:ref,reason:'تصحيح ترحيل'};
  const rows=[
    {ID:10,RefType:ref,PayrollMonth:p.sourceMonth,EntryDate:'2026-11-30',EntryDirection:'debit',EntryReason:'settlement',Amount:p.amount,IsVoided:false,CashMoveID:null,AttendanceID:null},
    {ID:11,RefType:ref,PayrollMonth:p.destinationMonth,EntryDate:'2026-12-01',EntryDirection:'credit',EntryReason:'settlement',Amount:p.amount,IsVoided:false,CashMoveID:null,AttendanceID:null},
  ];
  function prepareReverse(){
    f.query.mockResolvedValueOnce(result([{EmpID:2}])).mockResolvedValueOnce(result(rows))
      .mockResolvedValueOnce(result([{Locked:false}])).mockResolvedValueOnce(result([{Locked:false}]));
  }
  it('restores both month balances with compensating entries and preserves originals',async()=>{
    prepareReverse();f.query.mockResolvedValueOnce(result([{ID:12},{ID:13}]));
    f.balance.mockResolvedValueOnce(0).mockResolvedValueOnce(p.amount).mockResolvedValueOnce(p.amount).mockResolvedValueOnce(0);
    expect(await reverseEmployeeMonthCarryover(command)).toMatchObject({success:true,idempotentReplay:false,reference:ref+':reverse'});
    expect(f.query.mock.calls[4][0]).toContain("N'credit',N'settlement'");
    expect(f.query.mock.calls[4][0]).toContain("N'debit',N'settlement'");
    expect(f.commit).toHaveBeenCalledOnce();
  });
  it('rejects a reversal when the destination balance has already been spent',async()=>{
    prepareReverse();f.balance.mockResolvedValueOnce(0).mockResolvedValueOnce(500);
    await expect(reverseEmployeeMonthCarryover(command)).rejects.toThrow('لم يعد متاحاً');
    expect(f.query).toHaveBeenCalledTimes(4);
    expect(f.commit).not.toHaveBeenCalled();expect(f.rollback).toHaveBeenCalledOnce();
  });
  it('replays an existing reversal without inserting again',async()=>{
    const reversed=rows.map((r,i)=>({...r,ID:12+i,RefType:ref+':reverse',EntryDirection:i===0?'credit':'debit'}));
    f.query.mockResolvedValueOnce(result([{EmpID:2}])).mockResolvedValueOnce(result([...rows,...reversed]));
    expect(await reverseEmployeeMonthCarryover(command)).toMatchObject({idempotentReplay:true});
    expect(f.query).toHaveBeenCalledTimes(2);expect(f.balance).not.toHaveBeenCalled();
  });
  it('rejects a reversal of a reversal',async()=>{
    await expect(reverseEmployeeMonthCarryover({...command,reference:ref+':reverse'})).rejects.toThrow('راجع مرجع');
    expect(f.query).not.toHaveBeenCalled();
  });
});
