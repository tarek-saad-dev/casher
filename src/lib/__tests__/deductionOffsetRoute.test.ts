import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from '@/app/api/deductions/route';

const cx = vi.hoisted(() => ({
  failLink: false, authorized: true,
  rows: [] as string[], pending: [] as string[], events: [] as string[],
  pendingReplay: null as null | Record<string,unknown>, replay: null as null | Record<string,unknown>,
  next: 9001,
}));
vi.mock('@/lib/session', () => ({getSession:async()=>({UserID:1})}));
vi.mock('@/lib/businessDate', () => ({getCairoInvTimeDotStr:()=> '12:00'}));
vi.mock('@/lib/treasury/liveCashMoveSql', () => ({liveCashMovePredicate:()=> '1=1'}));
vi.mock('@/platform/masterData/tenantScope', () => ({tenantIdForBranchContext:async()=> '11111111-1111-4111-8111-111111111111'}));
vi.mock('@/platform/masterData/financeCategories', () => ({ensureTenantFinanceCategory:async()=>{cx.events.push('category');cx.pending.push('category');return 5;}}));
vi.mock('@/lib/branch', () => ({requireActiveBranchContext:vi.fn(),isActiveBranchContext:vi.fn()}));
vi.mock('@/lib/branch/operationalGates', () => ({
  resolveBranchDayAndShiftForWrite:async()=>({ok:true,branch:{branchId:7,branchCode:'fixture'},day:{id:8},shift:{userId:1}}),
  lockOperationalWrite:async()=>{cx.events.push('locked-day');},branchErrorResponse:()=>null,
}));
vi.mock('@/lib/branch/financialOwnershipPolicy', () => ({
  finalizeCurrentFinancialWrite:()=>cx.authorized
    ? {ok:true,ownership:{shiftMoveId:9,businessDayId:8,businessDate:'2026-12-21'}}
    : {ok:false,response:Response.json({error:'scope rejected'},{status:403})},
}));
vi.mock('@/lib/branch/bookingQueueOwnership', () => ({isEmployeeEligibleForBranchBookings:async()=>true}));
vi.mock('@/lib/services/employeeLedgerDualWrite', () => ({
  EmployeeLedgerDualWriteError:class extends Error {},
  formatLedgerEntryDate:(v:string)=>v,
  syncAdvanceLedgerForDeductionCashMove:async()=>{cx.events.push('debit');cx.pending.push('debit');return {ledgerDualWrite:true};},
}));
vi.mock('@/lib/db',()=>{
  class Request {
    args:Record<string,unknown>={};
    input(key:string,_type:unknown,value:unknown){this.args[key]=value;return this;}
    async query(query:string){
      if(query.includes('SELECT e.EmpID, e.EmpName')) return {recordset:[{EmpID:2,EmpName:'fixture',AdvanceExpINID:4,AdvanceCatName:'fixture'}]};
      if(query.includes('SELECT l.CommandHash')){cx.events.push('read-key');return {recordset:cx.replay?[cx.replay]:[]};}
      if(query.includes('INSERT INTO [dbo].[TblCashMove]')){
        const kind=this.args.inOut==='out'?'cash-out':'cash-in';
        cx.events.push(kind);cx.pending.push(kind);
        return {recordset:[{ID:kind==='cash-out'?101:102,ReceiptDate:'2026-12-21',ReceiptTime:'12.00'}]};
      }
      if(query.includes('INSERT dbo.TreasuryDeductionOffsetLink')){
        cx.events.push('link-attempt');
        if(cx.failLink)throw Error('synthetic link failure');
        cx.pending.push('link');
        cx.pendingReplay={CommandHash:this.args.commandHash,BranchId:this.args.branchId,OutCashMoveId:101,ExpenseInvId:9001,IncomeInvId:9002,ReceiptDate:'2026-12-21',ReceiptTime:'12.00'};
        return {recordset:[]};
      }
      throw Error('Unmodeled query in HTTP transaction fixture');
    }
  }
  return {
    getPool:async()=>({request:()=>new Request()}),
    allocateInvID:async()=>{cx.events.push('allocate');return cx.next++;},
    sql:{Request,Transaction:class {
      async begin(level:string){cx.events.push(level);}
      async commit(){cx.events.push('commit');cx.rows.push(...cx.pending);cx.pending=[];if(cx.pendingReplay)cx.replay=cx.pendingReplay;cx.pendingReplay=null;}
      async rollback(){cx.events.push('rollback');cx.pending=[];cx.pendingReplay=null;}
    },ISOLATION_LEVEL:{SERIALIZABLE:'serializable'},Int:'int',Date:'date',UniqueIdentifier:'guid',MAX:'max',
      Char:()=> 'char',Decimal:()=> 'decimal',NVarChar:()=> 'nvarchar'},
  };
});

