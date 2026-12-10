import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
const mocks=vi.hoisted(()=>({auth:vi.fn(),access:vi.fn(),scope:vi.fn(),branch:vi.fn(),pool:vi.fn(),query:vi.fn(),input:vi.fn(),read:vi.fn(),write:vi.fn(),publicCtx:vi.fn(),catalog:vi.fn()}));
vi.mock('@/lib/api-auth',()=>({requireAdmin:mocks.auth,isAuthResult:(x:unknown)=>!(x instanceof NextResponse)}));
vi.mock('@/lib/permissions-server',()=>({canAccessPath:mocks.access}));
vi.mock('@/lib/branch/context',()=>({branchAdminTenantScopeResponse:mocks.scope}));
vi.mock('@/lib/branch/repository',()=>({getBranchById:mocks.branch}));
vi.mock('@/lib/db',()=>({getPool:mocks.pool,sql:{Int:'int',UniqueIdentifier:'uuid',Date:'date'}}));
vi.mock('@/lib/businessDate',()=>({getCairoBusinessDate:()=> '2026-12-07'}));
vi.mock('@/lib/booking/publicBookingBarberPolicy',()=>({isBarberJob:(job:string)=>job==='Barber',isEmployeeActive:(active:boolean)=>active}));
vi.mock('@/lib/hr/testEmployeePolicy',()=>({isEmployeeHiddenFromPublicBooking:()=>false}));
vi.mock('@/lib/booking/publicBookingBranchContext',()=>({resolvePublicBookingBranchContext:mocks.publicCtx,PublicBookingBranchContextError:class extends Error{}}));
vi.mock('@/lib/booking/publicBookingServices',()=>({getPublicBookingServicesCatalog:mocks.catalog}));
vi.mock('./profileStorage',()=>({readPublicProfile:mocks.read,writePublicProfile:mocks.write}));
import { GET,PATCH } from '@/app/api/admin/branches/[id]/public-profile/route';
import { parseAdminProfileCommand,parseProfileId } from './adminProfileCommand';

