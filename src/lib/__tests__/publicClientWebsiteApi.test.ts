import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import {
  classifyProxyAuth,
  isAnonymousPublicPath,
} from '@/lib/proxyPublicRoutes';
import {
  getClientMobileLookupSuffix,
  normalizeClientWebsiteMobileInput,
  pickEditableClientUpdateFields,
} from '@/lib/client/publicClientWebsite.helpers';

vi.mock('server-only', () => ({}));

const lookupClientByMobile = vi.fn();
const updateClientWebsiteProfile = vi.fn();

vi.mock('@/lib/client/publicClientWebsite.service', () => ({
  lookupClientByMobile: (...args: unknown[]) => lookupClientByMobile(...args),
  updateClientWebsiteProfile: (...args: unknown[]) => updateClientWebsiteProfile(...args),
}));

const resolvePublicCatalogTenantId = vi.fn();
const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

vi.mock('@/lib/catalog/publicCatalogTenant', () => ({
  resolvePublicCatalogTenantId: (...args: unknown[]) => resolvePublicCatalogTenantId(...args),
}));

vi.mock('@/lib/client/publicClientWebsiteRateLimit', () => ({
  isPublicClientWebsiteLookupRateLimited: vi.fn(() => false),
  isPublicClientWebsiteUpdateRateLimited: vi.fn(() => false),
}));

const repoRoot = process.cwd();
const readSource = (file: string) => fs.readFileSync(path.join(repoRoot, file), 'utf8');

function walkSources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : walkSources(full);
    return /\.(ts|tsx)$/.test(entry.name) ? [full] : [];
  });
}

describe('public client website proxy allowlist', () => {
  it('keeps the retired client website routes reachable so they answer 403 instead of a login redirect', () => {
    expect(isAnonymousPublicPath('/api/client/lookup')).toBe(true);
    expect(isAnonymousPublicPath('/api/client/update')).toBe(true);
    expect(classifyProxyAuth('/api/client/lookup').kind).toBe('anonymous_public');
    expect(classifyProxyAuth('/api/client/update').kind).toBe('anonymous_public');
  });

  it('does not expose other /api/client/* routes', () => {
    expect(isAnonymousPublicPath('/api/client/admin')).toBe(false);
    expect(isAnonymousPublicPath('/api/client/lookup/extra')).toBe(false);
    expect(classifyProxyAuth('/api/client/secret').kind).toBe('session_required');
  });

  it('keeps loyalty redeem public under /api/public/', () => {
    expect(isAnonymousPublicPath('/api/public/client/loyalty/rewards/1/redeem')).toBe(true);
  });
});

describe('client mobile lookup suffix', () => {
  it('normalizes Egyptian numbers and matches last 10 digits', () => {
    expect(normalizeClientWebsiteMobileInput('+20 101 234 5678')).toBe('01012345678');
    expect(getClientMobileLookupSuffix('+20 101 234 5678')).toBe('1012345678');
    expect(getClientMobileLookupSuffix('00201012345678')).toBe('1012345678');
  });

  it('returns null when fewer than 10 digits', () => {
    expect(getClientMobileLookupSuffix('12345')).toBeNull();
  });
});

describe('pickEditableClientUpdateFields', () => {
  it('ignores unknown fields safely', () => {
    const { fields, hasEditableField } = pickEditableClientUpdateFields({
      name: 'Ali',
      isAdmin: true,
      ClientID: 999,
    });
    expect(hasEditableField).toBe(true);
    expect(fields).toEqual({ name: 'Ali' });
    expect((fields as Record<string, unknown>).isAdmin).toBeUndefined();
  });
});

