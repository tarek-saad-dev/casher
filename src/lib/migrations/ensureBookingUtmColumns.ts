import type { ConnectionPool } from 'mssql';

let columnsReady: boolean | null = null;

const UTM_COLUMNS = [
  { name: 'UtmSource', length: 120 },
  { name: 'UtmMedium', length: 120 },
  { name: 'UtmCampaign', length: 120 },
  { name: 'UtmContent', length: 120 },
] as const;

async function bookingsHasUtmColumns(db: ConnectionPool): Promise<boolean> {
  const result = await db.request().query(`
    SELECT COUNT(*) AS cnt
    FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = 'dbo'
      AND TABLE_NAME = 'Bookings'
      AND COLUMN_NAME IN ('UtmSource','UtmMedium','UtmCampaign','UtmContent')
  `);
  return (result.recordset[0]?.cnt ?? 0) === UTM_COLUMNS.length;
}

/**
 * Idempotent — adds the four utm columns to dbo.Bookings so a booking keeps the
 * source it came from (Google Business Profile links carry gbp_gleem / gbp_camp_caesar).
 * All nullable: bookings that arrive without utm parameters are unaffected.
 */
export async function ensureBookingUtmColumns(db: ConnectionPool): Promise<boolean> {
  if (columnsReady === true) return true;
  if (columnsReady === false) return false;

  for (const column of UTM_COLUMNS) {
    try {
      await db.request().query(`
        IF COL_LENGTH(N'dbo.Bookings', N'${column.name}') IS NULL
        BEGIN
          ALTER TABLE dbo.Bookings
          ADD ${column.name} NVARCHAR(${column.length}) NULL;
        END;
      `);
    } catch (err) {
      console.warn(`[ensureBookingUtmColumns] ALTER TABLE ${column.name} failed:`, err);
    }
  }

  try {
    columnsReady = await bookingsHasUtmColumns(db);
    if (!columnsReady) {
      console.warn('[ensureBookingUtmColumns] utm columns still missing');
    }
    return columnsReady;
  } catch (err) {
    console.warn('[ensureBookingUtmColumns] column check failed:', err);
    columnsReady = false;
    return false;
  }
}

/** Trims an inbound utm value; anything longer than the column is cut, not rejected. */
export function normalizeUtmValue(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().slice(0, 120);
  return trimmed.length > 0 ? trimmed : null;
}

export type BookingUtmValues = {
  source: string | null;
  medium: string | null;
  campaign: string | null;
  content: string | null;
};

/** Reads and validates the utm block a public booking request may carry. */
export function parseBookingUtm(raw: unknown): BookingUtmValues | null {
  if (!raw || typeof raw !== 'object') return null;
  const source = normalizeUtmValue((raw as Record<string, unknown>).source);
  const medium = normalizeUtmValue((raw as Record<string, unknown>).medium);
  const campaign = normalizeUtmValue((raw as Record<string, unknown>).campaign);
  const content = normalizeUtmValue((raw as Record<string, unknown>).content);
  if (!source && !medium && !campaign && !content) return null;
  return { source, medium, campaign, content };
}
