import {describe,it,expect,vi,beforeEach} from 'vitest';
const ctx=vi.hoisted(()=>({commit:vi.fn(),rollback:vi.fn(),queries:[] as string[],poolQueries:[] as string[],liquidity:1200,foreign:false,closed:false,replay:null as Record<string,unknown>|null,failLeg:false,balance:vi.fn(),ids:0,actors:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}));
vi.mock('server-only',()=>({}));
vi.mock('@/lib/employeeLedgerConfig',()=>({isEmployeeLedgerDualWriteEnabled:()=>true}));
vi.mock('@/platform/masterData/tenantScope',()=>({requireMasterDataTenantId:(id:string)=>id,resolveLegacyBranchTenantId:async(id:number)=>ctx.foreign&&id===2?'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb':ctx.actors}));
vi.mock('@/modules/operations/infra/businessDayLock',()=>({lockOpenBusinessDay:async()=>{if(ctx.closed)throw Error('closed day');return {newDay:'2026-10-15'}}}));
vi.mock('@/lib/branch/repository',()=>({listActiveBranches:async()=>[{branchId:1,branchCode:'CAMP_CAESAR',branchName:'Camp',lifecycleStatus:'LIVE'},{branchId:2,branchCode:'GLEEM',branchName:'Gleem',lifecycleStatus:'LIVE'}]}));
vi.mock('@/lib/services/employeeLedgerService',()=>({getEmployeeBranchBalance:vi.fn(),getEmployeeMonthlyBranchBalance:ctx.balance,validateLedgerMonth:()=>null}));
vi.mock('@/lib/db',()=>{
 class Req {input(){return this;} async query(text:string){
 ctx.queries.push(text);
 if(text.includes('AS linkedSettlementId'))return {recordset:[{linkedSettlementId:55}]};
 if(text.includes('SELECT EmpID FROM dbo.TblEmp'))return {recordset:[{EmpID:10}]};
 if(text.includes('s.IdempotencyKey = @key'))return {recordset:ctx.replay?[ctx.replay]:[]};
 if(text.includes('SELECT PaymentID FROM dbo.TblPaymentMethods'))return {recordset:[{PaymentID:5}]};
 if(text.includes('AS balance'))return {recordset:[{balance:ctx.liquidity}]};
 if(text.includes('INSERT INTO dbo.TblEmpBranchSettlement'))return {recordset:[{SettlementID:55}]};
 if(text.includes('SELECT TOP 1 ExpINID')||text.includes('SELECT TOP (1) ExpINID'))return {recordset:[{ExpINID:5}]};
 if(text.includes('INSERT INTO dbo.TblCashMove')){if(ctx.failLeg&&ctx.ids===1)throw Error('fixture second cash leg fails');return {recordset:[{ID:++ctx.ids}]};}
 if(text.includes('INSERT INTO dbo.TblEmpLedgerEntry'))return {recordset:[{ID:++ctx.ids}]};
 return {recordset:[],rowsAffected:[1]};}}
 return {getPool:async()=>({request:()=>new Req()}),allocateInvID:async()=>7001,sql:{Request:Req,Transaction:class{async begin(){} async commit(){ctx.commit()} async rollback(){ctx.rollback()}},ISOLATION_LEVEL:{SERIALIZABLE:0},Int:0,BigInt:0,Date:0,UniqueIdentifier:0,NVarChar:()=>0,Decimal:()=>0,MAX:0}};
});
import {executeInterBranchSettlement} from '@/lib/services/employeeLedgerInterBranchSettlementService';
const command={empId:10,tenantId:ctx.actors,sourceBranchId:1,destBranchId:2,amount:800,settlementDate:'2026-10-15',payrollMonth:'2026-10',settlementType:'cash_transfer' as const,cashConfirmed:true,paymentMethodId:5,sourceBusinessDayId:101,destBusinessDayId:202,createdByUserId:12,idempotencyKey:'11111111-1111-4111-8111-111111111111'};
beforeEach(()=>{ctx.commit.mockClear();ctx.rollback.mockClear();ctx.queries=[];ctx.liquidity=1200;ctx.closed=false;ctx.foreign=false;ctx.replay=null;ctx.failLeg=false;ctx.ids=0;ctx.balance.mockReset().mockResolvedValueOnce(3000).mockResolvedValueOnce(-800).mockResolvedValueOnce(2200).mockResolvedValueOnce(0);});
describe('confirmed employee cash settlement',()=>{
 it('posts exactly two cash and two ledger legs',async()=>{const v=await executeInterBranchSettlement(command);expect(v).toMatchObject({settlementId:55,sourceCashMoveId:1,destCashMoveId:2,sourceLedgerEntryId:3,destLedgerEntryId:4,sourceBalanceAfter:2200,destBalanceAfter:0,totalBefore:2200,totalAfter:2200});expect(ctx.commit).toHaveBeenCalledTimes(1);});
 it('rejects missing confirmation and ledger only before query',async()=>{for(const input of [{...command,cashConfirmed:false},{...command,settlementType:'ledger_only' as const}])await expect(executeInterBranchSettlement(input)).rejects.toThrow();expect(ctx.queries).toEqual([]);});
 it('rejects insufficient actual method liquidity before posting',async()=>{ctx.liquidity=799.99;await expect(executeInterBranchSettlement(command)).rejects.toThrow();expect(ctx.ids).toBe(0);expect(ctx.rollback).toHaveBeenCalledTimes(1);});
 it('rejects foreign branch and closed day',async()=>{ctx.foreign=true;await expect(executeInterBranchSettlement(command)).rejects.toThrow();expect(ctx.ids).toBe(0);ctx.foreign=false;ctx.closed=true;await expect(executeInterBranchSettlement(command)).rejects.toThrow();expect(ctx.rollback).toHaveBeenCalledTimes(1);expect(ctx.ids).toBe(0);});
 it('rolls back when second cash leg fails',async()=>{ctx.failLeg=true;await expect(executeInterBranchSettlement(command)).rejects.toThrow();expect(ctx.rollback).toHaveBeenCalledTimes(1);expect(ctx.commit).not.toHaveBeenCalled();});
 it('replays exact request and refuses mismatched amount',async()=>{ctx.replay={SettlementID:77,Amount:800,SettlementType:'cash_transfer',EmpID:10,CreatedByUserID:12,SettlementDate:'2026-10-15',SourceBranchID:1,DestBranchID:2,SourceCashMoveID:1,DestCashMoveID:2,SourceLedgerEntryID:3,DestLedgerEntryID:4,SourceMethod:5,DestMethod:5,PayrollMonth:'2026-10',IsVoided:false,Notes:null};ctx.balance.mockReset().mockResolvedValueOnce(2200).mockResolvedValueOnce(0);expect(await executeInterBranchSettlement(command)).toMatchObject({settlementId:77,idempotentReplay:true});await expect(executeInterBranchSettlement({...command,amount:700})).rejects.toThrow();expect(ctx.ids).toBe(0);});
});
