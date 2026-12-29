import { describe, expect, it } from 'vitest';
import { shapeOffers, shapeOwned, type OfferRow, type OwnedRow } from '../memberModel';

const offer = (o: Partial<OfferRow>): OfferRow => ({ PassProductID: 2, NameAr: 'PASS شعر ودقن ×4', NameEn: null, ValidityDays: 120, BranchName: null, Price: 1000,
  ItemName: 'شعر ودقن', Qty: 4, IsBonus: false, ListPrice: 250, RequestID: null, ...o });

describe('CUT PASS offers in CUT CLUB', () => {
  it('adds up the value with gifts and shows the saving', () => {
    const [o] = shapeOffers([offer({}), offer({ ItemName: 'فوطة سخنة أو باردة', Qty: 4, IsBonus: true, ListPrice: 50 })]);
    expect(o.value).toBe(1200);
    expect(o.saving).toBe(200);
    expect(o.items.map((i) => i.isBonus)).toEqual([false, true]);
    expect(o.requestId).toBeNull();
  });
  it('keeps the open request and drops a card with no main service or no price', () => {
    const rows = [offer({ RequestID: 7 }), offer({ PassProductID: 3, ItemName: 'فوطة', IsBonus: 1, ListPrice: 50 }), offer({ PassProductID: 4, Price: 0 })];
    const out = shapeOffers(rows);
    expect(out.map((o) => o.passProductId)).toEqual([2]);
    expect(out[0]!.requestId).toBe(7);
  });
});

const owned = (o: Partial<OwnedRow>): OwnedRow => ({ ClientPassID: 1, NameAr: 'PASS شعر ×4', Status: 'ACTIVE', ExpiresAtUtc: '2027-04-28T00:00:00Z',
  PurchasedAtUtc: '2026-12-29T00:00:00Z', UnitName: 'حلاقة شعر', ProID: 9, IsBonus: false, UnitStatus: 'ACTIVE', ...o });
const now = new Date('2027-01-10T00:00:00Z');

describe('CUT PASS owned cards in CUT CLUB', () => {
  it('counts visits left by service and keeps gifts apart', () => {
    const [p] = shapeOwned([owned({}), owned({ UnitStatus: 'USED' }), owned({}), owned({}),
      owned({ UnitName: 'فوطة', ProID: 43, IsBonus: true }), owned({ UnitName: 'فوطة', ProID: 43, IsBonus: true, UnitStatus: 'USED' })], now);
    expect(p).toMatchObject({ status: 'ACTIVE', visitsLeft: 3, visitsTotal: 4 });
    expect(p!.lines).toEqual([{ name: 'حلاقة شعر', isBonus: false, left: 3, total: 4 }, { name: 'فوطة', isBonus: true, left: 1, total: 2 }]);
  });
  it('shows a card past its date as expired with nothing left', () => {
    const [p] = shapeOwned([owned({ ExpiresAtUtc: '2027-01-01T00:00:00Z' }), owned({})], now);
    expect(p).toMatchObject({ status: 'EXPIRED', visitsLeft: 0, visitsTotal: 2 });
  });
  it('shows a used-up card as used up', () => {
    const [p] = shapeOwned([owned({ Status: 'USED_UP', UnitStatus: 'USED' })], now);
    expect(p!.status).toBe('USED_UP');
  });
});
