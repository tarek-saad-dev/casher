import {afterEach,describe,expect,it,vi} from 'vitest';
const auth=vi.hoisted(()=>vi.fn(async()=>{throw new Error('UNEXPECTED_TENANT_GATE')}));
vi.mock('@/lib/api-auth',()=>({authenticate:auth}));
import {createOwnerEnrollmentHandler,ownerEnrollmentQaEnabled} from './staffOwnerEnrollmentApi';
import {POST as start} from '@/app/api/auth/owner-enrollment/start/route';
import {POST as verify} from '@/app/api/auth/owner-enrollment/verify/route';
const full={NODE_ENV:'test',GITHUB_ACTIONS:'true',CI:'true',STAFF_EPOCH_DISPOSABLE_SQL:'1',STAFF_EPOCH_STAGING_ONLY:'1',OWNER_ENROLLMENT_API_QA:'1'};
const req=()=>new Request('http://127.0.0.1:48123/api/auth/owner-enrollment/start',{method:'POST',headers:{origin:'http://127.0.0.1:48123','content-type':'application/json'},body:'{}'});
describe('owner enrollment API isolation',()=>{
  afterEach(()=>{vi.unstubAllEnvs();auth.mockClear();});
  it('requires all flags and cannot activate in production',()=>{
    expect(ownerEnrollmentQaEnabled(full)).toBe(true);
    for(const key of Object.keys(full))expect(ownerEnrollmentQaEnabled({...full,[key]:''})).toBe(false);
    expect(ownerEnrollmentQaEnabled({...full,NODE_ENV:'production'})).toBe(false);
  });
  it('actual route exports remain dark without explicit QA switch',async()=>{
    vi.stubEnv('OWNER_ENROLLMENT_API_QA','');
    for(const handler of [start,verify]){
      const result=await handler(req());
      expect(result.status).toBe(404);expect(result.headers.get('cache-control')).toBe('no-store');
    }
    expect(auth).not.toHaveBeenCalled();
  });
  it('rejects missing or cross-origin request before any SQL/provider access',async()=>{
    for(const [k,v] of Object.entries(full))vi.stubEnv(k,v);
    const pool=vi.fn(async()=>{throw new Error('UNEXPECTED_DB')});
    const otp=vi.fn(()=>{throw new Error('UNEXPECTED_OTP')});
    const handler=createOwnerEnrollmentHandler('start',{pool,otp,authorizeTenant:auth});
    expect((await handler(req())).status).toBe(401);
    expect((await handler(new Request('http://127.0.0.1:48123/api/auth/owner-enrollment/start',{method:'POST',headers:{origin:'https://other.invalid'}}))).status).toBe(403);
    expect(pool).not.toHaveBeenCalled();expect(otp).not.toHaveBeenCalled();expect(auth).not.toHaveBeenCalled();
  });
});
