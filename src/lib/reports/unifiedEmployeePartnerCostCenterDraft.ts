/** Draft report-only view: an expense is paid once in the unified real account.
 * This returns source attribution, never additive cash expenses or independently
 * computed partner profits. Old untyped withdrawals remain explicit unknown. */
export type PartnerExpenseCenter='ordinary-payroll'|'retail-product'|'employee-funding'|'tip'|'unknown'|'employee-debt';
export type ProvenExpenseReceipt={cashMoveId:number;amountMinor:number;lines:ReadonlyArray<{center:PartnerExpenseCenter;amountMinor:number}>};
export type PartnerExpenseBreakdown={cashMoveId:number;cashMinor:number;retailProductMinor:number;ordinaryPayrollMinor:number;employeeFundingMinor:number;tipsMinor:number;debtMinor:number;unattributedMinor:number};
const exact=(n:number)=>{if(!Number.isSafeInteger(n)||n<0)throw Error('Invalid exact partner source amount');return n;};
const sum=(a:number,b:number)=>exact(exact(a)+exact(b));
const centers:ReadonlySet<string>=new Set(['ordinary-payroll','retail-product','employee-funding','tip','unknown','employee-debt']);
export function provePartnerExpenseOnce(input:{cashMoveId:number;cashMinor:number;existingProductMinor:number;receipt:ProvenExpenseReceipt|null}):PartnerExpenseBreakdown{
 const cash=exact(input.cashMinor),product=exact(input.existingProductMinor);
 if(!Number.isSafeInteger(input.cashMoveId)||input.cashMoveId<=0||cash<=0||product>cash)throw Error('Incorrect canonical partner cash movement');
 const result:PartnerExpenseBreakdown={cashMoveId:input.cashMoveId,cashMinor:cash,retailProductMinor:product,ordinaryPayrollMinor:0,employeeFundingMinor:0,tipsMinor:0,debtMinor:0,unattributedMinor:cash-product};
 if(!input.receipt)return result;
 const receipt=input.receipt;
 if(receipt.cashMoveId!==input.cashMoveId||exact(receipt.amountMinor)!==cash||!receipt.lines.length)throw Error('New expense receipt does not match canonical cash');
 const groups=new Map<PartnerExpenseCenter,number>();let total=0;
 for(const slice of receipt.lines){
  if(!centers.has(slice.center)||exact(slice.amountMinor)===0)throw Error('Invalid expense cost center slice');
  groups.set(slice.center,sum(groups.get(slice.center)??0,slice.amountMinor));total=sum(total,slice.amountMinor);
 }
 if(total!==cash||(groups.get('retail-product')??0)!==product)throw Error('Retail proof or immutable receipt does not conserve cash');
 return {...result,ordinaryPayrollMinor:groups.get('ordinary-payroll')??0,employeeFundingMinor:groups.get('employee-funding')??0,
  tipsMinor:groups.get('tip')??0,debtMinor:groups.get('employee-debt')??0,unattributedMinor:groups.get('unknown')??0};
}
export function provePartnerAccrualOnce(input:{month:string;salaryMinor:number;ordinaryTargetMinor:number;combinedTargetMinor:number;provenProductNetMinor:number}){
 if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(input.month))throw Error('Invalid partner scope');
 if(input.month<'2026-12')return{state:'historical-preserved' as const};
 if(!Number.isSafeInteger(input.combinedTargetMinor)||!Number.isSafeInteger(input.provenProductNetMinor)||
    !Number.isSafeInteger(input.ordinaryTargetMinor+input.provenProductNetMinor)||exact(input.ordinaryTargetMinor)+input.provenProductNetMinor!==input.combinedTargetMinor)
  throw Error('Unified target does not reconcile to ordinary and retail accrual');
 return{state:'proved' as const,ordinaryAccruedMinor:sum(input.salaryMinor,input.ordinaryTargetMinor),productNetMinor:input.provenProductNetMinor};
}
