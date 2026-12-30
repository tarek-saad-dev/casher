/**
 * Draft owner-approved worker expense waterfall; not wired to any live writer.
 * Every source quantity must come from the same tenant/employee/branch/month's
 * transaction-locked ledger and immutable active consumption proof.
 * All amounts are integer Egyptian piasters (or the tenant's exact minor unit).
 */
export type EmployeeExpenseScope={
  tenantId:string;employeeId:number;branchId:number;payrollMonth:string;
};
export type ExpenseSourceKind='carryover'|'settlement'|'employee_funding'|'tip'|'product_target'|
  'hourly_wage'|'monthly_salary'|'target'|'commission'|'bonus';
export type SourceCostCenter='ordinary-payroll'|'retail-product'|'employee-funding'|'tip'|'unknown';
export type ExpenseSourceSlice={
  scope:EmployeeExpenseScope;
  /** Unique server-side, immutable slice ID. Multiple bounded slices may fund one ledger credit. */
  sourceSliceId:number;
  creditEntryId:number;creditDirection:'credit'|'debit';kind:ExpenseSourceKind;
  creditMinor:number;originalSliceMinor:number;
  /** Net after direct linked reversals only. Prior active consumption includes allocations,
   * deductions and outgoing transfers/carryover; no second subtraction of those events. */
  netCapacityMinor:number;consumedMinor:number;
  /** A verified later credit reduction can expose spent/deducted entitlement;
   * never mint a substitute source. */
  creditAdjustmentDeficitMinor?:number;
  costCenter:SourceCostCenter;originCreditEntryId:number|null;originScope:EmployeeExpenseScope|null;
};
export type ExpenseAllocationSlice={
  kind:ExpenseSourceKind|'uncovered-debt'|'unverified-balance';
  sourceSliceId:number|null;creditEntryId:number|null;
  originCreditEntryId:number|null;originScope:EmployeeExpenseScope|null;
  costCenter:SourceCostCenter|'employee-debt';amountMinor:number;
};
export type UnifiedExpensePlan={
  status:'allocated'|'cost-center-review'|'balance-reconciliation-required';
  balanceBeforeMinor:number;balanceAfterMinor:number;
  slices:ExpenseAllocationSlice[];
  ordinaryPayrollAvailableBeforeMinor:number|null;
  ordinaryPayrollConsumedMinor:number|null;
  ordinaryPayrollRemainingMinor:number|null;
  unreconciledCreditDebtMinor?:number;
};
const priorities:Record<ExpenseSourceKind,1|2|3|4|5>={
  carryover:1,settlement:1,employee_funding:2,tip:3,product_target:4,
  hourly_wage:5,monthly_salary:5,target:5,commission:5,bonus:5,
};
const centers:Partial<Record<ExpenseSourceKind,SourceCostCenter>>={
  employee_funding:'employee-funding',tip:'tip',product_target:'retail-product',
  hourly_wage:'ordinary-payroll',monthly_salary:'ordinary-payroll',target:'ordinary-payroll',
  commission:'ordinary-payroll',bonus:'ordinary-payroll',
};
const validCenters:ReadonlySet<string>=new Set(['ordinary-payroll','retail-product','employee-funding','tip','unknown']);
const uuid=(s:unknown):s is string=>typeof s==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(s);
const month=(s:unknown):s is string=>typeof s==='string'&&/^\d{4}-(0[1-9]|1[0-2])$/.test(s);
function minor(n:number,signed=false):number {
  if(!Number.isSafeInteger(n)||(!signed&&n<0))throw Error('Invalid exact currency');
  return n;
}
function positive(n:number):number {
  if(!Number.isSafeInteger(n)||n<=0)throw Error('Invalid positive identifier/amount');
  return n;
}
function sum(ns:ReadonlyArray<number>):number {
  return ns.reduce((total,n)=>minor(total+minor(n)),0);
}
function validScope(s:EmployeeExpenseScope,operation=true):EmployeeExpenseScope {
  if(!s||!uuid(s.tenantId)||!month(s.payrollMonth))throw Error('Invalid expense scope');
  positive(s.employeeId);positive(s.branchId);
  if(operation&&s.payrollMonth<'2026-12')throw Error('Historical allocation prohibited');
  return {tenantId:s.tenantId.toLowerCase(),employeeId:s.employeeId,branchId:s.branchId,payrollMonth:s.payrollMonth};
}
function sameScope(a:EmployeeExpenseScope,b:EmployeeExpenseScope):boolean {
  return a.tenantId===b.tenantId&&a.employeeId===b.employeeId&&a.branchId===b.branchId&&a.payrollMonth===b.payrollMonth;
}
function available(source:ExpenseSourceSlice):number {
  // A linked reversal after a payout can leave a negative source claim. It
  // does not erase an actual prior expense or create reusable availability.
  return Math.max(0,source.netCapacityMinor-source.consumedMinor);
}
function validateAndOrder(scope:EmployeeExpenseScope,sources:ReadonlyArray<ExpenseSourceSlice>):ExpenseSourceSlice[]{
  const ids=new Set<number>();
  const group=new Map<number,{amount:number;total:number;kind:ExpenseSourceKind}>();
  const rows=sources.map(s=>{
    if(!sameScope(validScope(s.scope),scope)||s.creditDirection!=='credit')throw Error('Source not a credit in expense scope');
    positive(s.sourceSliceId);positive(s.creditEntryId);
    if(ids.has(s.sourceSliceId))throw Error('Duplicate source slice');
    ids.add(s.sourceSliceId);
    if(!Object.prototype.hasOwnProperty.call(priorities,s.kind)||!validCenters.has(s.costCenter))throw Error('Invalid source kind/center');
    positive(s.creditMinor);positive(s.originalSliceMinor);minor(s.netCapacityMinor);minor(s.consumedMinor);
    if(s.netCapacityMinor>s.originalSliceMinor||s.consumedMinor>s.originalSliceMinor)throw Error('Source capacity exceeds original');
    const origin=s.originScope===null?null:validScope(s.originScope,false);
    if(s.costCenter==='unknown'){
      if(priorities[s.kind]!==1||s.originCreditEntryId!==null||origin!==null)throw Error('Unknown origin must remain a legacy priority-one credit without invented provenance');
    }else{
      if(s.originCreditEntryId===null||origin===null)throw Error('Cost center lacks origin evidence');
      positive(s.originCreditEntryId);
      if(origin.tenantId!==scope.tenantId||origin.employeeId!==scope.employeeId||origin.payrollMonth>scope.payrollMonth)
        throw Error('Foreign/future cost center origin');
      const directCenter=centers[s.kind];
      if(directCenter&&(s.costCenter!==directCenter||s.originCreditEntryId!==s.creditEntryId||!sameScope(origin,scope)))
        throw Error('Direct source has mismatched origin or cost center');
    }
    const prev=group.get(s.creditEntryId);
    if(prev&&(prev.amount!==s.creditMinor||prev.kind!==s.kind))throw Error('Conflicting credit evidence');
    const total=minor((prev?.total??0)+s.originalSliceMinor);
    if(total>s.creditMinor)throw Error('Source slices exceed their shared ledger credit');
    group.set(s.creditEntryId,{amount:s.creditMinor,total,kind:s.kind});
    return {...s,scope:{...scope},originScope:origin};
  });
  if([...group.values()].some(g=>g.total!==g.amount))throw Error('Source slices do not reconcile to their ledger credit');
  return rows.sort((a,b)=>priorities[a.kind]-priorities[b.kind]||a.creditEntryId-b.creditEntryId||a.sourceSliceId-b.sourceSliceId);
}
function slice(source:ExpenseSourceSlice,amountMinor:number):ExpenseAllocationSlice{
  return {kind:source.kind,sourceSliceId:source.sourceSliceId,creditEntryId:source.creditEntryId,
    originCreditEntryId:source.originCreditEntryId,originScope:source.originScope===null?null:{...source.originScope},
    costCenter:source.costCenter,amountMinor};
}
function unattributed(kind:'uncovered-debt'|'unverified-balance',amountMinor:number):ExpenseAllocationSlice{
  return {kind,sourceSliceId:null,creditEntryId:null,originCreditEntryId:null,originScope:null,
    costCenter:kind==='uncovered-debt'?'employee-debt':'unknown',amountMinor};
}
function allocateKnown(amountMinor:number,sources:ReadonlyArray<ExpenseSourceSlice>){
  let left=amountMinor;
  const slices:ExpenseAllocationSlice[]=[];
  for(const source of sources){
    const take=Math.min(left,available(source));
    if(take>0){slices.push(slice(source,take));left-=take;}
    if(left===0)break;
  }
  return {slices,left};
}

