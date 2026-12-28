import 'server-only';
import { getPool, sql } from '@/lib/db';
import { buildSaleReceiptCoinsText, type SaleCoinsSummary } from './saleReceiptCoinsText';
import { readEffectiveWhatsAppControls } from './whatsappControls';

/** Server flag (emergency stop): CUT_CLUB_RECEIPT_COINS_ENABLED=true (cut-club-receipt-coins.yml). The admin switch is in /admin/cut-club/whatsapp. */
export function cutClubReceiptCoinsEnabled(): boolean {
  return process.env.CUT_CLUB_RECEIPT_COINS_ENABLED === 'true';
}

/**
 * Coins this invoice really earned, read from the ledger rows sp_Loyalty_EarnPointsFromSale wrote,
 * plus the customer's balance now. Call only after the earn procedure has finished.
 */
export async function readSaleCoinsSummary(
  invID: number,
  invType: string,
  clientId: number,
): Promise<SaleCoinsSummary | null> {
  const db = await getPool();
  const r = await db
    .request()
    .input('rcInvID', sql.Int, invID)
    .input('rcInvType', sql.NVarChar(20), invType)
    .input('rcClientId', sql.Int, clientId)
    .query<{ Earned: number | null; PointsBalance: number | null }>(`
      SELECT TOP (2)
        (SELECT ISNULL(SUM(l.PointsDelta), 0)
           FROM dbo.TblLoyaltyPointLedger l
          WHERE l.ClientID = @rcClientId
            AND l.SourceInvID = @rcInvID
            AND l.SourceInvType = @rcInvType
            AND l.MovementType = 'EARN_SALE') AS Earned,
        cl.PointsBalance
      FROM dbo.TblClient c
      LEFT JOIN dbo.TblClientLoyalty cl ON cl.ClientID = c.ClientID AND cl.IsActive = 1
      WHERE c.ClientID = @rcClientId
    `);
  // One active wallet only; anything else is not trusted for a customer-facing number.
  if (r.recordset.length !== 1) return null;
  const row = r.recordset[0];
  return { coinsEarned: Number(row.Earned ?? 0), balance: row.PointsBalance == null ? null : Number(row.PointsBalance) };
}

/** The coins line for the receipt, or undefined when off, nothing earned, or unreadable. Never throws. */
export async function saleReceiptCoinsLine(invID: number, invType: string, clientId: number): Promise<string | undefined> {
  if (!(await readEffectiveWhatsAppControls()).receiptCoins) return undefined;
  try {
    return buildSaleReceiptCoinsText(await readSaleCoinsSummary(invID, invType, clientId)) ?? undefined;
  } catch (err) {
    console.log(`[pos-api]   ⚠️ CUT CLUB receipt coins skipped: ${err instanceof Error ? err.message : err}`);
    return undefined;
  }
}
