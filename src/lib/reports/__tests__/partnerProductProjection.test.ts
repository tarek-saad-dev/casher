import {describe,it,expect} from 'vitest';
import {removePartnerProductCash} from '../partnerProductProjection';
import {removeProductSlicesFromClassifiedRows} from '@/lib/accounting/financialReportClassificationService';
const slices=[{cashMoveId:1,employeeId:2,categoryId:10,cashAmountMinor:3000,allocatedMinor:1500},
  {cashMoveId:2,employeeId:2,categoryId:10,cashAmountMinor:500,allocatedMinor:500}];
const evidence={employees:[{employeeId:2,allocatedAdvanceMinor:2000,allocatedPayoutMinor:0,reversedEarningAllocatedMinor:0}],cashSlices:slices};
describe('partner-only product payment exclusion',()=>{
  it('removes only proved slices, keeps partial ordinary expense and exact full payout count',()=>{
    const categories=[{categoryId:10,categoryName:'موظف',totalAmount:35,transactionCount:2},{categoryId:11,categoryName:'تشغيل',totalAmount:10,transactionCount:1}];
    const advances=[{employeeId:2,totalAdvance:35,transactionCount:2}];
    expect(removePartnerProductCash(45,categories,advances,evidence)).toEqual({totalExpenses:25,
      categories:[{...categories[0],totalAmount:15,transactionCount:1},categories[1]],advances:[{...advances[0],totalAdvance:15,transactionCount:1}]});
    expect(categories[0].totalAmount).toBe(35);expect(advances[0].totalAdvance).toBe(35);
    expect(()=>removePartnerProductCash(45,[],advances,evidence)).toThrow();
    expect(removePartnerProductCash(45,categories,advances)).toEqual({totalExpenses:45,categories,advances});
  });
  it('removes verified product allocations from company classification only and rejects proof mismatch',()=>{
    const rows=[{cashMoveId:1,invType:'مصروفات',inOut:'out',amount:30},{cashMoveId:2,invType:'مصروفات',inOut:'out',amount:5},
      {cashMoveId:3,invType:'مصروفات',inOut:'out',amount:10}];
    expect(removeProductSlicesFromClassifiedRows(rows,slices)).toEqual([{...rows[0],amount:15},rows[2]]);
    expect(rows[0].amount).toBe(30);
    expect(()=>removeProductSlicesFromClassifiedRows([rows[0]],slices)).toThrow();
    expect(()=>removeProductSlicesFromClassifiedRows([{...rows[0],amount:29},rows[1]],slices)).toThrow();
  });
});