/** The result is attribution for ONE cash/ledger debit, never new money movements.
 * A residual source/balance mismatch still permits the existing expense but
 * records the covered portion as unknown instead of stealing a known source.
 * The writer must persist immutable evidence and surface reconciliation before
 * certifying any cost-center report. A future salary percentage is NOT enforced.
 */
export function planUnifiedEmployeeExpense(input:{
  scope:EmployeeExpenseScope;amountMinor:number;balanceBeforeMinor:number;sources:ReadonlyArray<ExpenseSourceSlice>;
}):UnifiedExpensePlan{
  const scope=validScope(input.scope);
  const amount=positive(input.amountMinor),before=minor(input.balanceBeforeMinor,true);
  const after=minor(before-amount,true);
  const sources=validateAndOrder(scope,input.sources);
  const totalAvailable=sum(sources.map(available));
  const historicalCreditDeficit=sum(sources.map(s=>s.creditAdjustmentDeficitMinor??0));
  const positiveBalance=Math.max(0,before);
  // Exact later credits can pay prior debt; only the still-unreconciled
  // deficit affects current source attribution, not every historical reduction.
  const creditDeficit=Math.min(historicalCreditDeficit,sum([Math.max(0,totalAvailable-positiveBalance),Math.max(0,-before)]));
  const covered=Math.min(amount,positiveBalance);
  const debt=amount-covered;
  if(totalAvailable!==positiveBalance||creditDeficit>0){
    const slices:ExpenseAllocationSlice[]=[];
    if(covered>0)slices.push(unattributed('unverified-balance',covered));
    if(debt>0)slices.push(unattributed('uncovered-debt',debt));
    return {status:'balance-reconciliation-required',balanceBeforeMinor:before,balanceAfterMinor:after,slices,
      ordinaryPayrollAvailableBeforeMinor:null,ordinaryPayrollConsumedMinor:null,ordinaryPayrollRemainingMinor:null,
      ...(creditDeficit>0?{unreconciledCreditDebtMinor:creditDeficit}:{})};
  }
  const {slices,left}=allocateKnown(covered,sources);
  if(left!==0)throw Error('Expense allocation does not conserve');
  const ordinaryPayrollAvailableBeforeMinor=sum(sources.filter(s=>priorities[s.kind]===5).map(available));
  const ordinaryPayrollConsumedMinor=sum(slices.filter(s=>s.kind in priorities&&priorities[s.kind as ExpenseSourceKind]===5).map(s=>s.amountMinor));
  if(debt>0)slices.push(unattributed('uncovered-debt',debt));
  if(sum(slices.map(s=>s.amountMinor))!==amount)throw Error('Expense allocation does not conserve');
  return {status:slices.some(s=>s.costCenter==='unknown')?'cost-center-review':'allocated',balanceBeforeMinor:before,balanceAfterMinor:after,
    slices,ordinaryPayrollAvailableBeforeMinor,ordinaryPayrollConsumedMinor,
    ordinaryPayrollRemainingMinor:ordinaryPayrollAvailableBeforeMinor-ordinaryPayrollConsumedMinor};
}

