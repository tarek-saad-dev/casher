import { describe, expect, it } from 'vitest';
import { availableQty, canTransition, chooseFulfillmentBranch, CommerceRuleError, isValidSlug, orderNumberFor, priceOrder, sqlIntList, sqlIntValues } from '../model';
import { cutStoreBranchIds, cutStoreEnabled, deliveryEnabled, reservationMinutes } from '../config';

describe('CUT STORE availability', () => {
  it('takes holds and reservations off the shelf count, never below zero, whole units', () => {
    expect(availableQty({ onHand: 10, held: 2, reserved: 3 })).toBe(5);
    expect(availableQty({ onHand: 2, held: 1, reserved: 3 })).toBe(0);
    expect(availableQty({ onHand: -4, held: 0, reserved: 0 })).toBe(0);
    expect(availableQty({ onHand: 3.5, held: 0, reserved: 0 })).toBe(3);
  });
});

describe('CUT STORE pricing', () => {
  it('prices from server prices and adds the fee once', () => {
    const t = priceOrder([{ variantId: 1, qty: 2, unitPrice: 187.5, maxPerOrder: 5 }, { variantId: 2, qty: 1, unitPrice: 300, maxPerOrder: 5 }], 50);
    expect(t.subtotal).toBe(675);
    expect(t.grandTotal).toBe(725);
    expect(t.lines[0].lineTotal).toBe(375);
  });
  it('refuses empty carts, duplicates, bad quantities, limits and unpriced items', () => {
    const bad = (fn: () => unknown, code: string) => {
      try { fn(); throw new Error('no throw'); } catch (e) { expect((e as CommerceRuleError).code).toBe(code); }
    };
    bad(() => priceOrder([], 0), 'EMPTY_CART');
    bad(() => priceOrder([{ variantId: 1, qty: 1, unitPrice: 10, maxPerOrder: 5 }, { variantId: 1, qty: 1, unitPrice: 10, maxPerOrder: 5 }], 0), 'DUPLICATE_LINE');
    bad(() => priceOrder([{ variantId: 1, qty: 0, unitPrice: 10, maxPerOrder: 5 }], 0), 'INVALID_QTY');
    bad(() => priceOrder([{ variantId: 1, qty: 1.5, unitPrice: 10, maxPerOrder: 5 }], 0), 'INVALID_QTY');
    bad(() => priceOrder([{ variantId: 1, qty: 6, unitPrice: 10, maxPerOrder: 5 }], 0), 'QTY_LIMIT');
    bad(() => priceOrder([{ variantId: 1, qty: 1, unitPrice: 0, maxPerOrder: 5 }], 0), 'NOT_PRICED');
  });
});

describe('CUT STORE branch choice', () => {
  const stock: Record<string, number> = { '1:10': 1, '1:11': 0, '3:10': 2, '3:11': 1 };
  const available = (b: number, p: number) => stock[`${b}:${p}`] ?? 0;
  it('pickup needs every line at the chosen branch', () => {
    expect(chooseFulfillmentBranch({ fulfillment: 'PICKUP_BRANCH', requestedBranchId: 1, allowedBranchIds: [1, 3], needs: [{ proId: 10, qty: 1 }], available })).toBe(1);
    expect(chooseFulfillmentBranch({ fulfillment: 'PICKUP_BRANCH', requestedBranchId: 1, allowedBranchIds: [1, 3], needs: [{ proId: 11, qty: 1 }], available })).toBeNull();
    expect(chooseFulfillmentBranch({ fulfillment: 'PICKUP_BRANCH', requestedBranchId: 9, allowedBranchIds: [1, 3], needs: [{ proId: 10, qty: 1 }], available })).toBeNull();
  });
  it('delivery ships whole from the first branch that holds everything', () => {
    expect(chooseFulfillmentBranch({ fulfillment: 'DELIVERY', requestedBranchId: null, allowedBranchIds: [1, 3], needs: [{ proId: 10, qty: 1 }, { proId: 11, qty: 1 }], available })).toBe(3);
    expect(chooseFulfillmentBranch({ fulfillment: 'DELIVERY', requestedBranchId: null, allowedBranchIds: [1, 3], needs: [{ proId: 10, qty: 3 }], available })).toBeNull();
  });
});

describe('CUT STORE order lifecycle', () => {
  it('keeps pickup and delivery paths apart', () => {
    expect(canTransition('PREPARING', 'READY_FOR_PICKUP', 'PICKUP_BRANCH')).toBe(true);
    expect(canTransition('PREPARING', 'SHIPPED', 'PICKUP_BRANCH')).toBe(false);
    expect(canTransition('PREPARING', 'SHIPPED', 'DELIVERY')).toBe(true);
    expect(canTransition('PREPARING', 'READY_FOR_PICKUP', 'DELIVERY')).toBe(false);
    expect(canTransition('PLACED', 'PICKED_UP', 'PICKUP_BRANCH')).toBe(false);
    expect(canTransition('SHIPPED', 'CANCELLED', 'DELIVERY')).toBe(false);
    expect(canTransition('CANCELLED', 'PLACED', 'DELIVERY')).toBe(false);
  });
  it('numbers and slugs', () => {
    expect(orderNumberFor(42, new Date('2026-12-28T00:00:00Z'))).toBe('CS26-00042');
    expect(isValidSlug('matte-clay-100ml')).toBe(true);
    expect(isValidSlug('Matte Clay')).toBe(false);
  });
});

describe('CUT STORE switches', () => {
  it('stays off unless switched on, and delivery has its own switch', () => {
    expect(cutStoreEnabled({} as unknown as NodeJS.ProcessEnv)).toBe(false);
    expect(cutStoreEnabled({ CUT_STORE_ENABLED: 'true' } as unknown as NodeJS.ProcessEnv)).toBe(true);
    expect(deliveryEnabled({ CUT_STORE_ENABLED: 'true' } as unknown as NodeJS.ProcessEnv)).toBe(false);
    expect(cutStoreBranchIds({} as unknown as NodeJS.ProcessEnv)).toEqual([1, 3]);
    expect(cutStoreBranchIds({ CUT_STORE_BRANCH_IDS: '3, x, 3' } as unknown as NodeJS.ProcessEnv)).toEqual([3]);
    expect(reservationMinutes('PAY_AT_BRANCH', {} as unknown as NodeJS.ProcessEnv)).toBe(4320);
    expect(reservationMinutes('CARD', {} as unknown as NodeJS.ProcessEnv)).toBe(30);
  });
});

describe('id lists written into SQL', () => {
  it('lets only positive whole ids through, without duplicates', () => {
    expect(sqlIntList([3, 1, 3])).toBe('3,1');
    expect(sqlIntValues([1, 3], 'b', 'BranchID')).toBe('(VALUES (1),(3)) AS b(BranchID)');
    for (const bad of [[], [0], [-1], [1.5], [Number.NaN], ['1;DROP' as unknown as number]]) expect(() => sqlIntList(bad)).toThrow(CommerceRuleError);
  });
});
