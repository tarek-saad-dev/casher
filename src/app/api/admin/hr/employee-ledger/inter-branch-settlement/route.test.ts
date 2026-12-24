import {NextRequest} from 'next/server';
import {beforeEach,describe,expect,it,vi} from 'vitest';
const c=vi.hoisted(()=>({tenant:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',other:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',auth:true,viewOnly:false,foreign:false,execute:vi.fn(),preview:vi.fn(),history:vi.fn(),days:vi.fn()}));
vi.mock('@/lib/businessDate',()=>({getCairoMonthCloseAwareDate:()=> '2026-10-15'}));
vi.mock('@/lib/api-auth',()=>({requireAdmin:async()=>c.auth?{userId:12,tenantId:c.tenant}:new Response('',{status:403}),requirePageAccess:async()=>({userId:12,tenantId:c.tenant}),isAuthResult:(v:unknown)=>!(v instanceof Response)}));
vi.mock('@/lib/branch/context',()=>({requireBranchOperationAccess:async()=>({branchId:1,tenantId:c.tenant,userId:12}),isActiveBranchContext:()=>true}));
vi.mock('@/lib/branch/repository',()=>({listUserValidBranchAccess:async()=>[{branchId:1,canOperate:true,canViewReports:true},{branchId:2,canOperate:!c.viewOnly,canViewReports:true,canSwitch:true}],listActiveBranches:async()=>[{branchId:1},{branchId:2}]}));
vi.mock('@/platform/masterData/tenantScope',()=>({requireMasterDataTenantId:(t:string)=>t,resolveLegacyBranchTenantId:async(id:number)=>c.foreign&&id===2?c.other:c.tenant}));
vi.mock('@/lib/branch/operationalGates',()=>({resolveBranchDayForDate:async(id:number,date:string)=>{c.days(id,date);return {ok:true,day:{id:id+100}};}}));
vi.mock('@/lib/services/employeeLedgerInterBranchSettlementService',()=>({EmployeeLedgerInterBranchSettlementError:class extends Error{},executeInterBranchSettlement:c.execute,previewInterBranchSettlement:c.preview,listInterBranchSettlements:c.history,voidInterBranchSettlement:vi.fn()}));
import {GET,POST,DELETE} from './route';
const url='http://localhost/api/admin/hr/employee-ledger/inter-branch-settlement';
const payload={empId:10,sourceBranchId:1,destBranchId:2,amount:800,date:'2026-10-15',month:'2026-10',settlementType:'cash_transfer',cashConfirmed:true,paymentMethodId:5,idempotencyKey:'11111111-1111-4111-8111-111111111111'};
function body(method:string,value:object){return new NextRequest(url,{method,headers:{'content-type':'application/json'},body:JSON.stringify(value)});}
beforeEach(()=>{c.auth=true;c.viewOnly=false;c.foreign=false;c.execute.mockReset().mockResolvedValue({success:true});c.preview.mockReset().mockResolvedValue({pairs:[]});c.history.mockReset().mockResolvedValue([]);c.days.mockClear();});
describe('employee interbranch cash settlement route',()=>{
it('uses signed scope, exact day refs and verified cash confirmation',async()=>{expect((await POST(body('POST',payload))).status).toBe(201);expect(c.execute).toHaveBeenCalledWith(expect.objectContaining({tenantId:c.tenant,createdByUserId:12,sourceBusinessDayId:101,destBusinessDayId:102,cashConfirmed:true,amount:800}));});
it('refuses view-only, foreign, or unauthorised peer before opening days',async()=>{c.viewOnly=true;expect((await POST(body('POST',payload))).status).toBe(403);c.viewOnly=false;c.foreign=true;expect((await POST(body('POST',payload))).status).toBe(403);c.auth=false;expect((await POST(body('POST',payload))).status).toBe(403);expect(c.execute).not.toHaveBeenCalled();expect(c.days).not.toHaveBeenCalled();});
it('blocks ledger-only or absent confirmation',async()=>{expect((await POST(body('POST',{...payload,settlementType:'ledger_only'}))).status).toBe(400);expect((await POST(body('POST',{...payload,cashConfirmed:false}))).status).toBe(400);expect(c.execute).not.toHaveBeenCalled();});
it('passes only authorized tenant peers into preview and history',async()=>{c.foreign=true;await GET(new NextRequest(url+'?empId=10&month=2026-10'));expect(c.preview).toHaveBeenCalledWith(expect.objectContaining({empId:10,tenantId:c.tenant,authorizedBranchIds:[1]}));await GET(new NextRequest(url+'?empId=10&list=1&month=2026-10'));expect(c.history).toHaveBeenCalledWith({empId:10,tenantId:c.tenant,authorizedBranchIds:[1],payrollMonth:'2026-10'});});
it('refuses reversal without actual confirmation or caller supplied method/date',async()=>{for(const b of [{settlementId:1,voidReason:'return'},{settlementId:1,voidReason:'return',cashConfirmed:true,paymentMethodId:2},{settlementId:1,voidReason:'return',cashConfirmed:true,date:'2026-10-15'}])expect((await DELETE(body('DELETE',b))).status).toBe(400);});
});
