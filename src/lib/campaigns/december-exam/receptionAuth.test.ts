import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {NextResponse} from 'next/server';
const stubs=vi.hoisted(()=>({authenticate:vi.fn()}));
vi.mock('@/lib/api-auth',()=>({authenticate:stubs.authenticate,isAuthResult:(v:unknown)=>!!v&&typeof v==='object'&&'ok' in v&&v.ok===true}));
import {requireDecemberReception} from './receptionAuth';
const tenantId='413d433e-f36b-1410-8820-009ec495c7e1';
const staff={ok:true,userId:17,tenantId,roles:['cashier']};
describe('December reception permission boundary',()=>{
 afterEach(()=>vi.unstubAllEnvs());
 beforeEach(()=>{vi.resetAllMocks();vi.stubEnv('DECEMBER_EXAM_TENANT_ID',tenantId);vi.stubEnv('DECEMBER_EXAM_STAFF_ENABLED','true');stubs.authenticate.mockResolvedValue(staff);});
 for(const role of ['admin','super_admin','manager','cashier','receptionist'])
  it('allows authenticated '+role,async()=>{const actor={...staff,roles:[role]};stubs.authenticate.mockResolvedValue(actor);expect(await requireDecemberReception()).toEqual(actor);});
 it('rejects unauthenticated session',async()=>{stubs.authenticate.mockResolvedValue(new NextResponse(null,{status:401}));expect((await requireDecemberReception() as NextResponse).status).toBe(401);});
 it('preserves upstream tenant and entitlement denial',async()=>{const denial=new NextResponse(null,{status:403});stubs.authenticate.mockResolvedValue(denial);expect(await requireDecemberReception()).toBe(denial);});
 it('denies another tenant even with an admin role',async()=>{stubs.authenticate.mockResolvedValue({...staff,tenantId:'other',roles:['admin']});expect((await requireDecemberReception() as NextResponse).status).toBe(403);});
 it('does not grant access from legacy IDs or legacy admin level',async()=>{vi.stubEnv('DECEMBER_EXAM_RECEPTION_USER_IDS','17');stubs.authenticate.mockResolvedValue({...staff,roles:['partner'],userLevel:'admin'});expect((await requireDecemberReception() as NextResponse).status).toBe(403);});
 it('denies disabled feature',async()=>{vi.stubEnv('DECEMBER_EXAM_STAFF_ENABLED','false');expect((await requireDecemberReception() as NextResponse).status).toBe(403);});
});