describe('GET /api/client/lookup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    resolvePublicCatalogTenantId.mockResolvedValue(TENANT_A);
  });

  it('is retired: refuses any caller with 403 and never opens the database', async () => {
    const getPool = vi.fn();
    vi.doMock('@/lib/db', () => ({ getPool, sql: {} }));
    const { GET } = await import('@/app/api/client/lookup/route');
    const res = await GET();
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toEqual({
      ok: false,
      code: 'CUT_CLUB_VERIFIED_SESSION_REQUIRED',
    });
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
    expect(lookupClientByMobile).not.toHaveBeenCalled();
    expect(resolvePublicCatalogTenantId).not.toHaveBeenCalled();
    expect(getPool).not.toHaveBeenCalled();
  });

  it('answers the same 403 when a mobile number is supplied', async () => {
    const { GET } = await import('@/app/api/client/lookup/route');
    const call = GET as unknown as (req: NextRequest) => Promise<Response>;
    const res = await call(
      new NextRequest('http://localhost/api/client/lookup?mobile=01012345678'),
    );
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toEqual({
      ok: false,
      code: 'CUT_CLUB_VERIFIED_SESSION_REQUIRED',
    });
    expect(lookupClientByMobile).not.toHaveBeenCalled();
  });

  it('has no other method', async () => {
    const mod = (await import('@/app/api/client/lookup/route')) as Record<string, unknown>;
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) expect(mod[m]).toBeUndefined();
  });
});

describe('no app flow depends on the retired public lookup', () => {
  it('nothing under src/app or src/components calls it', () => {
    const routeFile = path.join(repoRoot, 'src/app/api/client/lookup/route.ts');
    const callers = [
      ...walkSources(path.join(repoRoot, 'src/app')),
      ...walkSources(path.join(repoRoot, 'src/components')),
    ]
      .filter((file) => file !== routeFile)
      .filter((file) => fs.readFileSync(file, 'utf8').includes('/api/client/lookup'));
    expect(callers).toEqual([]);
  });

  it('the booking flow and the cashier look customers up through the authenticated route', () => {
    for (const file of [
      'src/components/operations/booking-workspace/useBookingWorkspace.ts',
      'src/components/operations/booking-workspace/BookingPhoneStatus.tsx',
    ]) {
      const source = readSource(file);
      expect(source).toContain('/api/customers/lookup-phone?phone=');
      expect(source).not.toContain('/api/client/lookup');
    }

    const route = readSource('src/app/api/customers/lookup-phone/route.ts');
    expect(route).toContain('authenticate()');
    expect(route).toContain('TenantId = @tenantId AND Mobile = @phone');
  });

  it('a customer reads their own record from the verified CUT CLUB session', () => {
    const wallet = readSource('src/app/api/public/cut-club/wallet/route.ts');
    expect(wallet).toContain("req.headers.get('x-cut-club-session')");
    expect(wallet).toContain('UNAUTHORIZED');
    expect(wallet).not.toContain('searchParams');
  });
});

describe('PATCH /api/client/update', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    resolvePublicCatalogTenantId.mockResolvedValue(TENANT_A);
  });

  it('is retired: refuses with 403 and never opens the database', async () => {
    const getPool = vi.fn();
    vi.doMock('@/lib/db', () => ({ getPool, sql: {} }));
    const { PATCH } = await import('@/app/api/client/update/route');
    const res = await PATCH();
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toEqual({
      ok: false,
      code: 'CUT_CLUB_VERIFIED_SESSION_REQUIRED',
    });
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(updateClientWebsiteProfile).not.toHaveBeenCalled();
    expect(resolvePublicCatalogTenantId).not.toHaveBeenCalled();
    expect(getPool).not.toHaveBeenCalled();
  });

  it('has no other write method', async () => {
    const mod = (await import('@/app/api/client/update/route')) as Record<string, unknown>;
    for (const m of ['POST', 'PUT', 'DELETE', 'GET']) expect(mod[m]).toBeUndefined();
  });
});

describe('POST /api/public/client/loyalty/rewards/[rewardId]/redeem', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('is retired: refuses any caller with 403 and never opens the database', async () => {
    const getPool = vi.fn();
    vi.doMock('@/lib/db', () => ({ getPool, sql: {} }));

    const { POST } = await import(
      '@/app/api/public/client/loyalty/rewards/[rewardId]/redeem/route'
    );
    const res = await POST();
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body).toEqual({ ok: false, code: 'CUT_CLUB_VERIFIED_SESSION_REQUIRED' });
    expect(getPool).not.toHaveBeenCalled();
  });
});
