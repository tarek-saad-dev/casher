import { describe, expect, it } from 'vitest';
import { nextCarryoverMonth, planEmployeeMonthCarryover } from '../employeeMonthCarryover';

const example={sourceMonth:'2026-11',destinationMonth:'2026-12',sourceBalance:2098.83,destinationBalance:0,amount:2098.83};

describe('employee month carryover projection',()=>{
  it('moves an entire positive balance without changing combined entitlement',()=>{
    expect(planEmployeeMonthCarryover(example)).toMatchObject({
      sourceDate:'2026-11-30',destinationDate:'2026-12-01',
      sourceBefore:2098.83,sourceAfter:0,destinationBefore:0,destinationAfter:2098.83,
      totalBefore:2098.83,totalAfter:2098.83,
    });
  });
  it('supports a partial transfer against an existing destination debit',()=>{
    expect(planEmployeeMonthCarryover({...example,destinationBalance:-250,amount:1000})).toMatchObject({
      sourceAfter:1098.83,destinationAfter:750,totalAfter:1848.83,
    });
  });
  it('rejects overdrawn, zero, negative and non-cent amounts',()=>{
    for (const amount of [0,-1,2098.84,1.001,Infinity,NaN]) {
      expect(()=>planEmployeeMonthCarryover({...example,amount})).toThrow();
    }
    expect(()=>planEmployeeMonthCarryover({...example,sourceBalance:-1})).toThrow();
  });
  it('rejects backwards, identical and malformed periods',()=>{
    for(const destinationMonth of ['2026-10','2026-11','2026-13','2026-1','bad']){
      expect(()=>planEmployeeMonthCarryover({...example,destinationMonth})).toThrow();
    }
  });
  it('handles December rollover and leap years',()=>{
    expect(nextCarryoverMonth('2026-12')).toBe('2027-01');
    expect(planEmployeeMonthCarryover({...example,sourceMonth:'2028-02',destinationMonth:'2028-03'}).sourceDate).toBe('2028-02-29');
  });
});
