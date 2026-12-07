import {NextRequest,NextResponse} from 'next/server';
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {GET,POST} from './route';
import {DraftError} from '@/lib/referrals/programDraftContract';
import {permanentReferralPreset} from '@/lib/referrals/programRules';
const mocks=vi.hoisted(()=>({requireAdmin:vi.fn(),enabled:vi.fn(),list:vi.fn(),save:vi.fn()}));
vi.mock('@/lib/api-auth',()=>({requireAdmin:mocks.requireAdmin,isAuthResult:(value:unknown)=>!(value instanceof Response)}));
vi.mock('@/lib/referrals/programDraftRepository',()=>({draftManagementEnabled:mocks.enabled,listReferralDrafts:mocks.list,saveReferralDraft:mocks.save}));
const {tenantId,programId,version,enabled,...rules}=permanentReferralPreset('simulation');
const draft={programId:null,expectedVersion:0,name:'test',rules};
function req(body:unknown,origin='https://ops.test'){
 return new NextRequest('https://ops.test/api/admin/cut-club/referrals/programs',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body)});
}
beforeEach(()=>{vi.resetAllMocks();mocks.requireAdmin.mockResolvedValue({tenantId:'session-tenant',userId:7});mocks.enabled.mockReturnValue(true);});
describe('program draft API',()=>{
 it('denies unauthorized or disabled writes and reads',async()=>{
   mocks.requireAdmin.mockResolvedValue(NextResponse.json({}, {status:403}));
   expect((await GET()).status).toBe(403);expect((await POST(req(draft))).status).toBe(403);
   mocks.requireAdmin.mockResolvedValue({tenantId:'session-tenant',userId:7});mocks.enabled.mockReturnValue(false);
   expect((await GET()).status).toBe(503);expect((await POST(req(draft))).status).toBe(503);
   expect(mocks.list).not.toHaveBeenCalled();expect(mocks.save).not.toHaveBeenCalled();
 });
 it('uses session tenant and actor, with no cache',async()=>{
   mocks.list.mockResolvedValue({rows:[],hasMore:false});
   const read=await GET();expect(mocks.list).toHaveBeenCalledWith('session-tenant');expect(read.headers.get('cache-control')).toBe('private, no-store');
   mocks.save.mockResolvedValue({version:1});
   const saved=await POST(req(draft));expect(saved.status).toBe(201);expect(mocks.save).toHaveBeenCalledWith('session-tenant',7,draft);
 });
 it('rejects foreign origin, tenant injection, publication and oversize body',async()=>{
   expect((await POST(req(draft,'https://other.test'))).status).toBe(403);
   expect((await POST(req({...draft,tenantId:'other'}))).status).toBe(400);
   expect((await POST(req({...draft,enabled:true}))).status).toBe(400);
   expect((await POST(req({...draft,name:'a'.repeat(33000)}))).status).toBe(413);
   expect(mocks.save).not.toHaveBeenCalled();
 });
 it('surfaces version conflicts without retry',async()=>{
   mocks.save.mockRejectedValue(new DraftError('VERSION_CONFLICT',409));
   const response=await POST(req(draft));expect(response.status).toBe(409);
   expect(await response.json()).toEqual({ok:false,code:'VERSION_CONFLICT'});expect(mocks.save).toHaveBeenCalledTimes(1);
 });
});
