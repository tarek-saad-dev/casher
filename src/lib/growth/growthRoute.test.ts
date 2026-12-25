import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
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
 vi.clearAllMocks();vi.stubEnv('GROWTH_MARKETING_REPORT_ENABLED','false');mocks.auth.mockResolvedValue(auth);mocks.branch.mockResolvedValue(branch);
 const request={input:mocks.input,query:mocks.query};mocks.input.mockReturnValue(request);mocks.pool.mockResolvedValue({request:()=>request});mocks.query.mockResolvedValue({recordset:[{source:'online',status:'done',count:2,linked:1}]});
});
afterEach(()=>vi.unstubAllEnvs());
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

describe('optional monthly attribution',()=>{
 it('does not probe or read attribution when disabled',async()=>{
  const body=await (await GET(req())).json();
  expect(body.marketing.status).toBe('disabled');
  expect(body.marketing.totals).toBeUndefined();
  expect(mocks.query).toHaveBeenCalledTimes(1);
 });
 it('returns unavailable on missing column without issuing monthly query',async()=>{
  vi.stubEnv('GROWTH_MARKETING_REPORT_ENABLED','true');
  mocks.query.mockResolvedValueOnce({recordset:[{source:'online',status:'done',count:2,linked:1}]}).mockResolvedValueOnce({recordset:[{ok:0}]});
  const body=await (await GET(req())).json();
  expect(body.marketing.status).toBe('unavailable');expect(body.marketing.totals).toBeUndefined();
  expect(body.totals.bookings).toBe(2);expect(mocks.query).toHaveBeenCalledTimes(2);
 });
 it('reuses authorized scope for monthly aggregates and never returns raw JSON',async()=>{
  vi.stubEnv('GROWTH_MARKETING_REPORT_ENABLED','true');
  mocks.query.mockResolvedValueOnce({recordset:[{source:'online',status:'done',count:2,linked:1}]}).mockResolvedValueOnce({recordset:[{ok:1}]}).mockResolvedValueOnce({recordset:[{source:'google',medium:'organic',campaign:'gbp_gleem',status:'confirmed',count:2,linked:0}]});
  const response=await GET(req());expect(response.status).toBe(200);
  const body=await response.json();expect(body.marketing).toMatchObject({status:'available',attributed:2,unattributed:0});
  expect(mocks.input.mock.calls.filter(c=>c[0]==='tenant')).toEqual([['tenant','uuid',auth.tenantId],['tenant','uuid',auth.tenantId]]);
  expect(mocks.input.mock.calls.filter(c=>c[0]==='branch')).toEqual([['branch','int',7],['branch','int',7]]);
  expect(mocks.query.mock.calls[2][0]).toContain('b.BranchID=@branch');
  expect(JSON.stringify(body)).not.toContain('MarketingAttributionJson');
 });
 it('validates month filters before it reads data and keeps the branch-scoped report',async()=>{
  expect((await GET(req('?month=2024-13'))).status).toBe(400);
  expect((await GET(req('?month=2024-01&month=2024-02'))).status).toBe(400);
  expect(mocks.pool).not.toHaveBeenCalled();
  vi.stubEnv('GROWTH_MARKETING_REPORT_ENABLED','true');
  mocks.query.mockResolvedValueOnce({recordset:[]}).mockResolvedValueOnce({recordset:[{ok:1}]}).mockResolvedValueOnce({recordset:[{source:'google',medium:'organic',campaign:'gbp_gleem',status:'confirmed',count:1,linked:0}]});
  const response=await GET(req('?month=2024-02')); expect(response.status).toBe(200);
  const report=(await response.json()).marketing;
  expect(report.period).toMatchObject({from:'2024-02-01',through:'2024-02-29'});
  expect(report.groups).toMatchObject([{campaign:'gbp_gleem',bookings:1}]);
  expect(mocks.input).toHaveBeenCalledWith('tenant','uuid',auth.tenantId);
  expect(mocks.input).toHaveBeenCalledWith('branch','int',7);
 });
 it('retains operational report when optional SQL fails',async()=>{
  vi.stubEnv('GROWTH_MARKETING_REPORT_ENABLED','true');
  mocks.query.mockResolvedValueOnce({recordset:[{source:'online',status:'done',count:2,linked:1}]}).mockResolvedValueOnce({recordset:[{ok:1}]}).mockRejectedValueOnce(new Error('private SQL detail'));
  const response=await GET(req());expect(response.status).toBe(200);
  const body=await response.json();expect(body.marketing.status).toBe('unavailable');expect(body.totals.bookings).toBe(2);expect(JSON.stringify(body)).not.toContain('private SQL detail');
 });
});

it('fails closed on ambiguous legacy branch ownership before reading marketing data',async()=>{
 vi.stubEnv('GROWTH_MARKETING_REPORT_ENABLED','true');
 mocks.query.mockRejectedValueOnce(new Error('Ambiguous growth branch ownership'));
 const response=await GET(req());
 expect(response.status).toBe(503);
 expect(await response.json()).toEqual({ok:false,code:'GROWTH_UNAVAILABLE'});
 expect(mocks.query).toHaveBeenCalledTimes(1);
});

it('returns unavailable, not zero, for a missing or suspended branch mapping',async()=>{
 mocks.query.mockRejectedValueOnce(new Error('Growth branch ownership unavailable'));
 const response=await GET(req());
 expect(response.status).toBe(503);
 expect(await response.json()).toEqual({ok:false,code:'GROWTH_UNAVAILABLE'});
 expect(mocks.query).toHaveBeenCalledTimes(1);
});
