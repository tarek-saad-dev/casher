import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../service/clientResolver', () => ({ resolveClientForBooking: vi.fn() }));

import { CASHIER_WRITE_TOOL_CATALOG } from '../catalogs/cashierWrites';

const saleCreate = CASHIER_WRITE_TOOL_CATALOG.find((tool) => tool.name === 'sale_create')!;
const values = {
  items: JSON.stringify([{ proId: 7, empId: 3, sPrice: 150, qty: 1 }]),
  paymentMethodId: 1,
};
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('sale_create request id follows POS sale idempotency', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('sends no request id while idempotency is off', () => {
    vi.stubEnv('POS_SALE_IDEMPOTENCY_ENABLED', 'false');
    const body = saleCreate.bodyMap!(values as never) as Record<string, unknown>;
    expect(body).not.toHaveProperty('requestId');
  });

  it('sends a fresh UUID v4 per call while idempotency is on', () => {
    vi.stubEnv('POS_SALE_IDEMPOTENCY_ENABLED', 'true');
    const first = saleCreate.bodyMap!(values as never) as Record<string, unknown>;
    const second = saleCreate.bodyMap!(values as never) as Record<string, unknown>;
    expect(first.requestId).toMatch(UUID_V4);
    expect(second.requestId).toMatch(UUID_V4);
    expect(first.requestId).not.toBe(second.requestId);
  });
});
