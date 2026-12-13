import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ access: vi.fn(), pool: vi.fn() }));
vi.mock('@/lib/api-auth', () => ({
  requirePageAccess: mocks.access,
  isAuthResult: (value: {ok?: boolean}) => value?.ok === true,
}));
vi.mock('@/lib/db', () => ({ getPool: mocks.pool }));
import { POST } from '../route';

describe('legacy destructive store clear quarantine', () => {
  beforeEach(() => vi.resetAllMocks());
  it.each([401,403])('preserves auth denial %i without a SQL connection', async status => {
    mocks.access.mockResolvedValue(NextResponse.json({error:'denied'}, {status}));
    expect((await POST()).status).toBe(status);
    expect(mocks.pool).not.toHaveBeenCalled();
  });
  it.each([
    {tenantId:'413d433e-f36b-1410-8820-009ec495c7e1',isSuperAdmin:true},
    {tenantId:'513d433e-f36b-1410-8820-009ec495c7e2',isSuperAdmin:false},
  ])('blocks even an authorized page user without opening SQL', async tenant => {
    mocks.access.mockResolvedValue({ok:true,...tenant});
    const result = await POST();
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ok:false,code:'STORE_CLEAR_DISABLED'});
    expect(mocks.access).toHaveBeenCalledWith('/admin/cut-club');
    expect(mocks.pool).not.toHaveBeenCalled();
  });
});
