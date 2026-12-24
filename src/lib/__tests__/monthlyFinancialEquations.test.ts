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
    // Each share is already a rounded currency amount and the sum is exact.
    expect(shares.map((share) => share.profitShare)).toEqual([36666.66, 31666.67, 31666.67]);
    expect(shares.reduce((sum, share) => sum + Math.round(share.profitShare * 100), 0)).toBe(10000000);
  });

  it('keeps partner shares at exactly the distributable cents', () => {
    const amount = 67101.55;
    const shares = calculatePartnerProfitShares(amount, PARTNERS);
    const total = shares.reduce((sum, partner) => sum + Math.round(partner.profitShare * 100), 0);
    expect(total).toBe(Math.round(amount * 100));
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

describe('integer-cent partner distribution', () => {
  // SQL effective partner list is ordered by PartnerCode; equal remainders
  // assign the residual cent to the first in that stable order.
  const gleem = [
    { name: 'Partner A', percentage: 31.666667 },
    { name: 'Partner B', percentage: 31.666667 },
    { name: 'Partner C', percentage: 36.666666 },
  ];
  const cents = (amount: number) => Math.round(amount * 100);
  it('reconciles the observed Gleem one-cent discrepancy without altering partner weights',()=>{
    const result=calculateMonthlyFinancialEquations({year:2026,month:12,baseAmount:33419.73,mode:'partners',partners:gleem});
    expect(result.managementFeePercent).toBe(10);
    expect(result.managementFeeAmount).toBe(3341.97);
    expect(result.finalDistributableAmount).toBe(30077.76);
    expect(result.partnerShares.map(p=>p.percentage)).toEqual(gleem.map(p=>p.percentage));
    expect(result.partnerShares.map(p=>p.profitShare)).toEqual([9524.63,9524.62,11028.51]);
    expect(result.partnerShares.reduce((sum,p)=>sum+cents(p.profitShare),0)).toBe(3007776);
    expect(result.totalPartnerShares).toBe(result.finalDistributableAmount);
    expect(result.roundingDifference).toBe(0);
  });
  it('uses the same cent allocation for another controlled or live headline without changing operating base',()=>{
    const result=calculateMonthlyFinancialEquations({year:2026,month:12,baseAmount:27078.67,mode:'partners',partners:gleem});
    expect(result.baseAmount).toBe(27078.67);
    expect(result.managementFeeAmount).toBe(2707.87);
    expect(result.finalDistributableAmount).toBe(24370.80);
    expect(result.partnerShares.reduce((sum,p)=>sum+cents(p.profitShare),0)).toBe(2437080);
    expect(result.roundingDifference).toBe(0);
  });
  it('allocates a one-cent tie once in stable order, with symmetric negative losses and zero',()=>{
    const equal=[{name:'A',percentage:33.333333},{name:'B',percentage:33.333333},{name:'C',percentage:33.333334}];
    expect(calculatePartnerProfitShares(0.01,equal).map(p=>p.profitShare)).toEqual([0,0,0.01]);
    const exactTie=[{name:'A',percentage:50},{name:'B',percentage:50}];
    expect(calculatePartnerProfitShares(0.01,exactTie).map(p=>p.profitShare)).toEqual([0.01,0]);
    expect(calculatePartnerProfitShares(-0.01,exactTie).map(p=>p.profitShare)).toEqual([-0.01,0]);
    expect(calculatePartnerProfitShares(0,gleem).map(p=>p.profitShare)).toEqual([0,0,0]);
    expect(calculatePartnerProfitShares(-30077.76,gleem).map(p=>p.profitShare)).toEqual([-9524.63,-9524.62,-11028.51]);
  });
  it('reconciles accepted six-decimal stored percentages whose sum is 100 within existing tolerance',()=>{
    const partners=[{name:'A',percentage:33.333333},{name:'B',percentage:33.333333},{name:'C',percentage:33.333333}];
    const shares=calculatePartnerProfitShares(123456.78,partners);
    expect(shares.map(p=>p.percentage)).toEqual(partners.map(p=>p.percentage));
    expect(shares.reduce((sum,p)=>sum+cents(p.profitShare),0)).toBe(12345678);
  });
  it('rejects invalid percentages rather than forcing invalid configuration to 100',()=>{
    for(const partners of [
      [{name:'A',percentage:90}],
      [{name:'A',percentage:-1},{name:'B',percentage:101}],
      [{name:'A',percentage:NaN}],
    ]) expect(()=>calculatePartnerProfitShares(100,partners)).toThrow('partner percentages');
  });
});
