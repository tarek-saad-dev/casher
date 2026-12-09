import {afterEach,describe,expect,it,vi} from 'vitest';
import {createPublicRecoveryQaHandler} from './staffOwnerPublicRecoveryQa';
import {POST as start} from '@/app/api/public/owner-recovery/start/route';
import {POST as complete} from '@/app/api/public/owner-recovery/complete/route';
const flags={NODE_ENV:'test',GITHUB_ACTIONS:'true',CI:'true',STAFF_EPOCH_DISPOSABLE_SQL:'1',STAFF_EPOCH_STAGING_ONLY:'1',OWNER_PASSWORD_RESET_QA:'1',OWNER_PUBLIC_RECOVERY_API_QA:'1'};
const request=(origin='http://127.0.0.1:48124')=>new Request('http://127.0.0.1:48124/api/public/owner-recovery/start',{method:'POST',headers:{origin,'content-type':'application/json'},body:'{}'});
describe('public recovery QA isolation',()=>{
  afterEach(()=>vi.unstubAllEnvs());
  it('both actual route exports are disabled even with flags in production',async()=>{
    for(const [k,v] of Object.entries(flags))vi.stubEnv(k,v);
    vi.stubEnv('NODE_ENV','production');
    for(const handler of [start,complete]){
      const res=await handler(request());expect(res.status).toBe(404);expect(res.headers.get('cache-control')).toBe('no-store');
    }
  });
  it('rejects foreign origin and invalid body before database or provider calls',async()=>{
    for(const [k,v] of Object.entries(flags))vi.stubEnv(k,v);
    const pool=vi.fn(async()=>{throw Error('UNEXPECTED_DB')});
    const otp=vi.fn(()=>{throw Error('UNEXPECTED_OTP')});
    const handler=createPublicRecoveryQaHandler('start',{pool,otp});
    expect((await handler(request('https://foreign.invalid'))).status).toBe(403);
    expect((await handler(request())).status).toBe(400);
    expect(pool).not.toHaveBeenCalled();expect(otp).not.toHaveBeenCalled();
  });
});
