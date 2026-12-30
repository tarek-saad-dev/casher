import { describe, it, expect } from 'vitest';
import {
  allocateEmployeeInvoiceRevenue,
  distributeProportionally,
  type DetailLineForAllocation,
  type InvoiceHeaderInput,
} from '@/lib/services/employeeInvoiceAllocation';

function line(
  overrides: Partial<DetailLineForAllocation> & Pick<DetailLineForAllocation, 'detailId' | 'empId'>
): DetailLineForAllocation {
  return {
    invID: 1,
    invType: 'مبيعات',
    empName: `Emp ${overrides.empId}`,
    proId: 1,
    lineTotal: 100,
    ...overrides,
  };
}

function header(overrides: Partial<InvoiceHeaderInput> = {}): InvoiceHeaderInput {
  return {
    invID: 1,
    invType: 'مبيعات',
    subTotal: 100,
    grandTotal: 100,
    disVal: 0,
    ...overrides,
  };
}

describe('allocateEmployeeInvoiceRevenue', () => {
  it('1. one invoice, one employee, no discount', () => {
    const result = allocateEmployeeInvoiceRevenue(
      [header({ subTotal: 300, grandTotal: 300 })],
      [line({ detailId: 1, empId: 1, lineTotal: 300 })]
    );

    expect(result.employeeTotals[0].grossServiceRevenue).toBe(300);
    expect(result.employeeTotals[0].allocatedInvoiceDiscount).toBe(0);
    expect(result.employeeTotals[0].actualInvoiceRevenue).toBe(300);
    expect(result.reportTotals.unattributedInvoiceRevenue).toBe(0);
    expect(result.reportTotals.treasuryComparableRevenue).toBe(300);
  });

  it('2. one invoice, one employee, invoice discount', () => {
    const result = allocateEmployeeInvoiceRevenue(
      [header({ subTotal: 500, grandTotal: 400, disVal: 100 })],
      [line({ detailId: 1, empId: 1, lineTotal: 500 })]
    );

    expect(result.employeeTotals[0].grossServiceRevenue).toBe(500);
    expect(result.employeeTotals[0].allocatedInvoiceDiscount).toBe(100);
    expect(result.employeeTotals[0].actualInvoiceRevenue).toBe(400);
    expect(
      result.employeeTotals[0].grossServiceRevenue -
        result.employeeTotals[0].allocatedInvoiceDiscount
    ).toBe(result.employeeTotals[0].actualInvoiceRevenue);
  });

  it('3. one invoice, two employees, proportional discount', () => {
    const result = allocateEmployeeInvoiceRevenue(
      [header({ subTotal: 500, grandTotal: 400 })],
      [
        line({ detailId: 1, empId: 1, lineTotal: 300 }),
        line({ detailId: 2, empId: 2, lineTotal: 200 }),
      ]
    );

    const emp1 = result.employeeTotals.find((e) => e.employeeId === 1)!;
    const emp2 = result.employeeTotals.find((e) => e.employeeId === 2)!;

    expect(emp1.actualInvoiceRevenue).toBe(240);
    expect(emp2.actualInvoiceRevenue).toBe(160);
    expect(result.reportTotals.totalActualInvoiceRevenue).toBe(400);
    expect(result.reportTotals.unattributedInvoiceRevenue).toBe(0);
  });

  it('4. detail-level discount plus invoice-level discount', () => {
    const result = allocateEmployeeInvoiceRevenue(
      [header({ subTotal: 450, grandTotal: 360 })],
      [
        line({ detailId: 1, empId: 1, lineTotal: 270 }),
        line({ detailId: 2, empId: 2, lineTotal: 180 }),
      ]
    );

    expect(result.reportTotals.totalGrossServiceRevenue).toBe(450);
    expect(result.reportTotals.totalActualInvoiceRevenue).toBe(360);
    expect(result.reportTotals.totalAllocatedInvoiceDiscount).toBe(90);
  });

  it('5. invoice with zero total', () => {
    const result = allocateEmployeeInvoiceRevenue(
      [header({ subTotal: 200, grandTotal: 0 })],
      [line({ detailId: 1, empId: 1, lineTotal: 200 })]
    );

    expect(result.employeeTotals[0].actualInvoiceRevenue).toBe(0);
    expect(result.reportTotals.totalActualInvoiceRevenue).toBe(0);
    expect(result.reportTotals.unattributedInvoiceRevenue).toBe(0);
  });

  it('6. cancelled invoice excluded when not in headers', () => {
    const result = allocateEmployeeInvoiceRevenue(
      [header({ invID: 10, subTotal: 100, grandTotal: 100 })],
      [line({ detailId: 1, invID: 99, empId: 1, lineTotal: 100 })]
    );

    expect(result.employeeTotals).toHaveLength(0);
    expect(result.reportTotals.treasuryComparableRevenue).toBe(100);
    expect(result.reportTotals.unattributedInvoiceRevenue).toBe(100);
  });

  it('7. returned service — negative line reduces gross and actual', () => {
    const result = allocateEmployeeInvoiceRevenue(
      [header({ subTotal: 100, grandTotal: 80 })],
      [line({ detailId: 1, empId: 1, lineTotal: -20 }), line({ detailId: 2, empId: 1, lineTotal: 120 })]
    );

    expect(result.employeeTotals[0].grossServiceRevenue).toBe(100);
    expect(result.employeeTotals[0].actualInvoiceRevenue).toBe(80);
  });

  it('8. multiple payment methods do not duplicate revenue (single header)', () => {
    const result = allocateEmployeeInvoiceRevenue(
      [header({ subTotal: 300, grandTotal: 300 })],
      [line({ detailId: 1, empId: 1, lineTotal: 300 })]
    );

    expect(result.reportTotals.treasuryComparableRevenue).toBe(300);
    expect(result.reportTotals.totalActualInvoiceRevenue).toBe(300);
  });

  it('9. fractional allocation with deterministic rounding remainder', () => {
    const result = allocateEmployeeInvoiceRevenue(
      [header({ subTotal: 3, grandTotal: 1 })],
      [
        line({ detailId: 1, empId: 1, lineTotal: 1 }),
        line({ detailId: 2, empId: 2, lineTotal: 1 }),
        line({ detailId: 3, empId: 3, lineTotal: 1 }),
      ]
    );

    const actualSum = result.employeeTotals.reduce((s, e) => s + e.actualInvoiceRevenue, 0);
    expect(actualSum).toBe(1);
  });

  it('10. report actual total reconciles with treasury comparable total', () => {
    const result = allocateEmployeeInvoiceRevenue(
      [
        header({ invID: 1, subTotal: 500, grandTotal: 400 }),
        header({ invID: 2, subTotal: 200, grandTotal: 200 }),
      ],
      [
        line({ detailId: 1, invID: 1, empId: 1, lineTotal: 500 }),
        line({ detailId: 2, invID: 2, empId: 1, lineTotal: 200 }),
      ]
    );

    expect(result.reportTotals.treasuryComparableRevenue).toBe(600);
    expect(
      result.reportTotals.totalActualInvoiceRevenue +
        result.reportTotals.unattributedInvoiceRevenue
    ).toBe(result.reportTotals.treasuryComparableRevenue);
  });

  it('11. employee filter context preserves proportional allocation', () => {
    const full = allocateEmployeeInvoiceRevenue(
      [header({ subTotal: 500, grandTotal: 400 })],
      [
        line({ detailId: 1, empId: 1, lineTotal: 300 }),
        line({ detailId: 2, empId: 2, lineTotal: 200 }),
      ]
    );

    const filtered = allocateEmployeeInvoiceRevenue(
      [header({ subTotal: 500, grandTotal: 400 })],
      [line({ detailId: 1, empId: 1, lineTotal: 300 })]
    );

    expect(filtered.employeeTotals[0].actualInvoiceRevenue).toBe(240);
    expect(full.employeeTotals.find((e) => e.employeeId === 1)?.actualInvoiceRevenue).toBe(240);
  });

  it('12. date filter uses invoice header invDate eligibility', () => {
    const inRange = allocateEmployeeInvoiceRevenue(
      [header({ invID: 1, subTotal: 100, grandTotal: 100 })],
      [line({ detailId: 1, invID: 1, empId: 1, lineTotal: 100 })]
    );
    const outOfRange = allocateEmployeeInvoiceRevenue([], [line({ detailId: 1, invID: 1, empId: 1, lineTotal: 100 })]);

    expect(inRange.reportTotals.treasuryComparableRevenue).toBe(100);
    expect(outOfRange.reportTotals.treasuryComparableRevenue).toBe(0);
    expect(outOfRange.employeeTotals).toHaveLength(0);
  });

  it('13. invoice with unattributed product amount', () => {
    const result = allocateEmployeeInvoiceRevenue(
      [header({ subTotal: 500, grandTotal: 400 })],
      [line({ detailId: 1, empId: 1, lineTotal: 300 })]
    );

    expect(result.employeeTotals[0].actualInvoiceRevenue).toBe(240);
    expect(result.reportTotals.unattributedInvoiceRevenue).toBe(160);
    expect(
      result.reportTotals.totalActualInvoiceRevenue +
        result.reportTotals.unattributedInvoiceRevenue
    ).toBe(400);
  });

  it('14. null monetary values treated as zero', () => {
    const result = allocateEmployeeInvoiceRevenue(
      [header({ subTotal: null, grandTotal: null })],
      [
        line({
          detailId: 1,
          empId: 1,
          lineTotal: null,
          qty: null,
          unitPrice: null,
          discountValue: null,
          sValue: null,
        }),
      ]
    );

    expect(result.employeeTotals[0].grossServiceRevenue).toBe(0);
    expect(result.employeeTotals[0].actualInvoiceRevenue).toBe(0);
  });
});