const key='da1bbe10-94ab-42b3-88bf-76dd0905b301';
const request=(amount=25.75,requestKey=key)=>new NextRequest('http://localhost/api/deductions',{
  method:'POST',headers:{'content-type':'application/json','idempotency-key':requestKey},
  body:JSON.stringify({employeeId:2,paymentMethodId:3,amount}),
});
beforeEach(()=>{
  vi.stubEnv('TREASURY_DEDUCTION_OFFSET_CAPTURE_ENABLED','true');
  vi.stubEnv('TREASURY_DEDUCTION_OFFSET_CLASSIFICATION_ENABLED','true');
  vi.stubEnv('FINANCIAL_REPORT_CLASSIFICATION_ENABLED','true');
  cx.authorized=true;cx.failLink=false;cx.events=[];cx.rows=[];cx.pending=[];cx.replay=null;cx.pendingReplay=null;cx.next=9001;
});
afterEach(()=>vi.unstubAllEnvs());

describe('canonical deduction POST with mocked operational identity and database',()=>{
  it('commits the complete pair once, replays exact refs without allocating, and returns 409 on changed data',async()=>{
    const original=await POST(request());
    expect(original.status).toBe(201);
    expect(cx.rows).toEqual(['category','cash-out','debit','cash-in','link']);
    expect(cx.events).toEqual(['serializable','locked-day','read-key','category','allocate','cash-out','debit','allocate','cash-in','link-attempt','commit']);
    cx.events=[];
    const retry=await POST(request());
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({replayed:true,deductionInvID:9001,deductionCashMoveId:101,incomeInvID:9002,receiptDate:'2026-12-21',receiptTime:'12.00'});
    expect(cx.events).toEqual(['serializable','locked-day','read-key','commit']);
    cx.events=[];
    const conflict=await POST(request(26));
    expect(conflict.status).toBe(409);
    expect(cx.events).toEqual(['serializable','locked-day','read-key','rollback']);
    expect(cx.rows).toHaveLength(5);
  });
  it('rolls back both cash legs and the debit if exact linkage fails',async()=>{
    cx.failLink=true;
    expect((await POST(request())).status).toBe(500);
    expect(cx.events).toContain('category');
    expect(cx.events.slice(-4)).toEqual(['allocate','cash-in','link-attempt','rollback']);
    expect(cx.rows).toEqual([]);
    expect(cx.pending).toEqual([]);
    expect(cx.replay).toBeNull();
  });
  it('does not enter the transaction when branch ownership or the request key is rejected',async()=>{
    cx.authorized=false;
    expect((await POST(request())).status).toBe(403);
    cx.authorized=true;
    expect((await POST(request(25.75,'invalid'))).status).toBe(400);
    expect(cx.events).toEqual([]);
  });
});

it.each([false,true].flatMap(capture=>[false,true].flatMap(reader=>[false,true].map(general=>[capture,reader,general]))))(
  'requires compatible reader flags only when capture is on (%s %s %s)', async (capture,reader,general)=>{
    vi.stubEnv('TREASURY_DEDUCTION_OFFSET_CAPTURE_ENABLED',String(capture));
    vi.stubEnv('TREASURY_DEDUCTION_OFFSET_CLASSIFICATION_ENABLED',String(reader));
    vi.stubEnv('FINANCIAL_REPORT_CLASSIFICATION_ENABLED',String(general));
    const reply=await POST(request());
    if(capture&&!(reader&&general)){
      expect(reply.status).toBe(503);
      expect(await reply.json()).toMatchObject({code:'DEDUCTION_CAPTURE_READER_DISABLED'});
      expect(cx.events).toEqual([]);
    }else{
      expect(reply.status).toBe(201);
      expect(cx.rows.includes('link')).toBe(capture);
      if(!capture)expect(await reply.json()).not.toHaveProperty('receiptDate');
    }
  });
