import assert from 'node:assert/strict';
import { it } from 'vitest';
import {
  planUnifiedEmployeeExpense, planVerifiedPayrollDeduction,
  canonicalUnifiedExpenseIntent, assertUnifiedExpenseReplay,
  type EmployeeExpenseScope, type ExpenseSourceSlice,
} from '../unifiedEmployeeExpenseAllocation';

const scope:EmployeeExpenseScope={tenantId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',employeeId:21,branchId:3,payrollMonth:'2026-12'};
const src=(id:number,kind:ExpenseSourceSlice['kind'],amount:number,opts:Partial<ExpenseSourceSlice>={}):ExpenseSourceSlice=>{
  const centers={carryover:'ordinary-payroll',settlement:'retail-product',employee_funding:'employee-funding',tip:'tip',product_target:'retail-product',hourly_wage:'ordinary-payroll',monthly_salary:'ordinary-payroll',target:'ordinary-payroll',commission:'ordinary-payroll',bonus:'ordinary-payroll'} as const;
  return {scope,sourceSliceId:id,creditEntryId:id,creditDirection:'credit',kind,creditMinor:amount,originalSliceMinor:amount,netCapacityMinor:amount,consumedMinor:0,
    costCenter:centers[kind],originCreditEntryId:id,originScope:scope,...opts};
};
const balances=()=>[
 src(9,'monthly_salary',7000),src(8,'target',1000),
 src(6,'product_target',2000),src(5,'tip',500),src(4,'employee_funding',1000),
 src(3,'settlement',300),src(2,'carryover',200),
];
function plan(amount:number,sources=balances(),balanceMinor=sources.reduce((sum,v)=>sum+Math.max(0,v.netCapacityMinor-v.consumedMinor),0)) {
 return planUnifiedEmployeeExpense({scope,amountMinor:amount,balanceBeforeMinor:balanceMinor,sources});
}

it('applies exact 5-tier owner waterfall, current salary and target are same tier',()=>{
 const r=plan(9000);
 assert.deepEqual(r.slices.map(x=>[x.kind,x.amountMinor]),[
  ['carryover',200],['settlement',300],['employee_funding',1000],['tip',500],
  ['product_target',2000],['target',1000],['monthly_salary',4000]]);
 assert.equal(r.ordinaryPayrollAvailableBeforeMinor,8000);
 assert.equal(r.ordinaryPayrollConsumedMinor,5000);
 assert.equal(r.ordinaryPayrollRemainingMinor,3000);
 assert.equal(r.balanceAfterMinor,3000);
 assert.equal(r.status,'allocated');
});
it('does not enforce an unapproved salary cap or split the actual expense',()=>{
 const r=plan(12000);
 assert.equal(r.ordinaryPayrollConsumedMinor,8000);
 assert.equal(r.ordinaryPayrollRemainingMinor,0);
 assert.equal(r.slices.reduce((s,x)=>s+x.amountMinor,0),12000);
 assert.equal(r.balanceAfterMinor,0);
});
it('uncovered draw becomes explicit employee debt, not another source or cash transaction',()=>{
 const r=plan(15000);
 assert.equal(r.slices[r.slices.length-1]?.kind,'uncovered-debt');
 assert.equal(r.slices[r.slices.length-1]?.amountMinor,3000);
 assert.equal(r.balanceAfterMinor,-3000);
 assert.equal(plan(150,[],-10).balanceAfterMinor,-160);
});
it('carries verified retail provenance through priority-one carryover/settlement',()=>{
 const carried=src(1,'carryover',800,{costCenter:'retail-product',originCreditEntryId:99,originScope:{...scope,branchId:1,payrollMonth:'2026-11'}});
 const r=plan(500,[carried]);
 assert.equal(r.status,'allocated');assert.equal(r.slices[0].costCenter,'retail-product');
 assert.equal(r.slices[0].originCreditEntryId,99);
 assert.deepEqual(r.slices[0].originScope,carried.originScope);
});
it('permits an exact legacy positive receipt but marks unknown origin and does not guess P&L',()=>{
 const unknown=src(3,'settlement',400,{costCenter:'unknown',originCreditEntryId:null,originScope:null});
 const r=plan(300,[unknown]);
 assert.equal(r.status,'cost-center-review');
 assert.equal(r.slices[0].costCenter,'unknown');assert.equal(r.slices[0].sourceSliceId,3);
});
it('uses remaining verified capacity and excludes reversed/fully spent/carryover-debited capacity',()=>{
 const a=src(1,'product_target',1000,{netCapacityMinor:200,consumedMinor:800});
 const b=src(2,'employee_funding',600,{netCapacityMinor:500,consumedMinor:200});
 const c=src(3,'monthly_salary',1000,{netCapacityMinor:800,consumedMinor:300});
 const r=plan(600,[a,b,c]);
 assert.deepEqual(r.slices.map(x=>[x.kind,x.amountMinor]),[['employee_funding',300],['monthly_salary',300]]);
 assert.equal(r.balanceAfterMinor,200);
});
it('cannot double consume the same source; full linked debit counts against capacity',()=>{
 const credit=src(1,'product_target',1000,{consumedMinor:400});
 assert.throws(()=>plan(1,[credit,credit]));
 const before=plan(600,[credit]);
 assert.equal(before.slices.length,1);
 const after=plan(1,[{...credit,consumedMinor:1000}]);
 assert.equal(after.slices[0].kind,'uncovered-debt');
});
it('does not invent priority or cost center when verified source residuals do not reconcile with the actual balance',()=>{
 const r=plan(90,[src(1,'product_target',100)],80);
 assert.equal(r.status,'balance-reconciliation-required');
 assert.deepEqual(r.slices.map(x=>[x.kind,x.amountMinor]),[['unverified-balance',80],['uncovered-debt',10]]);
 assert.equal(r.slices[0].sourceSliceId,null);
 assert.equal(r.ordinaryPayrollRemainingMinor,null);
 assert.equal(r.balanceAfterMinor,-10);
 const incomplete=plan(55,[src(1,'employee_funding',25)],80);
 assert.equal(incomplete.status,'balance-reconciliation-required');
 assert.equal(incomplete.slices[0].kind,'unverified-balance');
});
it('rejects debit/foreign scope/invalid origin evidence and overminted source slices',()=>{
 assert.throws(()=>plan(10,[src(1,'settlement',50,{creditDirection:'debit'})]));
 assert.throws(()=>plan(10,[src(1,'monthly_salary',50,{scope:{...scope,branchId:1}})]));
 assert.throws(()=>plan(10,[src(1,'settlement',50,{originScope:{...scope,tenantId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'}})]));
 assert.throws(()=>plan(10,[src(1,'product_target',50,{costCenter:'ordinary-payroll'})]));
 const a=src(1,'carryover',80,{creditEntryId:5,creditMinor:100});
 const b=src(2,'carryover',80,{creditEntryId:5,creditMinor:100});
 assert.throws(()=>plan(1,[a,b]));
 assert.throws(()=>plan(1,[a]));
 assert.throws(()=>plan(0));
 assert.throws(()=>plan(1.5));
});
it('multiple proven slices can share a credit when the total is exactly bounded',()=>{
 const a=src(1,'carryover',70,{creditEntryId:5,creditMinor:100});
 const b=src(2,'carryover',30,{creditEntryId:5,creditMinor:100,costCenter:'retail-product'});
 assert.equal(plan(100,[a,b]).slices.length,2);
});
it('verified ordinary deductions consume only tier 5 credit, preserving product and funding',()=>{
 const r=planVerifiedPayrollDeduction({scope,deductionEntryId:100,amountMinor:9000,classification:'verified-payroll',sources:balances()});
 assert.deepEqual(r.slices.map(x=>[x.sourceSliceId,x.amountMinor]),[[8,1000],[9,7000]]);
 assert.equal(r.uncoveredPayrollDeductionMinor,1000);
 assert.equal(r.status,'allocated');
 const unknown=planVerifiedPayrollDeduction({scope,deductionEntryId:101,amountMinor:1000,classification:'unclassified',sources:balances()});
 assert.equal(unknown.status,'unclassified');assert.equal(unknown.slices.length,0);
});
it('never permits new allocation policy before December 2026',()=>{
 assert.throws(()=>planUnifiedEmployeeExpense({scope:{...scope,payrollMonth:'2026-11'},amountMinor:10,balanceBeforeMinor:0,sources:[]}));
 assert.throws(()=>planVerifiedPayrollDeduction({scope:{...scope,payrollMonth:'2026-11'},deductionEntryId:1,amountMinor:1,classification:'verified-payroll',sources:[]}));
});

const intent={scope,requestId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',amountMinor:1500,paymentMethodId:1,categoryId:5,businessDayId:81,shiftMoveId:6,notes:'مصروف'};
it('canonical request fingerprint binds scope/amount/payment/category/day/shift/notes and exact replay returns original receipt, not a new plan',()=>{
 const fingerprint=canonicalUnifiedExpenseIntent(intent);
 const receipt={fingerprint,cashMoveId:123,ledgerDebitId:234,allocationEventId:345};
 assert.deepEqual(assertUnifiedExpenseReplay(intent,receipt),receipt);
 assert.throws(()=>assertUnifiedExpenseReplay({...intent,amountMinor:1501},receipt));
 assert.throws(()=>assertUnifiedExpenseReplay({...intent,scope:{...scope,branchId:1}},receipt));
 assert.throws(()=>assertUnifiedExpenseReplay({...intent,paymentMethodId:2},receipt));
 assert.throws(()=>assertUnifiedExpenseReplay({...intent,notes:'changed'},receipt));
 assert.throws(()=>assertUnifiedExpenseReplay(intent,{...receipt,ledgerDebitId:0}));
});

it('later ordinary credit reduction after consumption never mints source capacity; exact deficit remains explicit',()=>{
 const corrected=src(8,'target',1000,{netCapacityMinor:400,consumedMinor:1000,creditAdjustmentDeficitMinor:600});
 const r=plan(100,[corrected,src(4,'employee_funding',1000)],400);
 assert.equal(r.status,'balance-reconciliation-required');assert.equal(r.unreconciledCreditDebtMinor,600);
 assert.deepEqual(r.slices.map(x=>[x.kind,x.sourceSliceId,x.amountMinor]),[['unverified-balance',null,100]]);
 const recovered=plan(100,[corrected,src(4,'employee_funding',1000,{netCapacityMinor:400})],400);
 assert.equal(recovered.status,'allocated');assert.equal(recovered.unreconciledCreditDebtMinor,undefined);
 assert.deepEqual(recovered.slices.map(x=>[x.kind,x.amountMinor]),[['employee_funding',100]]);
});
