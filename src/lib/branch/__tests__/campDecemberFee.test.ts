import {describe,expect,it,vi,beforeEach} from 'vitest';
vi.mock('server-only',()=>({}));
const m=vi.hoisted(()=>({query:vi.fn(),begin:vi.fn(),commit:vi.fn(),rollback:vi.fn(),auth:vi.fn(),tenantScope:vi.fn()}));
vi.mock('@/lib/db',()=>({getPool:async()=>({}),sql:{Transaction:class{begin=m.begin;commit=m.commit;rollback=m.rollback;},
 Request:class{input(){return this;}query=m.query;},ISOLATION_LEVEL:{SERIALIZABLE:1},Int:'Int',Date:'Date',NVarChar:()=>''}}));
vi.mock('@/lib/api-auth',()=>({requireAdmin:m.auth,isAuthResult:(x:unknown)=>Boolean((x as {tenantId?:string})?.tenantId)}));
vi.mock('@/lib/branch/context',()=>({branchAdminTenantScopeResponse:m.tenantScope}));
vi.mock('@/lib/branch',()=>({branchNow:()=>new Date('2026-12-30T10:00:00Z')}));
import {NextRequest,NextResponse} from 'next/server';
import {campFeePhase,CAMP_FEE_NOTE,CAMP_FEE_CONFIRMATION} from '@/lib/branch/campDecemberFeePolicy';
import {campDecemberFee,campFeeScopeSql,campFeePeriodsSql,campFeeInsertSql} from '@/lib/branch/campDecemberFee';
import {GET,POST} from '@/app/api/admin/partners/fee/camp-december/route';

const tenantId='11111111-1111-4111-8111-111111111111';
const userId=77;
const branchRows=[{BranchID:1,TenantId:tenantId,BranchCode:'GLEEM'},{BranchID:3,TenantId:tenantId,BranchCode:'CAMP_CAESAR'}];
const existing={ManagementFeeID:15,BranchID:3,FeePercent:0,EffectiveFrom:'2026-12-01',EffectiveTo:null,Notes:CAMP_FEE_NOTE};
const req=(body:object)=>new NextRequest('https://example.test/api/admin/partners/fee/camp-december',{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
const rows=(periods:object[]=[])=>m.query.mockResolvedValueOnce({recordset:branchRows}).mockResolvedValueOnce({recordset:periods});
beforeEach(()=>{vi.clearAllMocks();m.query.mockReset();m.auth.mockResolvedValue({tenantId,userId});m.tenantScope.mockResolvedValue(null);});
describe('exact Camp management fee correction',()=>{
 it('permits the requested branch/date only, rejects other and conflicting rows',()=>{
  const p={branchId:3,feePercent:0,effectiveFrom:'2026-12-01',effectiveTo:null,notes:CAMP_FEE_NOTE};
  expect(campFeePhase([])).toBe('preview');expect(campFeePhase([p])).toBe('applied');
  expect(campFeePhase([p,p])).toBe('conflict');
  for(const change of [{branchId:1},{branchId:null},{feePercent:10},{effectiveFrom:'2026-11-01'},{effectiveTo:'2026-12-31'},{notes:null}])
    expect(campFeePhase([{...p,...change}])).toBe('conflict');
 });
 it('previews with no insert and commits under a serializable transaction',async()=>{
  rows();expect(await campDecemberFee({tenantId,userId,apply:false})).toEqual({status:'preview'});
  expect(m.query.mock.calls.map(c=>c[0])).toEqual([campFeeScopeSql,campFeePeriodsSql]);
  expect(m.begin).toHaveBeenCalledWith(1);expect(m.commit).toHaveBeenCalledOnce();
 });
 it('inserts one exact branch-local open period, with actor, and never updates old rows',async()=>{
  rows();m.query.mockResolvedValueOnce({recordset:[{ManagementFeeID:15}]});
  expect(await campDecemberFee({tenantId,userId,apply:true})).toEqual({status:'applied',managementFeeId:15});
  expect(campFeeInsertSql).toContain('VALUES (3,0,@effectiveFrom,NULL,@note,@actor)');
  expect(campFeeInsertSql).not.toMatch(/\b(?:UPDATE|DELETE)\b/i);
  expect(m.query.mock.calls.map(c=>c[0])).toEqual([campFeeScopeSql,campFeePeriodsSql,campFeeInsertSql]);
  expect(m.commit).toHaveBeenCalledOnce();
 });
 it('replays the recorded exact result without inserting again',async()=>{
  rows([existing]);expect(await campDecemberFee({tenantId,userId,apply:true})).toEqual({status:'applied',managementFeeId:15});
  expect(m.query).toHaveBeenCalledTimes(2);
 });
 it('rejects changed baseline and cross-tenant identities without writing',async()=>{
  rows([{...existing,BranchID:null}]);expect(await campDecemberFee({tenantId,userId,apply:true})).toEqual({status:'conflict'});
  expect(m.query).toHaveBeenCalledTimes(2);expect(m.rollback).toHaveBeenCalledOnce();
  m.query.mockClear();m.query.mockResolvedValueOnce({recordset:[branchRows[0],{...branchRows[1],TenantId:'other'}]});
  expect(await campDecemberFee({tenantId,userId,apply:true})).toEqual({status:'forbidden'});expect(m.query).toHaveBeenCalledTimes(1);
 });
 it('requires a signed admin and exact confirmation, rejects injected/global parameters',async()=>{
  m.auth.mockResolvedValueOnce(NextResponse.json({error:'denied'},{status:403}));
  expect((await GET()).status).toBe(403);
  expect((await POST(req({confirmation:'wrong'}))).status).toBe(400);
  expect((await POST(req({confirmation:CAMP_FEE_CONFIRMATION,branchId:1}))).status).toBe(400);
  expect(m.query).not.toHaveBeenCalled();
 });
 it('preview and apply route disclose fixed scope and reject changes, not guess',async()=>{
  rows();const preview=await GET();expect(preview.status).toBe(200);expect(await preview.json()).toMatchObject({status:'preview',branchId:3,before:10,after:0,gleemDecember:10,november:5,effectiveFrom:'2026-12-01'});
  rows([{...existing,BranchID:1}]);expect((await POST(req({confirmation:CAMP_FEE_CONFIRMATION}))).status).toBe(409);
 });
});
