import {NextRequest,NextResponse} from 'next/server';
import {beforeEach,describe,it,expect,vi} from 'vitest';
import {GET,POST} from './route';
import {DraftError} from '@/lib/referrals/programDraftContract';
const mocks=vi.hoisted(()=>({auth:vi.fn(),enabled:vi.fn(),read:vi.fn(),change:vi.fn()}));
vi.mock('@/lib/api-auth',()=>({requireAdmin:mocks.auth,isAuthResult:(v:unknown)=>!(v instanceof Response)}));
vi.mock('@/lib/referrals/programLifecycleRepository',()=>({lifecycleManagementEnabled:mocks.enabled,readProgramLifecycle:mocks.read,changeProgramLifecycle:mocks.change}));
const id='12345678-1234-1234-1234-123456789abc';
const endpoint='https://ops.test/api/admin/cut-club/referrals/programs/lifecycle';
const command={programId:id,expectedRevision:0,programVersion:1,action:'APPROVE'};
const get=()=>new NextRequest(endpoint+'?programId='+id);
const post=(body:unknown,origin='https://ops.test')=>new NextRequest(endpoint,{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body)});
beforeEach(()=>{vi.resetAllMocks();mocks.auth.mockResolvedValue({tenantId:'tenant',userId:7});mocks.enabled.mockReturnValue(true);});
describe('administrative lifecycle API',()=>{
 it('denies non-admin and default-off requests',async()=>{
  mocks.auth.mockResolvedValue(NextResponse.json({}, {status:403}));
  expect((await GET(get())).status).toBe(403);expect((await POST(post(command))).status).toBe(403);
  mocks.auth.mockResolvedValue({tenantId:'tenant',userId:7});mocks.enabled.mockReturnValue(false);
  expect((await GET(get())).status).toBe(503);expect((await POST(post(command))).status).toBe(503);
  expect(mocks.read).not.toHaveBeenCalled();expect(mocks.change).not.toHaveBeenCalled();
 });
 it('uses authenticated tenant/actor and private no-store',async()=>{
  mocks.read.mockResolvedValue({financiallyEnabled:false});mocks.change.mockResolvedValue({financiallyEnabled:false});
  const r=await GET(get());expect(r.headers.get('cache-control')).toBe('private, no-store');expect(mocks.read).toHaveBeenCalledWith('tenant',id);
  expect((await POST(post(command))).status).toBe(201);expect(mocks.change).toHaveBeenCalledWith('tenant',7,command);
 });
 it('rejects external origin, injected scope and invalid action',async()=>{
  expect((await POST(post(command,'https://other.test'))).status).toBe(403);
  expect((await POST(post({...command,tenantId:'other'}))).status).toBe(400);
  expect((await POST(post({...command,action:'ACTIVATE_FINANCIAL'}))).status).toBe(400);
  expect(mocks.change).not.toHaveBeenCalled();
 });
 it('surfaces optimistic conflict without retry',async()=>{
  mocks.change.mockRejectedValue(new DraftError('LIFECYCLE_CONFLICT',409));
  expect((await POST(post(command))).status).toBe(409);expect(mocks.change).toHaveBeenCalledTimes(1);
 });
});
