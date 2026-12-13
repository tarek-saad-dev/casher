import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  access: vi.fn(), owner: vi.fn(),
  getAllStoreItemsAdmin: vi.fn(), createStoreItem: vi.fn(), getStoreItemById: vi.fn(),
  updateStoreItem: vi.fn(), deleteStoreItem: vi.fn(), getStoreCategoriesAdmin: vi.fn(),
  createStoreCategory: vi.fn(), updateStoreCategory: vi.fn(), deleteStoreCategory: vi.fn(),
}));
vi.mock('@/lib/api-auth', () => ({
  requirePageAccess: mocks.access,
  isAuthResult: (value: { ok?: boolean }) => value?.ok === true,
}));
vi.mock('@/platform/tenant/legacyBootstrapSeam', () => ({
  resolveLegacyBootstrapTenantId: mocks.owner,
}));
vi.mock('@/lib/store/store.service', () => ({
  getAllStoreItemsAdmin: mocks.getAllStoreItemsAdmin, createStoreItem: mocks.createStoreItem,
  getStoreItemById: mocks.getStoreItemById, updateStoreItem: mocks.updateStoreItem,
  deleteStoreItem: mocks.deleteStoreItem, getStoreCategoriesAdmin: mocks.getStoreCategoriesAdmin,
  createStoreCategory: mocks.createStoreCategory, updateStoreCategory: mocks.updateStoreCategory,
  deleteStoreCategory: mocks.deleteStoreCategory,
}));

import * as items from '../items/route';
import * as item from '../items/[id]/route';
import * as categories from '../categories/route';
import * as category from '../categories/[id]/route';

const owner = '413d433e-f36b-1410-8820-009ec495c7e1';
const foreign = '513d433e-f36b-1410-8820-009ec495c7e2';
const req = (method = 'GET', body?: object) => new NextRequest('http://localhost/api/admin/store/items', {
  method, ...(body ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}),
});
const params = { params: Promise.resolve({ id: '15' }) };
const newItem = { categoryId: 1, code: 'TEST', nameAr: 'تجريبي', nameEn: 'Test', itemType: 'CUSTOM', priceCoins: 10 };
const newCategory = { code: 'CAT', nameAr: 'تجريبي', nameEn: 'Test' };
const handlers = [
  () => items.GET(req()), () => items.POST(req('POST', newItem)),
  () => item.GET(req(), params), () => item.PATCH(req('PATCH', { nameEn: 'Changed' }), params),
  () => item.DELETE(req('DELETE'), params),
  () => categories.GET(), () => categories.POST(req('POST', newCategory)),
  () => category.PATCH(req('PATCH', { nameEn: 'Changed' }), params),
  () => category.DELETE(req('DELETE'), params),
];
const services = [
  mocks.getAllStoreItemsAdmin, mocks.createStoreItem, mocks.getStoreItemById, mocks.updateStoreItem,
  mocks.deleteStoreItem, mocks.getStoreCategoriesAdmin, mocks.createStoreCategory,
  mocks.updateStoreCategory, mocks.deleteStoreCategory,
];

describe('CUT CLUB legacy global catalog access', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.owner.mockResolvedValue(owner);
    mocks.access.mockResolvedValue({ ok: true, tenantId: owner });
  });
  it('rejects all nine endpoints for another tenant with a valid page grant before service access', async () => {
    mocks.access.mockResolvedValue({ ok: true, tenantId: foreign });
    for (const call of handlers) expect((await call()).status).toBe(404);
    for (const service of services) expect(service).not.toHaveBeenCalled();
  });
  it('preserves page denial and never resolves owner or calls services', async () => {
    mocks.access.mockResolvedValue(NextResponse.json({ error: 'denied' }, { status: 403 }));
    for (const call of handlers) expect((await call()).status).toBe(403);
    expect(mocks.owner).not.toHaveBeenCalled();
    for (const service of services) expect(service).not.toHaveBeenCalled();
  });
  it('fails closed for unavailable owner lookup', async () => {
    mocks.owner.mockRejectedValue(Error('unavailable'));
    for (const call of handlers) expect((await call()).status).toBe(503);
    for (const service of services) expect(service).not.toHaveBeenCalled();
  });
  it('uses explicit global-only scope for every authorized handler', async () => {
    for (const service of services) service.mockResolvedValue({ itemId: 15, categoryId: 1 });
    for (const call of handlers) expect((await call()).status).toBe(200);
    for (const service of services) expect(service.mock.calls[0].at(-1)).toBe(true);
  });
  it('rejects unverified references and missing category before create/update', async () => {
    for (const extra of [{ serviceId: 1 }, { productId: 1 }, { salonId: 1 }, { categoryId: 0 }]) {
      expect((await items.POST(req('POST', { ...newItem, ...extra }))).status).toBe(400);
      expect((await item.PATCH(req('PATCH', extra), params)).status).toBe(400);
    }
    const { categoryId: _categoryId, ...withoutCategory } = newItem;
    expect((await items.POST(req('POST', withoutCategory))).status).toBe(400);
    expect(mocks.createStoreItem).not.toHaveBeenCalled();
    expect(mocks.updateStoreItem).not.toHaveBeenCalled();
  });
  it('rejects mystery boxes and unknown item types before generic catalog writes', async () => {
    for (const itemType of ['MYSTERY_BOX', 'mystery_box', 'MYSTERY_BOX ', 'UNKNOWN', null]) {
      expect((await items.POST(req('POST', { ...newItem, itemType }))).status).toBe(400);
      expect((await item.PATCH(req('PATCH', { itemType }), params)).status).toBe(400);
    }
    expect(mocks.createStoreItem).not.toHaveBeenCalled();
    expect(mocks.updateStoreItem).not.toHaveBeenCalled();
  });
  it('rejects malformed detail IDs without a service call', async () => {
    const invalid = { params: Promise.resolve({ id: '15x' }) };
    expect((await item.GET(req(), invalid)).status).toBe(400);
    expect((await category.DELETE(req('DELETE'), invalid)).status).toBe(400);
    expect(mocks.getStoreItemById).not.toHaveBeenCalled();
    expect(mocks.deleteStoreCategory).not.toHaveBeenCalled();
  });
});
