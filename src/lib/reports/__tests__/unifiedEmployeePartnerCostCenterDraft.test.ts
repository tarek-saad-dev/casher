import {describe,it,expect} from 'vitest';
import {provePartnerExpenseOnce,provePartnerAccrualOnce,type ProvenExpenseReceipt} from '../unifiedEmployeePartnerCostCenterDraft';
const input={cashMoveId:50,cashMinor:1500,existingProductMinor:400};
const receipt:ProvenExpenseReceipt={cashMoveId:50,amountMinor:1500,lines:[{center:'retail-product',amountMinor:400},{center:'employee-funding',amountMinor:300},{center:'tip',amountMinor:100},{center:'ordinary-payroll',amountMinor:500},{center:'unknown',amountMinor:100},{center:'employee-debt',amountMinor:100}]};
describe('unified employee partner cost-center evidence, never second cash expense',()=>{
 it('same old product proof and new receipt count once; ordinary payroll, own funding, tip, unknown and debt are separate',()=>{
  expect(provePartnerExpenseOnce({...input,receipt})).toEqual({cashMoveId:50,cashMinor:1500,retailProductMinor:400,ordinaryPayrollMinor:500,employeeFundingMinor:300,tipsMinor:100,debtMinor:100,unattributedMinor:100});
 });
 it('legacy proven product payout stays exactly proved and all remainder unknown; no guess',()=>{
  expect(provePartnerExpenseOnce({...input,receipt:null})).toMatchObject({retailProductMinor:400,ordinaryPayrollMinor:0,unattributedMinor:1100});
 });
 it('rejects product evidence mismatch, duplicated/overallocated receipt, wrong cash movement',()=>{
  for(const bad of [{...input,existingProductMinor:399,receipt},{...input,receipt:{...receipt,cashMoveId:51}},{...input,receipt:{...receipt,lines:[...receipt.lines,receipt.lines[0]]}}])
   expect(()=>provePartnerExpenseOnce(bad)).toThrow();
 });
 it('salary/ordinary target only partner accrual, combined ledger target untouched and old period preserved',()=>{
  expect(provePartnerAccrualOnce({month:'2026-12',salaryMinor:1000,ordinaryTargetMinor:500,combinedTargetMinor:700,provenProductNetMinor:200})).toEqual({state:'proved',ordinaryAccruedMinor:1500,productNetMinor:200});
  expect(provePartnerAccrualOnce({month:'2026-11',salaryMinor:0,ordinaryTargetMinor:0,combinedTargetMinor:100,provenProductNetMinor:500})).toEqual({state:'historical-preserved'});
  expect(()=>provePartnerAccrualOnce({month:'2026-12',salaryMinor:1000,ordinaryTargetMinor:500,combinedTargetMinor:700,provenProductNetMinor:201})).toThrow();
 });
});