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


it('only projects a branch-wide month-to-date range, not partial, multi-month or cashier filters', async () => {
  const { employeeFundingMonthForScope: scope } = await import('../employeeMonthCarryover');
  expect(scope(new URLSearchParams('dateFrom=2026-12-01&dateTo=2026-12-23'))).toBe('2026-12');
  for (const query of ['dateFrom=2026-12-02&dateTo=2026-12-23','dateFrom=2026-12-01&dateTo=2027-01-01',
    'dateFrom=2026-12-01&dateTo=2026-12-23&shiftMoveId=1','dateFrom=2026-12-01&dateTo=2026-12-23&userId=5',
    'dateFrom=2026-12-01&dateTo=2026-12-23&newDay=2026-12-01','dateFrom=2026-12-01&dateTo=2026-12-23&paymentMethodId=1',
    'dateFrom=2026-02-01&dateTo=2026-02-29','dateFrom=2026-12-01&dateFrom=2026-12-01&dateTo=2026-12-23']) {
    expect(scope(new URLSearchParams(query))).toBeNull();
  }
});

it.each([[1, 11608.71], [2, 6342.03], [7, 5000]])('keeps branch %i opening %f separate from cash', async (branchId, opening) => {
  const { projectEmployeeFundingOpening } = await import('../employeeMonthCarryover');
  const refType = 'MonthCarryover:0c88ced1-1111-4111-8111-111111111111';
  const common = { empId: 11, branchId, refType, entryReason: 'settlement', amount: opening, cashMoveId: null, isVoided: false };
  const rows = [
    { ...common, id: 1, payrollMonth: '2026-11', entryDate: '2026-11-30', entryDirection: 'debit' },
    { ...common, id: 2, payrollMonth: '2026-12', entryDate: '2026-12-01', entryDirection: 'credit' },
  ];
  expect(projectEmployeeFundingOpening({ month:'2026-12', branchId, rows, actualInflow:0, actualOutflow:4400 }))
    .toMatchObject({ status:'verified', openingEmployeeFunding:opening, actualInflow:0, actualOutflow:4400, availableBalance: Math.round((opening-4400)*100)/100 });
  if (opening === 5000) {
    expect(projectEmployeeFundingOpening({ month:'2026-12', branchId, rows, actualInflow:0, actualOutflow:600 }))
      .toMatchObject({ openingEmployeeFunding:5000, actualInflow:0, actualOutflow:600, availableInflow:5000, availableBalance:4400 });
  }

});

it('keeps ordinary and product opening resources separate and rejects malformed claim evidence',async()=>{
 const {addProductClaimFundingOpening}=await import('../employeeMonthCarryover');
 const base={status:'verified' as const,openingEmployeeFunding:100,actualInflow:50,actualOutflow:20,availableInflow:150,availableBalance:130},tenantId='abc00000-0000-4000-8000-000000000001';
 const move={moveId:1,tenantId,branchId:7,empId:2,creditPostingId:3,sourceMonth:'2026-12',destinationMonth:'2027-01',amountMinor:'600',kind:'move',originalMoveId:null,proof:1};
 const input={tenantId,branchId:7,month:'2027-01',rows:[move],typedCount:1,present:true};
 expect(addProductClaimFundingOpening(base,input)).toMatchObject({openingEmployeeFunding:100,openingProductTargetFunding:6,productOpeningStatus:'verified',availableInflow:156,availableBalance:136});
 expect(addProductClaimFundingOpening(base,{...input,rows:[move,{...move,moveId:2,kind:'reverse',originalMoveId:1}],typedCount:2})).toMatchObject({openingProductTargetFunding:0,productOpeningStatus:'verified',availableBalance:130});
 for(const rows of [[{...move,proof:0}],[{...move,branchId:8}],[move,move],[{...move,sourceMonth:'2027-01'}]])expect(addProductClaimFundingOpening(base,{...input,rows,typedCount:rows.length})).toMatchObject({openingEmployeeFunding:100,openingProductTargetFunding:0,productOpeningStatus:'review',availableBalance:130});
 expect(addProductClaimFundingOpening(base,{...input,rows:[],typedCount:0,present:false})).toMatchObject({openingProductTargetFunding:0,productOpeningStatus:'verified'});
});
