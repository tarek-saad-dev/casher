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


// A branch-wide calendar month starts with the verified carry-in, once. This
// is cash available under the monthly funding policy, not new shop earnings.
it('includes verified retained employee funding once, without manufacturing a receipt', async () => {
  const module = await import('../employeeMonthCarryover');
  const project = (module as unknown as Record<string, unknown>).projectEmployeeFundingOpening;
  expect(typeof project).toBe('function');
  const ref = 'MonthCarryover:0c88ced1-1111-4111-8111-111111111111';
  const rows = [
    {id:1, empId:11, branchId:7, refType:ref, payrollMonth:'2026-11', entryDate:'2026-11-30', entryDirection:'debit', entryReason:'settlement', amount:5000, cashMoveId:null, isVoided:false},
    {id:2, empId:11, branchId:7, refType:ref, payrollMonth:'2026-12', entryDate:'2026-12-01', entryDirection:'credit', entryReason:'settlement', amount:5000, cashMoveId:null, isVoided:false},
  ];
  const calculate = project as (input:unknown)=>unknown;
  const input = {month:'2026-12',branchId:7,rows, actualInflow:1200, actualOutflow:600};
  expect(calculate(input)).toMatchObject({status:'verified',openingEmployeeFunding:5000,actualInflow:1200,actualOutflow:600,availableInflow:6200,availableBalance:5600});
  expect(calculate({...input, rows:[rows[1]]})).toMatchObject({status:'review',openingEmployeeFunding:0});
  expect(calculate({...input, rows:[...rows,{...rows[0],id:3}]})).toMatchObject({status:'review',openingEmployeeFunding:0});
  expect(calculate({...input, rows:[{...rows[0],branchId:8},rows[1]]})).toMatchObject({status:'review',openingEmployeeFunding:0});
  expect(calculate({...input, rows:[...rows,
    {...rows[0],id:3,refType:ref+':reverse',entryDirection:'credit'},
    {...rows[1],id:4,refType:ref+':reverse',entryDirection:'debit'}
  ]})).toMatchObject({status:'verified',openingEmployeeFunding:0,availableInflow:1200,availableBalance:600});
});
