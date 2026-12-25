/**
 * Read-only view of a legacy client's old CUT CLUB points for the member review screen.
 *
 * Tarek's rule (2026-12-25): points added more than 90 days ago expire (he first said 80, then 90). Nothing in Casher
 * expires points today, so this module only SHOWS the split; it never changes a balance.
 * Spending is assumed to use the oldest points first, so the points still valid are the
 * ones earned inside the window, capped at the current balance.
 */
export const POINTS_EXPIRY_DAYS = 90;

export type PointsSplit = { balance: number; valid: number; expiring: number };

const round2 = (n: number) => Math.round(n * 100) / 100;

export function splitPointsByAge(balance: number | null | undefined, earnedInWindow: number | null | undefined): PointsSplit {
  const b = Number.isFinite(balance as number) ? Math.max(0, Number(balance)) : 0;
  const recent = Number.isFinite(earnedInWindow as number) ? Math.max(0, Number(earnedInWindow)) : 0;
  const valid = Math.min(b, recent);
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
