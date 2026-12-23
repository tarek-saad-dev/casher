import { roundMoney } from '@/lib/reportMonthUtils';
import type { Partner, PartnerProfitShare } from '@/lib/types/monthly-report';

export type MonthlyFinancialEquationsMode = 'monthly' | 'partners';

/** Management fee taken from partners-report total before partner distribution. */
export const PARTNERS_MANAGEMENT_FEE_PERCENT = 5;

/** Use the report period, never the current date, to preserve historical settlements. */
export function getPartnersManagementFeePercent(year: number, month: number): number {
  return year * 12 + month >= 2026 * 12 + 12 ? 10 : PARTNERS_MANAGEMENT_FEE_PERCENT;
}

export interface MonthlyFinancialEquationsInput {
  year: number;
  month: number;
  baseAmount: number;
  mode: MonthlyFinancialEquationsMode;
  /**
   * Phase 1E: branch-scoped partner shares (from getEffectiveBranchPartnerShares).
   * Required — production report paths must resolve real shares per branch;
   * the legacy hardcoded PARTNERS constant is no longer used as a default.
   */
  partners: readonly Partner[];
  baseAmountAlreadyNetOfEmployees?: boolean;
  baseAmountAlreadyNetOfOperatingExpenses?: boolean;
  /**
   * The fee to deduct, when the caller resolved it from the effective-dated store. Absent, the
   * built-in rule answers, which is what every caller did before the fee had a table.
   */
  managementFeePercent?: number;
}

export interface MonthlyFinancialEquationsResult {
  year: number;
  month: number;
  mode: MonthlyFinancialEquationsMode;
  /** Amount before management fee (operating / clean net). */
  baseAmount: number;
  /** Percent applied in partners mode (0 in monthly mode or on loss). */
  managementFeePercent: number;
  /** Absolute management fee deducted before partner split. */
  managementFeeAmount: number;
  /** Amount distributed to partners after management fee. */
  finalDistributableAmount: number;
  partnerShares: PartnerProfitShare[];
  totalPartnerShares: number;
  roundingDifference: number;
  isLoss: boolean;
}

export function calculatePartnerProfitShares(
  distributableAmount: number,
  partners: readonly Partner[]
): PartnerProfitShare[] {
  if (!partners || partners.length === 0) {
    throw new Error('partner shares must be provided');
  }
  // The effective branch configuration is DECIMAL(9,6), ordered by PartnerCode.
  // Mirror its existing 100% tolerance: normalize only a valid rounding residual,
  // never a missing or invalid percentage configuration.
  const rawTotal = partners.reduce((sum, partner) => sum + partner.percentage, 0);
  if (
    !Number.isFinite(rawTotal) ||
    partners.some((partner) => !Number.isFinite(partner.percentage) ||
      partner.percentage <= 0 || partner.percentage > 100) ||
    Math.abs(rawTotal - 100) > 0.0001
  ) {
    throw new Error('partner percentages must be positive and total 100%');
  }
  const weights = partners.map((partner) => BigInt(Math.round(partner.percentage * 1_000_000)));
  const zero = BigInt(0);
  const one = BigInt(1);
  if (weights.some((weight) => weight <= zero)) {
    throw new Error('partner percentages must be positive at configured precision');
  }
  const denominator = weights.reduce((sum, weight) => sum + weight, zero);
  const base = Number.isFinite(distributableAmount) ? distributableAmount : 0;
  // Same headline rounding convention as roundMoney; all allocation is then exact cents.
  const signedTotal = Math.round(base * 100);
  if (!Number.isSafeInteger(signedTotal)) throw new Error('distributable amount exceeds safe currency precision');
  const total = BigInt(Math.abs(signedTotal));
  const rows = weights.map((weight, index) => {
    const numerator = total * weight;
    return { index, cents: numerator / denominator, remainder: numerator % denominator };
  });
  const residual = Number(total - rows.reduce((sum, row) => sum + row.cents, zero));
  // Largest fractional remainder gets the next cent. Equal remainders keep the
  // original partner-code order (effective shares are selected ORDER BY PartnerCode).
  const ranked = [...rows].sort((a, b) =>
    a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1
  );
  for (let index = 0; index < residual; index++) ranked[index].cents += one;
  const sign = signedTotal < 0 ? -1 : 1;
  return rows.map((row) => {
    const cents = row.cents === zero ? 0 : sign * Number(row.cents);
    const profitShare = cents / 100;
    if (Math.round(profitShare * 100) !== cents) throw new Error('partner share exceeds safe currency precision');
    return { ...partners[row.index], profitShare };
  });
}

export function calculatePartnersManagementFee(
  baseAmount: number,
  feePercent: number = PARTNERS_MANAGEMENT_FEE_PERCENT
): { feePercent: number; feeAmount: number; afterFee: number } {
  const base = Number.isFinite(baseAmount) ? baseAmount : 0;
  // Fee only on positive totals — losses are distributed in full.
  if (base <= 0 || feePercent <= 0) {
    return { feePercent: 0, feeAmount: 0, afterFee: roundMoney(base) };
  }
  const feeAmount = roundMoney((base * feePercent) / 100);
  const afterFee = roundMoney(base - feeAmount);
  return { feePercent, feeAmount, afterFee };
}

export function calculateMonthlyFinancialEquations(
  input: MonthlyFinancialEquationsInput
): MonthlyFinancialEquationsResult {
  const baseAmount = roundMoney(Number.isFinite(input.baseAmount) ? input.baseAmount : 0);

  const fee =
    input.mode === 'partners'
      ? calculatePartnersManagementFee(
          baseAmount,
          input.managementFeePercent ?? getPartnersManagementFeePercent(input.year, input.month),
        )
      : { feePercent: 0, feeAmount: 0, afterFee: baseAmount };

  const finalDistributableAmount = fee.afterFee;
  const partnerShares = calculatePartnerProfitShares(finalDistributableAmount, input.partners);
  const totalPartnerShares = partnerShares.reduce(
    (sum, partner) => sum + Math.round(partner.profitShare * 100), 0,
  ) / 100;

  return {
    year: input.year,
    month: input.month,
    mode: input.mode,
    baseAmount,
    managementFeePercent: fee.feePercent,
    managementFeeAmount: fee.feeAmount,
    finalDistributableAmount,
    partnerShares,
    totalPartnerShares,
    roundingDifference: roundMoney(finalDistributableAmount - totalPartnerShares),
    isLoss: finalDistributableAmount < 0,
  };
}

export function formatPartnerPercentage(percentage: number): string {
  return `${percentage.toFixed(4)}%`;
}
