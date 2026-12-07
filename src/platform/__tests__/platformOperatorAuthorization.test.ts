import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';

// Exercise the real requirePlatformOperator function, without creating privileged
// accounts, signing test cookies, connecting to SQL or changing authorization.
const f=vi.hoisted(()=>({
  session:vi.fn(),destroy:vi.fn(),active:vi.fn(),access:vi.fn(),
  bootstrap:vi.fn(),membership:vi.fn(),
}));
vi.mock('server-only',()=>({}));
vi.mock('@/lib/session',()=>({getSession:f.session,destroySession:f.destroy}));
vi.mock('@/lib/permissions-server',()=>({getUserAccess:f.access}));
vi.mock('@/lib/branch/repository',()=>({getUserActiveStatus:f.active}));
vi.mock('@/platform/tenant/legacyBootstrapSeam',()=>({resolveLegacyBootstrapTenantId:f.bootstrap}));
vi.mock('@/platform/tenant/tenantContext',()=>({
  assertLegacyUserInTenant:f.membership,
  isTenantContextError:(error:unknown)=>error instanceof Error&&error.name==='FixtureTenantContextError',
  resolveStaffTenantContextForRequest:vi.fn(async()=>{throw Error('Unexpected tenant staff context resolution');}),
}));
vi.mock('@/platform/commercial/tenantAccessGate',()=>({
  assertRouteAppEntitlement:vi.fn(),assertTenantAppInstalled:vi.fn(),assertTenantSubscriptionActive:vi.fn(),
  evaluateTenantSubscriptionGate:vi.fn(),TenantAccessDeniedError:class extends Error{},
}));
import { requirePlatformOperator, isPlatformOperatorUser } from '@/lib/api-auth';
const boot='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const session={UserID:42,UserName:'Synthetic operator',UserLevel:'admin',ActiveBranchID:1,ActiveBranchCode:'QA',BranchSessionVersion:1,TenantId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'};
async function deny(status:number){
  const result=await requirePlatformOperator();
  expect(result).toBeInstanceOf(NextResponse);
  expect((result as NextResponse).status).toBe(status);
}
beforeEach(()=>{
  vi.resetAllMocks();
  vi.spyOn(console,'warn').mockImplementation(()=>undefined);
  f.session.mockResolvedValue(session);
  f.destroy.mockResolvedValue(undefined);
  f.active.mockResolvedValue({exists:true,isDeleted:false});
  f.access.mockResolvedValue({roles:['super_admin'],isSuperAdmin:true});
  f.bootstrap.mockResolvedValue(boot);
  f.membership.mockResolvedValue(undefined);
});
afterEach(()=>vi.restoreAllMocks());
describe('platform operator real authorization function over isolated identity fixtures',()=>{
  it('allows a valid super admin only after checking platform owner membership',async()=>{
    expect(await requirePlatformOperator()).toEqual({ok:true,kind:'platform_operator',userId:42,userName:session.UserName,roles:['super_admin']});
    expect(f.bootstrap).toHaveBeenCalledWith('platform-operator-tenant');
    expect(f.membership).toHaveBeenCalledWith(boot,42);
    expect(await isPlatformOperatorUser(42,['super_admin'])).toBe(true);
  });
  it('rejects missing sessions before permission or membership lookups',async()=>{
    f.session.mockResolvedValue(null);
    await deny(401);
    expect(f.active).not.toHaveBeenCalled();
    expect(f.access).not.toHaveBeenCalled();
    expect(f.membership).not.toHaveBeenCalled();
  });
  it('rejects ordinary admins even if they have platform owner membership',async()=>{
    f.access.mockResolvedValue({roles:['admin'],isSuperAdmin:false});
    await deny(403);
    expect(f.membership).not.toHaveBeenCalled();
    expect(await isPlatformOperatorUser(42,['admin'])).toBe(false);
  });
  it('rejects super admins without membership in the authoritative owner tenant',async()=>{
    f.membership.mockRejectedValue(Object.assign(new Error('fixture membership absent'),{name:'FixtureTenantContextError'}));
    await deny(403);
    expect(f.membership).toHaveBeenCalledWith(boot,42);
    expect(await isPlatformOperatorUser(42,['super_admin'])).toBe(false);
  });
  it('rejects deleted users before authorization and destroys their stale session',async()=>{
    f.active.mockResolvedValue({exists:true,isDeleted:true});
    await deny(401);
    expect(f.destroy).toHaveBeenCalledOnce();
    expect(f.access).not.toHaveBeenCalled();
  });
  it('rejects obsolete branch sessions before accessing user records',async()=>{
    f.session.mockResolvedValue({...session,BranchSessionVersion:0});
    await deny(401);
    expect(f.destroy).toHaveBeenCalledOnce();
    expect(f.active).not.toHaveBeenCalled();
  });
  it('does not grant access when the authoritative membership service fails',async()=>{
    f.membership.mockRejectedValue(new Error('fixture unavailable'));
    await expect(requirePlatformOperator()).rejects.toThrow('fixture unavailable');
  });
});
