import {planUnifiedEmployeeExpense,type EmployeeExpenseScope,type ExpenseSourceSlice,type ExpenseAllocationSlice} from './unifiedEmployeeExpenseAllocation';
const exact=(n:number)=>Number.isSafeInteger(n);
export type CarryoverSourcePlan={slice:ExpenseAllocationSlice;debtAbsorbedMinor:number;destinationAvailableMinor:number};
export function planUnifiedCarryoverSources(input:{source:EmployeeExpenseScope;destination:EmployeeExpenseScope;sourceBalanceMinor:number;destinationBalanceMinor:number;amountMinor:number;sources:ReadonlyArray<ExpenseSourceSlice>;enableRetailClaimDraft?:boolean}){
 const {source,destination,sourceBalanceMinor,destinationBalanceMinor,amountMinor}=input;
 if(source.tenantId.toLowerCase()!==destination.tenantId.toLowerCase()||source.employeeId!==destination.employeeId||
    source.branchId!==destination.branchId||source.payrollMonth<'2026-12'||destination.payrollMonth<=source.payrollMonth||
    !exact(sourceBalanceMinor)||!exact(destinationBalanceMinor)||!exact(amountMinor)||amountMinor<=0||amountMinor>sourceBalanceMinor)
   throw Error('Invalid positive same-branch forward carryover');
 const plan=planUnifiedEmployeeExpense({scope:source,balanceBeforeMinor:sourceBalanceMinor,amountMinor,sources:input.sources});
 if(plan.status==='balance-reconciliation-required'||plan.slices.some(s=>s.sourceSliceId===null||s.kind==='uncovered-debt'||s.kind==='unverified-balance'))
    throw Error('Carryover source capacity requires exact reconciliation');
 if(!input.enableRetailClaimDraft&&plan.slices.some(s=>s.costCenter==='retail-product'))throw Error('Retail carryover requires exact claim suballocation lifecycle, no second ledger pair');
 let debt=Math.min(amountMinor,Math.max(0,-destinationBalanceMinor));
 const slices:CarryoverSourcePlan[]=plan.slices.map(slice=>{
   const debtAbsorbedMinor=Math.min(debt,slice.amountMinor);debt-=debtAbsorbedMinor;
   return{slice,debtAbsorbedMinor,destinationAvailableMinor:slice.amountMinor-debtAbsorbedMinor};
 });
 const sourceAfterMinor=sourceBalanceMinor-amountMinor,destinationAfterMinor=destinationBalanceMinor+amountMinor;
 if(!exact(sourceAfterMinor)||!exact(destinationAfterMinor)||debt!==0)throw Error('Carryover balance exceeds exact currency range');
 return{slices,sourceAfterMinor,destinationAfterMinor,status:plan.status};
}
