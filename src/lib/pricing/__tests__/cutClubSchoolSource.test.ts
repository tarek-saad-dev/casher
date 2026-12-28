import { describe, expect, it } from 'vitest';
import { priceCart } from '../engine';
import { DEFAULT_STACKING_POLICY } from '../policy';
import { schoolCandidates } from '../sources/cutClubSchool';
import { DEFAULT_SCHOOL_CONFIG } from '@/lib/cut-club/schools/schoolRules';
import type { BenefitCandidate, PricingContext } from '../types';

const config = { ...DEFAULT_SCHOOL_CONFIG, services: [{ proId: 7, floorPrice: 120 }, { proId: 9, floorPrice: 170 }] };
const ctx = (lines: PricingContext['lines']): PricingContext => ({ tenantId: 't', branchId: 1, at: new Date('2026-12-27T10:00:00Z'), clientId: 5, lines });
const school = { schoolId: 3, schoolName: 'النصر', kind: 'SCHOOL' as const, percent: 40 };

describe('school discount in the pricing engine', () => {
  it('goes on one line only, the one that saves most, inside the floor and the cap', () => {
    const c = ctx([
      { lineId: '1', proId: 7, qty: 1, listPrice: 180 },
      { lineId: '2', proId: 9, qty: 1, listPrice: 250 },
    ]);
    const cart = priceCart(c, schoolCandidates(c, school, config), DEFAULT_STACKING_POLICY);
    expect(cart.lines.map((l) => l.finalTotal)).toEqual([180, 175]);
    expect(cart.discount).toBe(75);
  });
  it('a bigger coin voucher on the same service wins, the school never stacks on top', () => {
    const c = ctx([{ lineId: '1', proId: 7, qty: 1, listPrice: 180 }]);
    const voucher: BenefitCandidate = { sourceId: 'cut-club-voucher', ref: 'voucher:1', kind: 'LINE_PERCENT', labelAr: 'قسيمة', targetProId: 7, percent: 50,
      reservable: { kind: 'CUT_CLUB_INVENTORY', inventoryId: 1 } };
    const cart = priceCart(c, [...schoolCandidates(c, school, config), voucher], DEFAULT_STACKING_POLICY);
    expect(cart.lines[0]!.finalTotal).toBe(90);
    expect(cart.lines[0]!.applied.map((a) => a.ref)).toEqual(['voucher:1']);
  });
  it('a single-line benefit never covers two lines of the same service', () => {
    const c = ctx([{ lineId: '1', proId: 7, qty: 1, listPrice: 180 }, { lineId: '2', proId: 7, qty: 1, listPrice: 180 }]);
    const cart = priceCart(c, schoolCandidates(c, school, config), DEFAULT_STACKING_POLICY);
    expect(cart.discount).toBe(60);
  });
  it('gives nothing without an open school or an eligible service', () => {
    const c = ctx([{ lineId: '1', proId: 3, qty: 1, listPrice: 700 }]);
    expect(schoolCandidates(c, school, config)).toEqual([]);
    expect(schoolCandidates(ctx([{ lineId: '1', proId: 7, qty: 1, listPrice: 180 }]), null, config)).toEqual([]);
  });
  it('a university at 15% gives 27 on a 180 haircut', () => {
    const c = ctx([{ lineId: '1', proId: 7, qty: 1, listPrice: 180 }]);
    const cart = priceCart(c, schoolCandidates(c, { ...school, kind: 'UNIVERSITY', percent: 15 }, config), DEFAULT_STACKING_POLICY);
    expect(cart.total).toBe(153);
  });
});
