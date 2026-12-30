/**
 * Draft read-only projection gate. Amounts are exact minor units from a
 * tenant/employee/branch/payroll-period scoped ledger and separately verified
 * movement allocations, never labels, cash amounts alone or caller guesses.
 *
 * Do not wire to published partner P&L until the allocation policy, evidence
 * readers, review UX and per-period reconciliation are complete.
 */
export type PartnerProductAttributionInput = {
  month:string;
  salaryMinor:number;
  unifiedTargetMinor:number;
  ordinaryTargetMinor:number;
  productTargetNetMinor:number;
  withdrawalMinor:number;
  provenProductWithdrawalMinor:number;
  provenOrdinaryWithdrawalMinor:number;
  settlementMovementMinor:number;
  provenProductSettlementMinor:number;
  provenOrdinarySettlementMinor:number;
  /** 'none-proven' requires affirmative proof no product obligation can enter
   * this period via current earnings, prior-month carryover or another branch. */
  productExposure:'none-proven'|'present-or-possible'|'unknown';
};
export type PartnerProductAttributionResult = {state:'historical-preserved'} | {
  state:'ready'|'requires-cost-center-proof';
  /** Accrual component only; never a distributable profit or cash expense. */
  ordinaryAccruedMinor:number;
  combinedAccruedMinor:number;
  productTargetNetMinor:number;
  unattributedWithdrawalMinor:number;
  unattributedSettlementMinor:number;
};

function exactMinor(value:number,allowNegative=false):number {
  if(!Number.isSafeInteger(value)||(!allowNegative&&value<0))throw Error('Invalid exact currency evidence');
  return value;
}
function exactResidual(total:number,product:number,ordinary:number):number {
  return exactMinor(exactMinor(total)-exactMinor(exactMinor(product)+exactMinor(ordinary)));
}

export function inspectPartnerProductAttribution(input:PartnerProductAttributionInput):PartnerProductAttributionResult {
  if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(input.month))throw Error('Invalid payroll month');
  if(input.month<'2026-12')return {state:'historical-preserved'};

  const salary=exactMinor(input.salaryMinor);
  const ordinary=exactMinor(input.ordinaryTargetMinor);
  const product=exactMinor(input.productTargetNetMinor,true);
  const unified=exactMinor(input.unifiedTargetMinor,true);
  if(exactMinor(ordinary+product,true)!==unified)throw Error('Unified target does not reconcile to components');
  const ordinaryAccruedMinor=exactMinor(salary+ordinary);
  const combinedAccruedMinor=exactMinor(salary+unified,true);
  let unattributedWithdrawalMinor=exactResidual(input.withdrawalMinor,input.provenProductWithdrawalMinor,input.provenOrdinaryWithdrawalMinor);
  let unattributedSettlementMinor=exactResidual(input.settlementMovementMinor,input.provenProductSettlementMinor,input.provenOrdinarySettlementMinor);

  switch(input.productExposure){
    case 'none-proven':
      if(product!==0||input.provenProductWithdrawalMinor!==0||input.provenProductSettlementMinor!==0)
        throw Error('Contradictory evidence: no product exposure');
      // Proven absence, not simply no product earning this month.
      unattributedWithdrawalMinor=0;
      unattributedSettlementMinor=0;
      break;
    case 'present-or-possible':
    case 'unknown':
      break;
    default: throw Error('Missing product exposure evidence');
  }

  return {
    state:unattributedWithdrawalMinor===0&&unattributedSettlementMinor===0?'ready':'requires-cost-center-proof',
    ordinaryAccruedMinor,combinedAccruedMinor,productTargetNetMinor:product,
    unattributedWithdrawalMinor,unattributedSettlementMinor,
  };
}
