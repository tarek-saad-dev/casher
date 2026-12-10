import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';
const mocks=vi.hoisted(()=>({access:vi.fn(),owner:vi.fn(),pool:vi.fn(),input:vi.fn(),query:vi.fn(),request:vi.fn()}));
vi.mock('@/lib/api-auth',()=>({requirePageAccess:mocks.access,isAuthResult:(v:{ok?:boolean})=>v?.ok===true}));
vi.mock('@/platform/tenant/legacyBootstrapSeam',()=>({resolveLegacyBootstrapTenantId:mocks.owner}));
vi.mock('@/lib/db',()=>({getPool:mocks.pool,sql:{UniqueIdentifier:'uuid',Int:'int',Bit:'bit'}}));
import * as boxes from '../route';
import * as detail from '../[id]/route';
const owner='413d433e-f36b-1410-8820-009ec495c7e1';
const foreign='513d433e-f36b-1410-8820-009ec495c7e2';
const req=(method:string,body?:object)=>new Request('http://localhost/api/admin/store/mystery-boxes',{
  method,...(body?{body:JSON.stringify(body),headers:{'Content-Type':'application/json'}}:{})
});
const params={params:Promise.resolve({id:'42'})};
const handlers=[()=>boxes.GET(),()=>boxes.POST(req('POST',{})),()=>detail.PATCH(req('PATCH',{isActive:true}),params),()=>detail.DELETE(req('DELETE'),params)];
describe('Mystery box API boundaries (database mocked)',()=>{
  beforeEach(()=>{
    vi.resetAllMocks();
    mocks.access.mockResolvedValue({ok:true,tenantId:owner});
    mocks.owner.mockResolvedValue(owner);
    const request={input:mocks.input,query:mocks.query};
    mocks.input.mockReturnValue(request);
    mocks.request.mockReturnValue(request);
    mocks.pool.mockResolvedValue({request:mocks.request});
  });
  it('rejects all four handlers for a different tenant before database access',async()=>{
    mocks.access.mockResolvedValue({ok:true,tenantId:foreign});
    for(const call of handlers)expect((await call()).status).toBe(404);
    expect(mocks.pool).not.toHaveBeenCalled();
  });
  it('preserves denied page access and does not resolve ownership',async()=>{
    mocks.access.mockResolvedValue(NextResponse.json({ok:false},{status:403}));
    for(const call of handlers)expect((await call()).status).toBe(403);
    expect(mocks.owner).not.toHaveBeenCalled();
    expect(mocks.pool).not.toHaveBeenCalled();
  });
  it('fails closed when ownership is unavailable',async()=>{
    mocks.owner.mockRejectedValue(Error('unavailable'));
    for(const call of handlers)expect((await call()).status).toBe(503);
    expect(mocks.pool).not.toHaveBeenCalled();
  });
  it('blocks historical terms changes and invalid IDs without database access',async()=>{
    expect((await detail.PATCH(req('PATCH',{priceCoins:5}),params)).status).toBe(409);
    expect((await detail.PATCH(req('PATCH',{rewards:[]}),params)).status).toBe(409);
    expect((await detail.PATCH(req('PATCH',{isActive:'yes'}),params)).status).toBe(409);
    expect((await detail.DELETE(req('DELETE'),{params:Promise.resolve({id:'42x'})})).status).toBe(400);
    expect((await boxes.POST(req('POST',{}))).status).toBe(400);
    expect(mocks.pool).not.toHaveBeenCalled();
  });
  it('binds owner scope for opened counts and filters the global catalog and rewards',async()=>{
    mocks.query.mockResolvedValue({recordset:[]});
    const response=await boxes.GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ok:true,boxes:[]});
    expect(mocks.input).toHaveBeenCalledWith('tenantId','uuid',owner);
    expect(mocks.query.mock.calls[0][0]).toContain('cl.TenantId=@tenantId');
    expect(mocks.query.mock.calls[0][0]).toContain('si.SalonID IS NULL');
    expect(mocks.query.mock.calls[1][0]).toContain('r.SalonID IS NULL');
    expect(mocks.query.mock.calls[1][0]).toContain('r.RewardItemID IS NULL');
  });
  it('fails closed when activation does not match a protected row',async()=>{
    mocks.query.mockResolvedValue({rowsAffected:[0]});
    expect((await detail.PATCH(req('PATCH',{isActive:true}),params)).status).toBe(404);
    expect(mocks.input).toHaveBeenCalledWith('itemId','int',42);
    expect(mocks.query.mock.calls[0][0]).toContain('i.SalonID IS NULL');
    expect(mocks.query.mock.calls[0][0]).toContain(')=100');
  });
});
