import { beforeEach,describe,expect,it,vi } from 'vitest';
import { NextRequest,NextResponse } from 'next/server';
const mocks=vi.hoisted(()=>({auth:vi.fn(),branch:vi.fn(),pool:vi.fn(),query:vi.fn(),input:vi.fn()}));
vi.mock('@/lib/api-auth',()=>({requirePageAccess:mocks.auth,isAuthResult:(value:unknown)=>!(value instanceof NextResponse)}));
vi.mock('@/lib/branch/context',()=>({requireBranchReportAccess:mocks.branch,isActiveBranchContext:(value:unknown)=>!(value instanceof NextResponse)}));
vi.mock('@/lib/db',()=>({getPool:mocks.pool,sql:{UniqueIdentifier:'uuid',Int:'int',Date:'date'}}));
import { GET } from '@/app/api/admin/growth/route';
const auth={ok:true,userId:3,activeBranchId:7,tenantId:'11111111-1111-1111-1111-111111111111'};
const branch={userId:3,branchId:7,branchCode:'GLEEM',branchName:'Gleem',tenantId:auth.tenantId,canViewReports:true,timeZone:'Africa/Cairo'};
const req=(query='')=>new NextRequest('http://localhost/api/admin/growth'+query);
beforeEach(()=>{
 vi.clearAllMocks();mocks.auth.mockResolvedValue(auth);mocks.branch.mockResolvedValue(branch);
 const request={input:mocks.input,query:mocks.query};mocks.input.mockReturnValue(request);mocks.pool.mockResolvedValue({request:()=>request});mocks.query.mockResolvedValue({recordset:[{source:'online',status:'done',count:2,linked:1}]});
});
describe('growth report authorization',()=>{
 it('denies missing page access before branch or query',async()=>{
  mocks.auth.mockResolvedValueOnce(NextResponse.json({}, {status:403}));
  const response=await GET(req());expect(response.status).toBe(403);expect(response.headers.get('cache-control')).toContain('no-store');expect(mocks.branch).not.toHaveBeenCalled();expect(mocks.pool).not.toHaveBeenCalled();
 });
 it('denies cross tenant, branch mismatch and absent reporting permission',async()=>{
  for(const value of [{...branch,tenantId:'other'},{...branch,branchId:9},{...branch,canViewReports:false}]){
   mocks.branch.mockResolvedValueOnce(value);expect((await GET(req())).status).toBe(403);
  }
  expect(mocks.pool).not.toHaveBeenCalled();
 });
 it('rejects forged scope and unbounded periods',async()=>{
  for(const query of ['?branchId=8','?scope=all','?days=999','?days=7&days=90'])expect((await GET(req(query))).status).toBe(400);
  expect(mocks.pool).not.toHaveBeenCalled();
 });
 it('binds tenant and branch, returns only aggregates and no external placeholder numbers',async()=>{
  const response=await GET(req('?days=7'));expect(response.status).toBe(200);
  expect(mocks.auth).toHaveBeenCalledWith('/admin/growth');
  expect(mocks.input).toHaveBeenCalledWith('tenant','uuid',auth.tenantId);
  expect(mocks.input).toHaveBeenCalledWith('branch','int',7);
  const sql=mocks.query.mock.calls[0][0];expect(sql).toContain('l.TenantId = @tenant');expect(sql).toContain('b.BranchID = @branch');expect(sql).not.toMatch(/ClientID|ClientName|Mobile|INSERT|UPDATE|DELETE/i);
  const body=await response.json();expect(body.totals).toMatchObject({bookings:2,completed:2,invoiceLinked:1});expect(body.externalSources.ga4).toBe('not_connected');expect(body.branch).toEqual({id:7,code:'GLEEM',name:'Gleem'});
 });
 it('fails closed without exposing database errors',async()=>{
  mocks.query.mockRejectedValueOnce(new Error('internal secret'));const response=await GET(req());expect(response.status).toBe(503);expect(await response.text()).not.toContain('internal secret');
 });
});

 it('rejects a branch session user mismatch before SQL access',async()=>{
  mocks.branch.mockResolvedValueOnce({...branch,userId:99});
  expect((await GET(req())).status).toBe(403);expect(mocks.pool).not.toHaveBeenCalled();
 });
