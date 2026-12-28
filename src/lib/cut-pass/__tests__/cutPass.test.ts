import { describe, expect, it } from 'vitest';
import { CutPassError, parseCutPassUnitIds, parsePassProductInput, passExpiry, planUnits } from '../model';
import { applyCutPassTargetValues } from '../targetValues';
import { findLineForPassUnit, keepValidChosen } from '../posLines';
import { allocateEmployeeInvoiceRevenue } from '@/lib/services/employeeInvoiceAllocation';

const card = {
  nameAr: 'PASS شعر ودقن ×4', saleProId: 900, validityDays: 120, branchId: null,
  items: [{ proId: 10, qty: 4, isBonus: false }, { proId: 30, qty: 4, isBonus: true }],
};

describe('CUT PASS card definition', () => {
  it('accepts the owner example: 4 hair and beard plus 4 towels as a gift', () => {
    const p = parsePassProductInput(card);
    expect(p.items).toHaveLength(2);
    expect(p.validityDays).toBe(120);
  });
  it('refuses a card of gifts only, the card service inside itself, a repeated line and a wrong expiry', () => {
    expect(() => parsePassProductInput({ ...card, items: [{ proId: 30, qty: 4, isBonus: true }] })).toThrow(CutPassError);
    expect(() => parsePassProductInput({ ...card, items: [{ proId: 900, qty: 1, isBonus: false }] })).toThrow(CutPassError);
    expect(() => parsePassProductInput({ ...card, items: [{ proId: 10, qty: 1, isBonus: false }, { proId: 10, qty: 2, isBonus: false }] })).toThrow(CutPassError);
    expect(() => parsePassProductInput({ ...card, validityDays: 0 })).toThrow(CutPassError);
    expect(() => parsePassProductInput({ ...card, validityDays: 731 })).toThrow(CutPassError);
  });
});

describe('visits on a card', () => {
  it('shares 1000 over 4 hair and beard at 250 each, gifts at 0', () => {
    const units = planUnits(card.items, (id) => (id === 10 ? 250 : 50), 1000);
    expect(units.filter((u) => !u.isBonus).map((u) => u.unitValue)).toEqual([250, 250, 250, 250]);
    expect(units.filter((u) => u.isBonus).map((u) => u.unitValue)).toEqual([0, 0, 0, 0]);
  });
  it('weights mixed services by list price and always adds up to exactly what was paid', () => {
    const units = planUnits([{ proId: 1, qty: 4, isBonus: false }, { proId: 2, qty: 3, isBonus: false }], (id) => (id === 1 ? 70 : 200), 799.99);
    const sum = units.reduce((s, u) => s + Math.round(u.unitValue * 100), 0);
    expect(sum).toBe(79999);
    expect(units[0]!.unitValue).toBeLessThan(units[5]!.unitValue);
  });
  it('splits equally when no list price is known', () => {
    expect(planUnits([{ proId: 1, qty: 3, isBonus: false }], () => 0, 100).map((u) => u.unitValue)).toEqual([33.33, 33.33, 33.34]);
  });
  it('ends after the card validity', () => {
    expect(passExpiry(new Date('2026-12-27T10:00:00Z'), 120).toISOString()).toBe('2027-04-26T10:00:00.000Z');
  });
  it('accepts at most 20 unique visit ids', () => {
    expect(parseCutPassUnitIds(undefined)).toEqual([]);
    expect(parseCutPassUnitIds([5, 6])).toEqual([5, 6]);
    expect(() => parseCutPassUnitIds([5, 5])).toThrow(CutPassError);
    expect(() => parseCutPassUnitIds([0])).toThrow(CutPassError);
    expect(() => parseCutPassUnitIds(Array.from({ length: 21 }, (_, i) => i + 1))).toThrow(CutPassError);
  });
});

describe('barber target with CUT PASS', () => {
  const line = (detailId: number, invID: number, empId: number, proId: number, lineTotal: number) =>
    ({ detailId, invID, invType: 'مبيعات', empId, empName: 'E' + empId, proId, qty: 1, unitPrice: lineTotal, discountValue: 0, sValue: lineTotal, lineTotal });
  it('drops the card sale for its barber and counts each used visit at 250 for whoever did it', () => {
    const headers = [
      { invID: 1, invType: 'مبيعات', subTotal: 1050, grandTotal: 1050, disVal: 0 },
      { invID: 2, invType: 'مبيعات', subTotal: 0, grandTotal: 0, disVal: 0 },
    ];
    const detailLines = [line(11, 1, 7, 900, 1000), line(12, 1, 7, 30, 50), line(21, 2, 8, 10, 0), line(22, 2, 8, 30, 0)];
    const out = applyCutPassTargetValues({ headers, detailLines }, {
      saleLines: [{ invID: 1, invType: 'مبيعات', saleProId: 900 }],
      usedLines: [{ detailId: 21, unitValue: 250 }, { detailId: 22, unitValue: 0 }],
    });
    const totals = allocateEmployeeInvoiceRevenue(out.headers, out.detailLines).employeeTotals;
    expect(totals.find((e) => e.employeeId === 7)?.actualInvoiceRevenue).toBe(50);
    expect(totals.find((e) => e.employeeId === 8)?.actualInvoiceRevenue).toBe(250);
  });
  it('leaves invoices with no CUT PASS untouched', () => {
    const input = { headers: [{ invID: 3, invType: 'مبيعات', subTotal: 180, grandTotal: 180, disVal: 0 }], detailLines: [line(31, 3, 9, 10, 180)] };
    expect(applyCutPassTargetValues(input, { saleLines: [], usedLines: [] })).toBe(input);
  });
});

describe('cashier lines for a visit', () => {
  const lines = [
    { id: 'a', ProID: 10, Qty: 1, SPrice: 250, Dis: 0, DisVal: 0 },
    { id: 'b', ProID: 10, Qty: 1, SPrice: 250, Dis: 0, DisVal: 0 },
    { id: 'c', ProID: 30, Qty: 1, SPrice: 50, Dis: 20, DisVal: 10 },
  ];
  it('takes a free line of the service, one visit per line', () => {
    expect(findLineForPassUnit(lines, 10, [])?.id).toBe('a');
    expect(findLineForPassUnit(lines, 10, [{ unitId: 1, proId: 10, lineId: 'a', name: '', passName: '' }])?.id).toBe('b');
    expect(findLineForPassUnit(lines, 30, [])).toBeUndefined();
  });
  it('forgets a visit whose line was removed or lost its 100%', () => {
    const chosen = [{ unitId: 1, proId: 10, lineId: 'a', name: '', passName: '' }, { unitId: 2, proId: 10, lineId: 'x', name: '', passName: '' }];
    expect(keepValidChosen([{ ...lines[0]!, Dis: 100, DisVal: 250 }], chosen).map((c) => c.unitId)).toEqual([1]);
    expect(keepValidChosen(lines, chosen)).toEqual([]);
  });
});
