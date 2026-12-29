import { describe, expect, it } from 'vitest';
import { mainBarber, parseBarberPicks, parseVisitProducts } from '../salon.model';

describe('salon link rules', () => {
  it('visit products: distinct, at most 8, tip trimmed', () => {
    expect(parseVisitProducts({ invId: 5, proIds: [3, 3, 4], tipAr: '  حط   كمية صغيرة ' })).toEqual({ invId: 5, proIds: [3, 4], tipAr: 'حط كمية صغيرة' });
    expect(parseVisitProducts({ invId: 5, proIds: [], tipAr: '  ' })).toEqual({ invId: 5, proIds: [], tipAr: null });
    expect(() => parseVisitProducts({ invId: 0, proIds: [] })).toThrow();
    expect(() => parseVisitProducts({ invId: 5, proIds: [1, 2, 3, 4, 5, 6, 7, 8, 9] })).toThrow();
    expect(() => parseVisitProducts({ invId: 5, proIds: ['x'] })).toThrow();
    expect(() => parseVisitProducts({ invId: 5, proIds: [], tipAr: 'x'.repeat(401) })).toThrow();
  });
  it('barber picks: distinct pages, note trimmed, at most 12', () => {
    expect(parseBarberPicks({ empId: 31, picks: [{ productId: 2, noteAr: ' للشعر القصير ' }, { productId: 2 }, { productId: 4, noteAr: '' }] }))
      .toEqual({ empId: 31, picks: [{ productId: 2, noteAr: 'للشعر القصير' }, { productId: 4, noteAr: null }] });
    expect(() => parseBarberPicks({ empId: 0, picks: [] })).toThrow();
    expect(() => parseBarberPicks({ empId: 1, picks: Array.from({ length: 13 }, (_, i) => ({ productId: i + 1 })) })).toThrow();
  });
  it('main barber: most lines, first on a tie', () => {
    expect(mainBarber([{ EmpID: 2 }, { EmpID: 3 }, { EmpID: 3 }, { EmpID: null }])).toBe(3);
    expect(mainBarber([{ EmpID: 2 }, { EmpID: 3 }])).toBe(2);
    expect(mainBarber([])).toBeNull();
  });
});