/** A new independently verified payroll deduction consumes tier 5 only, never
 * product, carryover, funding or tips. The debit itself already exists in the
 * unified ledger; these are cost-center evidence, not another debit.
 * Caller must prove exact deduction ref/kind/branch/month and not apply twice.
 */
export function planVerifiedPayrollDeduction(input:{
  scope:EmployeeExpenseScope;deductionEntryId:number;amountMinor:number;
  classification:'verified-payroll'|'unclassified';sources:ReadonlyArray<ExpenseSourceSlice>;
}){
  const scope=validScope(input.scope);positive(input.deductionEntryId);const amount=positive(input.amountMinor);
  const sources=validateAndOrder(scope,input.sources);
  if(input.classification==='unclassified')return {status:'unclassified' as const,slices:[] as ExpenseAllocationSlice[],uncoveredPayrollDeductionMinor:amount};
  if(input.classification!=='verified-payroll')throw Error('Invalid deduction classification');
  const {slices,left}=allocateKnown(amount,sources.filter(s=>priorities[s.kind]===5));
  return {status:'allocated' as const,slices,uncoveredPayrollDeductionMinor:left};
}

export type UnifiedExpenseIntent={
  scope:EmployeeExpenseScope;requestId:string;amountMinor:number;paymentMethodId:number;categoryId:number;
  businessDayId:number;shiftMoveId:number;notes:string|null;
};
/** Server canonicalizes the validated original command, stores this with its
 * immutable receipt (or SHA-256 of it), and compares on replay. Current
 * balance/source availability is deliberately not part of the intent. */
export function canonicalUnifiedExpenseIntent(input:UnifiedExpenseIntent):string{
  const scope=validScope(input.scope);
  if(!uuid(input.requestId)||!(typeof input.notes==='string'||input.notes===null))throw Error('Invalid request identity');
  return JSON.stringify(['employee-expense-waterfall-v1',scope.tenantId,scope.employeeId,scope.branchId,scope.payrollMonth,
    input.requestId.toLowerCase(),positive(input.amountMinor),positive(input.paymentMethodId),positive(input.categoryId),
    positive(input.businessDayId),positive(input.shiftMoveId),input.notes]);
}
export function assertUnifiedExpenseReplay(input:UnifiedExpenseIntent,stored:{fingerprint:string;cashMoveId:number;ledgerDebitId:number;allocationEventId:number}){
  if(stored.fingerprint!==canonicalUnifiedExpenseIntent(input))throw Error('Conflicting employee expense replay');
  positive(stored.cashMoveId);positive(stored.ledgerDebitId);positive(stored.allocationEventId);
  return stored;
}
