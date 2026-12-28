import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';

vi.mock('server-only', () => ({}));
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const branches = [
  { branchId: 10, branchCode: 'A1', branchName: 'A one', shortName: null, isActive: true },
  { branchId: 11, branchCode: 'A2', branchName: 'A two', shortName: null, isActive: true },
  { branchId: 20, branchCode: 'B1', branchName: 'B one', shortName: null, isActive: true },
];
const auth = {
  userId: 1, tenantId: A, branchId: 10, branchCode: 'A1', branchName: 'A one',
  shortName: null, canViewReports: true, canOperate: true, canSwitch: true,
};
const grants = vi.hoisted(() => ({ list: [] as unknown[] }));
const makeGrant = (id: number) => ({
  ...branches.find(b => b.branchId === id)!, userId: 1, canViewReports: true,
  branchIsActive: true, isActive: true,
});

vi.mock('@/lib/branch/context', () => ({
  requireActiveBranchContext: vi.fn(async () => auth),
  isActiveBranchContext: (v: any) => typeof v?.branchId === 'number',
}));
vi.mock('@/lib/branch/repository', () => ({
  branchNow: () => new Date('2026-12-25T10:00:00Z'),
  getBranchById: vi.fn(async (id: number) => branches.find(b => b.branchId === id)),
  listActiveBranches: vi.fn(async () => branches),
  listActiveBranchesIn: vi.fn(async (ids: number[]) => branches.filter(b => ids.includes(b.branchId))),
  listUserValidBranchAccess: vi.fn(async () => grants.list),
}));
vi.mock('@/lib/branch/access', () => ({
  validateUserBranchAccess: vi.fn(async (_: number, id: number) => grants.list.find((g: any) => g.branchId === id)),
}));
vi.mock('@/platform/tenant/tenantContext', () => ({
  assertLegacyBranchInTenant: vi.fn(async (tenantId: string, id: number) => {
    if ((tenantId === A && id === 20) || (tenantId === B && id !== 20)) throw Object.assign(new Error('Wrong tenant'), { name: 'TenantContextError', code: 'BRANCH_OUTSIDE_TENANT' });
  }),
  isTenantContextError: (e: any) => e?.name === 'TenantContextError',
  listTenantLegacyBranchIds: vi.fn(async (id: string) => new Set(id === A ? [10,11] : [20])),
}));
import { resolveReportBranchScope } from '@/lib/branch/reportScope';
import { resolvePartnersReportBranchScope } from '@/lib/branch/partnersReportScope';

describe('SaaS current signed-tenant report scope (synthetic grants)', () => {
  beforeEach(() => { grants.list = [makeGrant(10), makeGrant(11)]; });

  it('allows an admin to consolidate all active branches OF THE CURRENT tenant, regardless of another tenant', async () => {
    const result = await resolveReportBranchScope({ requestedAllBranches: true, allowAllBranchesIfPermitted: true });
    expect(result).toMatchObject({ mode: 'all', branchIds: [10, 11] });
  });
  it('keeps ordinary same-tenant selected branch working', async () => {
    expect(await resolveReportBranchScope({ requestedBranchId: 11 })).toMatchObject({ mode: 'single', branchId: 11 });
  });
  it('must not export another tenant report under the active tenant session (even if the user belongs to both)', async () => {
    grants.list.push(makeGrant(20));
    const result = await resolveReportBranchScope({ requestedBranchId: 20 });
    expect(result).toBeInstanceOf(NextResponse);
    expect((result as NextResponse).status).toBeGreaterThanOrEqual(400);
  });
  it('must not pool another tenant into the active tenant consolidated report', async () => {
    grants.list.push(makeGrant(20));
    const result = await resolveReportBranchScope({ requestedAllBranches: true, allowAllBranchesIfPermitted: true });
    expect(result).toMatchObject({ mode: 'all', branchIds: [10, 11] });
  });
  it('partner-only user cannot select a second tenant branch without a tenant switch', async () => {
    grants.list.push(makeGrant(20));
    const result = await resolvePartnersReportBranchScope(['partner'], { requestedBranchId: 20 });
    expect(result).toBeInstanceOf(NextResponse);
    expect((result as NextResponse).status).toBeGreaterThanOrEqual(400);
  });
  it('does not treat an incomplete current-tenant grant as all-branch access', async ()=>{
    grants.list = [makeGrant(10),makeGrant(20)];
    const result = await resolveReportBranchScope({ requestedAllBranches:true, allowAllBranchesIfPermitted:true });
    expect(result).toBeInstanceOf(NextResponse);
    expect((result as NextResponse).status).toBe(403);
  });
  it('keeps linked same-tenant partner access and partner all-branch restriction',async()=>{
    expect(await resolvePartnersReportBranchScope(['partner'], { requestedBranchId:11 })).toMatchObject({ mode:'single',branchId:11 });
    const result=await resolvePartnersReportBranchScope(['partner'], { requestedAllBranches:true,allowAllBranchesIfPermitted:true });
    expect(result).toBeInstanceOf(NextResponse);
    expect((result as NextResponse).status).toBe(403);
  });
});
