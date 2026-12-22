import { describe, it, expect } from 'vitest';
import {
  calculateMonthlyFinancialEquations,
  calculatePartnerProfitShares,
  calculatePartnersManagementFee,
  PARTNERS_MANAGEMENT_FEE_PERCENT,
  getPartnersManagementFeePercent,
} from '@/lib/reports/monthlyFinancialEquations';
import { PARTNERS } from '@/lib/types/monthly-report';

describe('calculatePartnerProfitShares', () => {
  it('distributes profit by partner percentages', () => {
    // Phase 1E: production paths resolve real shares via getEffectiveBranchPartnerShares;
    // this legacy test explicitly passes the deprecated PARTNERS constant as fixture data.
    const shares = calculatePartnerProfitShares(100000, PARTNERS);
    expect(shares).toHaveLength(3);
    expect(shares[0].name).toBe('زياد');
    expect(shares[0].profitShare).toBeCloseTo(36666.66666666667, 2);
    expect(shares[1].profitShare).toBeCloseTo(31666.66666666667, 2);
    expect(shares[2].profitShare).toBeCloseTo(31666.66666666667, 2);
  });

  it('keeps partner shares within 0.01 of distributable amount', () => {
    const amount = 67101.55;
    const shares = calculatePartnerProfitShares(amount, PARTNERS);
    const total = shares.reduce((sum, partner) => sum + partner.profitShare, 0);
    expect(Math.abs(total - amount)).toBeLessThanOrEqual(0.01);
  });

  it('throws when no partner shares are provided', () => {
    expect(() => calculatePartnerProfitShares(100000, [])).toThrow(
      'partner shares must be provided',
    );
  });
});

describe('calculatePartnersManagementFee', () => {
  it('deducts 5% from positive totals', () => {
    expect(PARTNERS_MANAGEMENT_FEE_PERCENT).toBe(5);
    expect(calculatePartnersManagementFee(100000)).toEqual({
      feePercent: 5,
      feeAmount: 5000,
      afterFee: 95000,
    });
  });

  it('skips fee on zero or loss', () => {
    expect(calculatePartnersManagementFee(0)).toEqual({
      feePercent: 0,
      feeAmount: 0,
      afterFee: 0,
    });
    expect(calculatePartnersManagementFee(-15000)).toEqual({
      feePercent: 0,
      feeAmount: 0,
      afterFee: -15000,
    });
  });
});

describe('calculateMonthlyFinancialEquations', () => {
  it('uses treasury net profit for monthly mode without management fee', () => {
    const result = calculateMonthlyFinancialEquations({
      year: 2026,
      month: 6,
      baseAmount: 120000,
      mode: 'monthly',
      partners: PARTNERS,
    });

    expect(result.managementFeeAmount).toBe(0);
    expect(result.finalDistributableAmount).toBe(120000);
    expect(result.partnerShares[0].profitShare).toBeCloseTo(44000, 0);
    expect(Math.abs(result.totalPartnerShares - 120000)).toBeLessThanOrEqual(0.01);
  });

  it('deducts 5% management fee in partners mode before distribution', () => {
    const operatingNet = 100000;
    const result = calculateMonthlyFinancialEquations({
      year: 2026,
      month: 6,
      baseAmount: operatingNet,
      mode: 'partners',
      partners: PARTNERS,
      baseAmountAlreadyNetOfEmployees: true,
      baseAmountAlreadyNetOfOperatingExpenses: true,
    });

    expect(result.baseAmount).toBe(operatingNet);
    expect(result.managementFeePercent).toBe(5);
    expect(result.managementFeeAmount).toBe(5000);
    expect(result.finalDistributableAmount).toBe(95000);
    expect(Math.abs(result.totalPartnerShares - 95000)).toBeLessThanOrEqual(0.01);
  });

  it('deducts the fee the caller resolved instead of the built-in rule', () => {
    const result = calculateMonthlyFinancialEquations({
      year: 2026,
      month: 6,
      baseAmount: 100000,
      mode: 'partners',
      partners: PARTNERS,
      managementFeePercent: 7.5,
    });

    expect(result.managementFeePercent).toBe(7.5);
    expect(result.managementFeeAmount).toBe(7500);
    expect(result.finalDistributableAmount).toBe(92500);
  });

  it('handles negative operating months as loss without management fee', () => {
    const result = calculateMonthlyFinancialEquations({
      year: 2026,
      month: 6,
      baseAmount: -15000,
      mode: 'partners',
      partners: PARTNERS,
      baseAmountAlreadyNetOfEmployees: true,
      baseAmountAlreadyNetOfOperatingExpenses: true,
    });

    expect(result.isLoss).toBe(true);
    expect(result.managementFeeAmount).toBe(0);
    expect(result.finalDistributableAmount).toBe(-15000);
    expect(result.partnerShares.every((partner) => partner.profitShare < 0)).toBe(true);
    expect(PARTNERS.reduce((sum, partner) => sum + partner.percentage, 0)).toBeCloseTo(100, 4);
  });
});

describe('effective-dated partners management fee', () => {
  it.each([
    [2025, 12, 5],
    [2026, 11, 5],
    [2026, 12, 10],
    [2027, 1, 10],
    [2027, 12, 10],
  ])('applies the report period %i-%i at %i%% before distribution', (year, month, percent) => {
    expect(getPartnersManagementFeePercent(year, month)).toBe(percent);
    const result = calculateMonthlyFinancialEquations({
      year, month, baseAmount: 100000, mode: 'partners', partners: PARTNERS,
    });
    expect(result.managementFeePercent).toBe(percent);
    expect(result.managementFeeAmount).toBe(1000 * percent);
    expect(result.finalDistributableAmount).toBe(100000 - 1000 * percent);
    expect(result.totalPartnerShares).toBeCloseTo(result.finalDistributableAmount, 2);
  });

  it.each([0, -15000])('does not deduct a fee from December 2026 base %i', (baseAmount) => {
    const result = calculateMonthlyFinancialEquations({
      year: 2026, month: 12, baseAmount, mode: 'partners', partners: PARTNERS,
    });
    expect(result.managementFeePercent).toBe(0);
    expect(result.managementFeeAmount).toBe(0);
    expect(result.finalDistributableAmount).toBe(baseAmount);
  });

  it('does not change monthly-mode distribution after the cutoff', () => {
    const result = calculateMonthlyFinancialEquations({
      year: 2026, month: 12, baseAmount: 100000, mode: 'monthly', partners: PARTNERS,
    });
    expect(result.managementFeePercent).toBe(0);
    expect(result.managementFeeAmount).toBe(0);
    expect(result.finalDistributableAmount).toBe(100000);
  });

  it('rounds the new fee to currency precision', () => {
    const result = calculateMonthlyFinancialEquations({
      year: 2026, month: 12, baseAmount: 1234.56, mode: 'partners', partners: PARTNERS,
    });
    expect(result.managementFeeAmount).toBe(123.46);
    expect(result.finalDistributableAmount).toBe(1111.10);
  });
});
