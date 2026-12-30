import {describe,it,expect} from 'vitest';
import {planUnifiedCarryoverSources} from '../unifiedEmployeeCarryoverDraft';
import type {ExpenseSourceSlice,EmployeeExpenseScope} from '../unifiedEmployeeExpenseAllocation';
const scope:EmployeeExpenseScope={tenantId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',branchId:3,employeeId:7,payrollMonth:'2026-12'};
const dest={...scope,payrollMonth:'2027-01'};
const src=(id:number,n:number,k:ExpenseSourceSlice['kind'],center:ExpenseSourceSlice['costCenter']):ExpenseSourceSlice=>({scope,sourceSliceId:id,creditEntryId:id,creditDirection:'credit',kind:k,creditMinor:n,originalSliceMinor:n,netCapacityMinor:n,consumedMinor:0,costCenter:center,originCreditEntryId:id,originScope:scope});
const ordinary=src(1,1000,'monthly_salary','ordinary-payroll'),funding=src(2,400,'employee_funding','employee-funding'),retail=src(3,600,'product_target','retail-product');
const base={source:scope,destination:dest,sourceBalanceMinor:1400,destinationBalanceMinor:0,amountMinor:600,sources:[ordinary,funding]};
describe('one canonical carryover pair and immutable source slices',()=>{
 it('preserves origin cost center through carryover, only exact amount, debt absorbs incoming before source available',()=>{
  const r=planUnifiedCarryoverSources({...base,destinationBalanceMinor:-250});
  expect(r).toMatchObject({sourceAfterMinor:800,destinationAfterMinor:350});
  expect(r.slices.map(x=>[x.slice.costCenter,x.slice.amountMinor,x.debtAbsorbedMinor,x.destinationAvailableMinor])).toEqual([['employee-funding',400,250,150],['ordinary-payroll',200,0,200]]);
 });
 it('negative source or missing exact prior source never invents carryover attribution',()=>{
  for(const bad of [{sourceBalanceMinor:-100},{sourceBalanceMinor:1500},{amountMinor:1500},{destination:{...scope,payrollMonth:'2026-11'}},{destination:{...dest,branchId:1}}])
   expect(()=>planUnifiedCarryoverSources({...base,...bad})).toThrow();
 });
 it('partial mixed source touching only funding is safe, any retail slice fails closed until claim bridge',()=>{
  const input={...base,sourceBalanceMinor:2000,sources:[ordinary,funding,retail]};
  expect(planUnifiedCarryoverSources({...input,amountMinor:400}).slices.map(x=>x.slice.costCenter)).toEqual(['employee-funding']);
  expect(()=>planUnifiedCarryoverSources({...input,amountMinor:401})).toThrow('Retail carryover');
  expect(planUnifiedCarryoverSources({...input,amountMinor:500,enableRetailClaimDraft:true}).slices.map(x=>[x.slice.costCenter,x.slice.amountMinor])).toEqual([['employee-funding',400],['retail-product',100]]);
 });
});