import { describe,it,expect } from 'vitest';
import { appointmentWindow,parseGrowthWindow,summarizeBookingGrowth } from './bookingGrowth';
describe('growth aggregates',()=>{
  it('uses complete local calendar days, not UTC date or current incomplete day',()=>{
    expect(appointmentWindow(7,new Date('2026-12-03T22:30:00Z'),'Africa/Cairo')).toMatchObject({from:'2026-11-27',through:'2026-12-03',endExclusive:'2026-12-04'});
    expect(parseGrowthWindow(null)).toBe(30);
    expect(parseGrowthWindow('365')).toBeNull();
  });
  it('keeps online and manually recorded website sources distinct, normalizes statuses and unknown values',()=>{
    const r=summarizeBookingGrowth([{source:'online',status:'done',count:4,linked:3},{source:'website',status:'no_show',count:2,linked:0},{source:'untrusted',status:'strange',count:1,linked:0}]);
    expect(r.totals).toEqual({bookings:7,completed:4,noShow:2,cancelled:0,invoiceLinked:3});
    expect(r.bySource.find(s=>s.source==='website')?.bookings).toBe(2);
    expect(r.bySource.find(s=>s.source==='other')?.bookings).toBe(1);
    expect(r.byStatus.unknown).toBe(1);
  });
  it('rejects inconsistent aggregates and reports actual empty counts',()=>{
    expect(()=>summarizeBookingGrowth([{source:'online',status:'done',count:1,linked:2}])).toThrow();
    expect(summarizeBookingGrowth([]).totals.bookings).toBe(0);
  });
});

describe('growth aggregate count integrity', () => {
  it('accepts SQL bigint decimal strings and exact safe integers', () => {
    expect(summarizeBookingGrowth([{source:'online',status:'done',count:'2',linked:BigInt(1)}]).totals).toMatchObject({bookings:2,invoiceLinked:1});
  });
  it.each([null, undefined, true, '', ' ', '1e2', '2.5', -1, NaN, Infinity, {}, []])('refuses malformed aggregate count %s', count => {
    expect(() => summarizeBookingGrowth([{source:'online',status:'done',count,linked:0}])).toThrow('Invalid aggregate count');
  });
  it('rejects unsafe cumulative counts instead of silently rounding', () => {
    expect(() => summarizeBookingGrowth([
      {source:'online',status:'done',count:Number.MAX_SAFE_INTEGER,linked:0},
      {source:'phone',status:'done',count:1,linked:0},
    ])).toThrow('Invalid aggregate count');
  });
});
