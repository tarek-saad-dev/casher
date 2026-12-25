/**
 * Owner rule (Tarek 2026-12-25): a customer who has not had a paid visit for 5 months counts as a
 * new customer for a referral code. Everything else about referrals stays: one referral per
 * person ever, no self referral, the referrer needs a paid visit, same-phone and tree limits.
 */
export const REFERRAL_NEW_AFTER_MONTHS = 5;

/** The cut-off: paid visits on or after this moment make a customer "not new". */
export function lapsedCutoff(asOf: Date, months = REFERRAL_NEW_AFTER_MONTHS): Date {
  const d = new Date(asOf.getTime());
  d.setMonth(d.getMonth() - months);
  return d;
}

/** New for referrals: never paid, or no paid visit since the cut-off. */
export function countsAsNewInvitee(paidInvoiceCount: number, paidSinceCutoff: number): boolean {
  return paidInvoiceCount === 0 || paidSinceCutoff === 0;
}
