/**
 * CUT CLUB points expiry rule, shared by the nightly expiry job, its dry run and the admin screens.
 *
 * Tarek's rule (2026-12-25): points expire after 90 days (he first said 80, then 90).
 * Changed by Tarek 2026-12-30 05:07Z ("أطبّق الاتنين", with the steeper reward prices): the 90 days count from the
 * customer's last visit. While the customer keeps visiting within 90 days, the whole balance stays and keeps adding up.
 * A customer with no visit in 90 days keeps only points earned in the last 90 days (for example from a friend's
 * visit), so nobody loses a point the old rule would have kept.
 * Spending is assumed to use the oldest points first, so the points still valid are the
 * ones earned inside the window, capped at the current balance.
 */
export const POINTS_EXPIRY_DAYS = 90;

export type PointsSplit = { balance: number; valid: number; expiring: number };

const round2 = (n: number) => Math.round(n * 100) / 100;

export function splitPointsByAge(
  balance: number | null | undefined,
  earnedInWindow: number | null | undefined,
  visitedInWindow: boolean | number | null | undefined = false,
): PointsSplit {
  const b = Number.isFinite(balance as number) ? Math.max(0, Number(balance)) : 0;
  const recent = Number.isFinite(earnedInWindow as number) ? Math.max(0, Number(earnedInWindow)) : 0;
  const valid = visitedInWindow === true || visitedInWindow === 1 ? b : Math.min(b, recent);
  return { balance: round2(b), valid: round2(valid), expiring: round2(b - valid) };
}

/** Normalizes TblClient.Mobile the same way the member-link routes do (alias `c`). */
export const CLIENT_PHONE_SQL = `
  CROSS APPLY (SELECT REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
    LTRIM(RTRIM(c.Mobile)), ' ', ''), '-', ''), '+', ''), '(', ''), ')', '')
    AS MobileClean) cleaned
  CROSS APPLY (SELECT CASE
    WHEN LEN(cleaned.MobileClean)=11 AND cleaned.MobileClean LIKE '01[0125]%'
      THEN '2' + cleaned.MobileClean
    WHEN LEN(cleaned.MobileClean)=14 AND cleaned.MobileClean LIKE '00201[0125]%'
      THEN SUBSTRING(cleaned.MobileClean, 3, 12)
    ELSE cleaned.MobileClean END AS Phone
  ) normalized`;

/**
 * Points earned by client `c` inside the expiry window. Refunds that take earned points
 * back (reversal movements with a negative delta) reduce it. Columns: EarnedInWindow.
 */
export const EARNED_IN_WINDOW_SQL = `
  OUTER APPLY (
    SELECT
      ISNULL(SUM(CASE WHEN l.PointsDelta>0 AND l.MovementType NOT LIKE '%REVERS%' THEN l.PointsDelta ELSE 0 END),0)
      + ISNULL(SUM(CASE WHEN l.PointsDelta<0 AND l.MovementType LIKE '%REVERS%' THEN l.PointsDelta ELSE 0 END),0)
      AS EarnedInWindow
    FROM dbo.TblLoyaltyPointLedger l
    WHERE l.ClientID=c.ClientID AND l.CreatedAt>=DATEADD(DAY,-${POINTS_EXPIRY_DAYS},GETDATE())
  ) pts`;

/**
 * 1 when the customer of wallet `cl` (TblClientLoyalty) visited inside the expiry window: the wallet's
 * LastVisitDate, or a paid visit that earned points (EARN_SALE). Columns: VisitedInWindow.
 */
export function visitedInWindowSql(days: number = POINTS_EXPIRY_DAYS, wallet = 'cl'): string {
  if (!Number.isInteger(days) || days < 1) throw new Error('days must be a whole number');
  if (!/^[a-z]+$/i.test(wallet)) throw new Error('wallet alias must be letters');
  return `CASE WHEN ${wallet}.LastVisitDate>=DATEADD(DAY,-${days},GETDATE()) OR EXISTS(
      SELECT 1 FROM dbo.TblLoyaltyPointLedger lv
      WHERE lv.ClientID=${wallet}.ClientID AND lv.MovementType=N'EARN_SALE' AND lv.PointsDelta>0
        AND lv.CreatedAt>=DATEADD(DAY,-${days},GETDATE())) THEN 1 ELSE 0 END`;
}
