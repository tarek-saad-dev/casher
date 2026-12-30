/** Exact CUT branch decision; separate from the generic fee editing API. */
export const CAMP_FEE_EFFECTIVE_FROM = '2026-12-01';
export const CAMP_FEE_NOTE = 'Owner-approved: Camp Caesar management fee 0% from December 2026';
export const CAMP_FEE_CONFIRMATION = 'CAMP_CAESAR_ZERO_FEE_FROM_2026_12';
export type FeePeriod = {branchId:number|null;feePercent:number;effectiveFrom:string;effectiveTo:string|null;notes:string|null};
export function campFeePhase(periods: readonly FeePeriod[]): 'preview'|'applied'|'conflict' {
  if(periods.length===0) return 'preview';
  const p=periods[0];
  return periods.length===1 && p!==undefined && p.branchId===3 && p.feePercent===0 &&
    p.effectiveFrom===CAMP_FEE_EFFECTIVE_FROM && p.effectiveTo===null && p.notes===CAMP_FEE_NOTE ? 'applied' : 'conflict';
}
