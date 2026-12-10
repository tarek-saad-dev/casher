import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  access: vi.fn(), owner: vi.fn(), pool: vi.fn(), begin: vi.fn(),
  commit: vi.fn(), rollback: vi.fn(), query: vi.fn(), input: vi.fn(),
  transaction: vi.fn(), request: vi.fn(),
}));
vi.mock('@/lib/api-auth', () => ({
  requirePageAccess: mocks.access,
  isAuthResult: (v: { ok?: boolean }) => v?.ok === true,
}));
vi.mock('@/platform/tenant/legacyBootstrapSeam', () => ({
  resolveLegacyBootstrapTenantId: mocks.owner,
}));
vi.mock('@/lib/db', () => ({
  getPool: mocks.pool,
  sql: {
    Transaction: mocks.transaction, Request: mocks.request,
    ISOLATION_LEVEL: { READ_COMMITTED: 'read-committed' },
    Int: 'int', Bit: 'bit', NVarChar: (n: number) => 'nvarchar-' + n,
    Decimal: (p: number, s: number) => 'decimal-' + p + '-' + s,
  },
}));
import { POST } from '../route';

const owner = '413d433e-f36b-1410-8820-009ec495c7e1';
const payload = {
  code: 'TEST-BOX', nameAr: 'صندوق تجريبي', nameEn: 'Test box', priceCoins: 20,
  categoryId: 27, minTierId: 5, isActive: true, stockQuantity: 10, unlimitedStock: false,
  rewards: [
    { nameAr: 'أ', nameEn: 'A', probabilityWeight: 40, rewardValue: 50 },
    { nameAr: 'ب', nameEn: 'B', probabilityWeight: 60, rewardValue: 100 },
  ],
};
const req = () => new Request('http://localhost/api/admin/store/mystery-boxes', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
});

describe('mystery box creation transaction contract (fully mocked driver)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.access.mockResolvedValue({ ok: true, tenantId: owner });
    mocks.owner.mockResolvedValue(owner);
    mocks.pool.mockResolvedValue({});
    mocks.transaction.mockImplementation(function () {
      return { begin: mocks.begin, commit: mocks.commit, rollback: mocks.rollback };
    });
    const request = { input: mocks.input, query: mocks.query };
    mocks.request.mockImplementation(function () { return request; });
    mocks.input.mockReturnValue(request);
  });

  it('commits only after the catalog item and every reward have completed', async () => {
    mocks.query.mockResolvedValueOnce({ recordset: [{ ItemID: 42 }] }).mockResolvedValue({ rowsAffected: [1] });
    const result = await POST(req());
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ ok: true, itemId: 42 });
    expect(mocks.begin).toHaveBeenCalledWith('read-committed');
    expect(mocks.request).toHaveBeenCalledTimes(3);
    expect(mocks.query).toHaveBeenCalledTimes(3);
    expect(mocks.input).toHaveBeenCalledWith('categoryId', 'int', 27);
    expect(mocks.input).toHaveBeenCalledWith('descriptionAr','nvarchar-500','');
    expect(mocks.input).toHaveBeenCalledWith('descriptionEn','nvarchar-500','');
    expect(mocks.input).toHaveBeenCalledWith('stockQuantity','int',10);
    expect(mocks.input).toHaveBeenCalledWith('unlimitedStock','bit',false);
    expect(mocks.input).toHaveBeenCalledWith('minTierId', 'int', 5);
    expect(mocks.input).toHaveBeenCalledWith('probabilityWeight', 'int', 40);
    expect(mocks.input).toHaveBeenCalledWith('probabilityWeight', 'int', 60);
    expect(mocks.input).toHaveBeenCalledWith('rewardValue', 'decimal-18-2', 100);
    expect(mocks.input.mock.calls.filter(c => c[0] === 'boxItemId').map(c => c[2])).toEqual([42, 42]);
    expect(mocks.query.mock.calls[0][0]).toContain('c.SalonID IS NULL');
    expect(mocks.query.mock.calls[0][0]).toContain('t.IsActive=1');
    expect(mocks.commit).toHaveBeenCalledTimes(1);
    expect(mocks.commit.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.query.mock.invocationCallOrder[2]);
    expect(mocks.rollback).not.toHaveBeenCalled();
  });

  it('rejects an unavailable category or tier before creating any reward', async () => {
    mocks.query.mockResolvedValueOnce({ recordset: [] });
    const result = await POST(req());
    expect(result.status).toBe(400);
    expect(mocks.query).toHaveBeenCalledTimes(1);
    expect(mocks.rollback).toHaveBeenCalledTimes(1);
    expect(mocks.commit).not.toHaveBeenCalled();
  });

  it('rolls back when a later reward fails and never exposes driver details', async () => {
    mocks.query.mockResolvedValueOnce({ recordset: [{ ItemID: 42 }] })
      .mockResolvedValueOnce({ rowsAffected: [1] })
      .mockRejectedValueOnce(Error('SIMULATED_DRIVER_FAILURE'));
    const result = await POST(req());
    expect(result.status).toBe(500);
    expect(await result.json()).toEqual({ ok: false, error: 'Mystery box operation failed' });
    expect(mocks.rollback).toHaveBeenCalledTimes(1);
    expect(mocks.commit).not.toHaveBeenCalled();
  });
});