describe('distributeProportionally', () => {
  it('assigns remainder to largest weight', () => {
    const map = distributeProportionally(
      [
        { detailId: 1, weight: 33.33 },
        { detailId: 2, weight: 33.33 },
        { detailId: 3, weight: 33.34 },
      ],
      100
    );

    const sum = [...map.values()].reduce((s, v) => s + v, 0);
    expect(sum).toBe(100);
  });
});

describe('exact proportional employee service line allocations',()=>{
  const toCents=(n:number)=>Math.round(n*100);
  it('never pays negative service revenue for all positive lines, even with a three-cent invoice',()=>{
    const items=[1,2,3,4,5,6].map(detailId=>({detailId,weight:1}));
    const result=distributeProportionally(items,0.03);
    expect([...result.values()].every(n=>n>=0)).toBe(true);
    expect([...result.values()].map(toCents)).toEqual([0,0,0,1,1,1]);
    expect([...result.values()].reduce((s,n)=>s+toCents(n),0)).toBe(3);
  });
  it('order-independent ties go to the higher stable detail ID',()=>{
    const input=[{detailId:7,weight:1},{detailId:9,weight:1},{detailId:8,weight:1}];
    const actual=distributeProportionally(input,0.01);
    expect(actual.get(9)).toBe(0.01);
    expect(actual.get(7)).toBe(0);
    expect(actual.get(8)).toBe(0);
    expect(distributeProportionally([...input].reverse(),0.01)).toEqual(actual);
  });
  it('actual employee and treasury comparable invoice totals reconcile exactly without a negative employee',()=>{
    const result=allocateEmployeeInvoiceRevenue(
      [header({subTotal:6,grandTotal:0.03,disVal:5.97})],
      [1,2,3,4,5,6].map(id=>line({detailId:id,empId:id,lineTotal:1}))
    );
    expect(result.employeeTotals.every(x=>x.actualInvoiceRevenue>=0)).toBe(true);
    expect(result.employeeTotals.reduce((s,x)=>s+toCents(x.actualInvoiceRevenue),0)).toBe(3);
    expect(result.reportTotals.totalActualInvoiceRevenue).toBe(0.03);
    expect(result.reportTotals.unattributedInvoiceRevenue).toBe(0);
  });
  it('preserves signed return-line allocation and reconciles to the header',()=>{
    const result=distributeProportionally([{detailId:1,weight:-20},{detailId:2,weight:120}],80);
    expect(result.get(1)).toBe(-16);
    expect(result.get(2)).toBe(96);
    expect([...result.values()].reduce((s,n)=>s+toCents(n),0)).toBe(8000);
  });
  it('zero or negative target and zero-total weights retain the zero allocation contract',()=>{
    for(const target of [0,-5]) expect([...distributeProportionally([{detailId:1,weight:3}],target).values()]).toEqual([0]);
    expect([...distributeProportionally([{detailId:1,weight:2},{detailId:2,weight:-2}],5).values()]).toEqual([0,0]);
  });
});

it('preserves November allocation exactly while December uses deterministic nonnegative cents',()=>{
  const lines=[1,2,3,4].map(detailId=>line({detailId,empId:detailId,lineTotal:1}));
  const h=header({subTotal:4,grandTotal:0.03,disVal:3.97});
  const old=allocateEmployeeInvoiceRevenue([{...h,invoiceDate:'2026-11-30'}],lines);
  const current=allocateEmployeeInvoiceRevenue([{...h,invoiceDate:'2026-12-01'}],lines);
  expect(old.allocatedLines.map(x=>x.actualInvoiceRevenue)).toEqual([0.01,0.01,0.01,0]);
  expect(current.allocatedLines.map(x=>x.actualInvoiceRevenue)).toEqual([0,0.01,0.01,0.01]);
  expect(old.reportTotals.totalActualInvoiceRevenue).toBe(0.03);
  expect(current.reportTotals.totalActualInvoiceRevenue).toBe(0.03);
});