const auth={ok:true,userId:10,userName:'Admin',userLevel:'admin',isSuperAdmin:false,tenantId:'11111111-1111-4111-8111-111111111111'};
const branch={branchId:1,branchCode:'GLEEM'};
const ctx=(id='1')=>({params:Promise.resolve({id})});
const request=(query='',body?:unknown,site='same-origin')=>new NextRequest('https://example.test/api/admin/branches/1/public-profile'+query,body===undefined?{}:{method:'PATCH',headers:{'content-type':'application/json','sec-fetch-site':site},body:JSON.stringify(body)});
beforeEach(()=>{
 vi.resetAllMocks();vi.stubEnv('PUBLIC_PROFILES_ADMIN_ENABLED','true');
 mocks.auth.mockResolvedValue(auth);mocks.scope.mockResolvedValue(null);mocks.access.mockResolvedValue(true);mocks.branch.mockResolvedValue(branch);
 const req={input:mocks.input,query:mocks.query};mocks.input.mockReturnValue(req);mocks.pool.mockResolvedValue({request:()=>req});
 mocks.query.mockResolvedValue({recordset:[{ok:1,EmpName:'Barber A',Job:'Barber',isActive:true}]});
 mocks.read.mockResolvedValue(null);mocks.write.mockResolvedValue({ok:true,revision:1,published:false});
 mocks.publicCtx.mockResolvedValue({tenantId:auth.tenantId,branchId:1});mocks.catalog.mockResolvedValue({services:[{serviceId:9,nameAr:'قص الشعر'}]});
});
afterEach(()=>vi.unstubAllEnvs());
describe('public profile admin route',()=>{
 it('requires admin, feature flag and trusted tenant before touching storage',async()=>{
  mocks.auth.mockResolvedValueOnce(NextResponse.json({}, {status:403}));expect((await GET(request(),ctx())).status).toBe(403);
  vi.stubEnv('PUBLIC_PROFILES_ADMIN_ENABLED','false');expect((await GET(request(),ctx())).status).toBe(404);
  vi.stubEnv('PUBLIC_PROFILES_ADMIN_ENABLED','true');mocks.scope.mockResolvedValueOnce(NextResponse.json({}, {status:404}));expect((await GET(request(),ctx())).status).toBe(404);
  expect(mocks.pool).not.toHaveBeenCalled();expect(mocks.read).not.toHaveBeenCalled();
 });
 it('fails closed when required storage tables are absent',async()=>{
  mocks.query.mockResolvedValueOnce({recordset:[{ok:0}]});
  expect((await GET(request(),ctx())).status).toBe(503);expect(mocks.read).not.toHaveBeenCalled();
 });
 it('denies HR permission and invalid identifiers before SQL',async()=>{
  mocks.access.mockResolvedValueOnce(false);expect((await GET(request('?empId=11'),ctx())).status).toBe(403);
  expect((await GET(request('?empId=0'),ctx())).status).toBe(400);
  expect((await GET(request('?empId=11&empId=12'),ctx())).status).toBe(400);
  expect((await GET(request('?tenantId=foreign'),ctx())).status).toBe(400);
  expect((await GET(request(),ctx('1.5'))).status).toBe(400);expect(mocks.pool).not.toHaveBeenCalled();
 });
 it('returns only editor data and rejects foreign scope injected into a command',async()=>{
  const response=await GET(request(),ctx());expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toContain('no-store');
  expect(await response.json()).toEqual({ok:true,profile:null,revision:0,published:false,services:[]});
  expect((await PATCH(request('',{action:'draft',expectedRevision:0,profile:{},tenantId:'foreign'}),ctx())).status).toBe(400);
  expect(mocks.write).not.toHaveBeenCalled();
 });
 it('uses server-owned tenant and catalog service IDs, maps stale revision to 409',async()=>{
  const command={action:'draft',expectedRevision:2,profile:{specialtyServiceIds:[9]}};
  mocks.write.mockResolvedValueOnce({ok:false,code:'conflict'});
  expect((await PATCH(request('?empId=11',command),ctx())).status).toBe(409);
  expect(mocks.write).toHaveBeenCalledWith(expect.anything(),expect.anything(),{tenantId:auth.tenantId,branchId:1,empId:11},{userId:10,expectedRevision:2},command,new Set([9]));
  expect(mocks.publicCtx).toHaveBeenCalledWith({branchCode:'GLEEM',expectedTenantId:auth.tenantId,purpose:'public_discovery'});
 });
 it('requires explicit review of the saved revision before publish, and handles empty profile feedback',async()=>{
  for(const reviewed of [undefined,false,'true',1]){
   expect((await PATCH(request('',{action:'publish',expectedRevision:1,reviewed}),ctx())).status).toBe(400);
  }
  expect(mocks.write).not.toHaveBeenCalled();
  const command={action:'publish',expectedRevision:1,reviewed:true};
  mocks.write.mockResolvedValueOnce({ok:false,code:'invalid',field:'emptyProfile'});
  const invalid=await PATCH(request('',command),ctx());
  expect(invalid.status).toBe(400);expect(await invalid.json()).toMatchObject({code:'INVALID_PROFILE',field:'emptyProfile'});
  mocks.write.mockResolvedValueOnce({ok:true,revision:2,published:true});
  expect((await PATCH(request('',command),ctx())).status).toBe(200);
  expect(mocks.write).toHaveBeenLastCalledWith(expect.anything(),expect.anything(),{tenantId:auth.tenantId,branchId:1},{userId:10,expectedRevision:1},command,new Set());
 });
 it('rejects unassigned barber and cross-site write',async()=>{
  mocks.query.mockResolvedValueOnce({recordset:[{ok:1}]}).mockResolvedValueOnce({recordset:[]});
  expect((await GET(request('?empId=11'),ctx())).status).toBe(404);
  expect((await PATCH(request('',{action:'draft',expectedRevision:0,profile:{}},'cross-site'),ctx())).status).toBe(403);
  expect(mocks.write).not.toHaveBeenCalled();
 });
});
describe('command input',()=>{
 it('rejects unknown fields, coercion and publish without a revision',()=>{
  for(const body of [null,[],{action:'draft',expectedRevision:'0',profile:{}},{action:'publish',expectedRevision:0},{action:'publish',expectedRevision:1,profile:{}},{action:'draft',expectedRevision:0,profile:[]}])expect(parseAdminProfileCommand(body)).toBeNull();
  expect(parseAdminProfileCommand({action:'publish',expectedRevision:1,reviewed:true})).toEqual({action:'publish',expectedRevision:1,reviewed:true});
  expect(parseAdminProfileCommand({action:'unpublish',expectedRevision:2})).toEqual({action:'unpublish',expectedRevision:2});
  expect(parseProfileId('2147483648')).toBeNull();expect(parseProfileId('01')).toBeNull();expect(parseProfileId('19')).toBe(19);
 });
});
