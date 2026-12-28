import { describe, expect, it } from 'vitest';
import { nextActions } from '../labels';

describe('CUT STORE admin next steps', () => {
  it('never offers a pay-at-branch handover outside the POS invoice', () => {
    expect(nextActions({ Status: 'READY_FOR_PICKUP', FulfillmentType: 'PICKUP_BRANCH', PaymentMethod: 'PAY_AT_BRANCH' })).toEqual(['CANCELLED']);
    expect(nextActions({ Status: 'READY_FOR_PICKUP', FulfillmentType: 'PICKUP_WITH_BOOKING', PaymentMethod: 'PAY_AT_BRANCH' })).toEqual(['CANCELLED']);
  });
  it('walks a pickup order from new to ready', () => {
    expect(nextActions({ Status: 'PLACED', FulfillmentType: 'PICKUP_BRANCH', PaymentMethod: 'PAY_AT_BRANCH' })).toEqual(['CONFIRMED', 'CANCELLED']);
    expect(nextActions({ Status: 'PREPARING', FulfillmentType: 'PICKUP_BRANCH', PaymentMethod: 'PAY_AT_BRANCH' })).toEqual(['READY_FOR_PICKUP', 'CANCELLED']);
  });
  it('keeps delivery steps off pickup orders and the other way round', () => {
    expect(nextActions({ Status: 'PREPARING', FulfillmentType: 'DELIVERY', PaymentMethod: 'CASH_ON_DELIVERY' })).toEqual(['SHIPPED', 'CANCELLED']);
    expect(nextActions({ Status: 'PICKED_UP', FulfillmentType: 'PICKUP_BRANCH', PaymentMethod: 'PAY_AT_BRANCH' })).toEqual(['RETURNED']);
    expect(nextActions({ Status: 'CANCELLED', FulfillmentType: 'PICKUP_BRANCH', PaymentMethod: 'PAY_AT_BRANCH' })).toEqual([]);
    expect(nextActions({ Status: 'PICKED_UP', FulfillmentType: 'PICKUP_BRANCH', PaymentMethod: 'PAY_AT_BRANCH', SaleInvID: 12 })).toEqual([]);
  });
});
