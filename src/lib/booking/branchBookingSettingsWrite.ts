import { getPool, sql } from '@/lib/db';
import { bookingSettingsValidationError } from './bookingSettingsValidation';

/**
 * The one place that writes [dbo].[QueueBookingSettings] for a branch.
 *
 * Two routes used to write this table with different column sets — /api/queue/settings and
 * /api/admin/booking-settings — so the same row could be saved from two screens with different rules
 * and different fields. Both now come through here, so a column has exactly one mapping and one set of
 * validation rules.
 */
export type BranchBookingSettingsInput = Record<string, unknown>;

/** Queue columns: prefix is 1-3 of A-Z/#, start number 0-100, default service length 5-240 minutes. */
export function queueSettingsValidationError(body: BranchBookingSettingsInput): string | null {
  const prefix = pick(body, 'queuePrefix', 'QueuePrefix');
  if (prefix !== undefined && !/^[A-Z#]{1,3}$/.test(String(prefix).toUpperCase())) {
    return 'بادئة رقم الطابور يجب أن تكون من 1 إلى 3 أحرف لاتينية أو #';
  }
  const start = pick(body, 'queueStartNumber', 'QueueStartNumber');
  if (
    start !== undefined &&
    (!Number.isInteger(start) || (start as number) < 0 || (start as number) > 100)
  ) {
    return 'رقم بداية الطابور يجب أن يكون عدداً صحيحاً بين 0 و 100';
  }
  const minutes = pick(body, 'defaultServiceMinutes', 'DefaultServiceMinutes');
  if (
    minutes !== undefined &&
    (!Number.isInteger(minutes) || (minutes as number) < 5 || (minutes as number) > 240)
  ) {
    return 'مدة الخدمة الافتراضية يجب أن تكون بين 5 و 240 دقيقة';
  }
  return null;
}

function pick(body: BranchBookingSettingsInput, ...keys: string[]): unknown {
  for (const key of keys) {
    if (body[key] !== undefined) return body[key];
  }
  return undefined;
}

/** Applies whatever recognised fields are present. Returns the column names written. */
export async function updateBranchBookingSettings(
  db: Awaited<ReturnType<typeof getPool>>,
  branchId: number,
  body: BranchBookingSettingsInput,
): Promise<string[]> {
  const updates: string[] = [];
  const req = db.request().input('branchId', sql.Int, branchId);

  const text = (
    column: string,
    param: string,
    keys: string[],
    length: number,
  ) => {
    const value = pick(body, ...keys);
    if (value === undefined) return;
    updates.push(`${column} = @${param}`);
    req.input(param, sql.NVarChar(length), String(value).slice(0, length));
  };

  const int = (column: string, param: string, keys: string[]) => {
    const value = pick(body, ...keys);
    if (value === undefined) return;
    updates.push(`${column} = @${param}`);
    req.input(param, sql.Int, Number(value));
  };

  const bit = (column: string, param: string, keys: string[]) => {
    const value = pick(body, ...keys);
    if (value === undefined) return;
    updates.push(`${column} = @${param}`);
    req.input(param, sql.Bit, value ? 1 : 0);
  };

  text('SalonName', 'salonName', ['salonName'], 200);
  text('Timezone', 'timezone', ['timezone'], 100);
  text('Currency', 'currency', ['currency'], 10);
  bit('BookingEnabled', 'bookingEnabled', ['bookingEnabled']);
  bit('AllowSpecificBarber', 'allowSpecificBarber', ['allowSpecificBarber']);
  bit('AllowNearestBarber', 'allowNearestBarber', ['allowNearestBarber']);
  text('DefaultMode', 'defaultMode', ['defaultMode'], 20);
  int('SlotIntervalMinutes', 'slotIntervalMinutes', ['slotIntervalMinutes']);
  int('MinNoticeMinutes', 'minNoticeMinutes', ['minNoticeMinutes']);
  int('MaxBookingDaysAhead', 'maxBookingDaysAhead', ['maxBookingDaysAhead']);
  int('DefaultServiceDurationMinutes', 'defaultServiceDurationMinutes', [
    'defaultServiceDurationMinutes',
  ]);

  const prefix = pick(body, 'queuePrefix', 'QueuePrefix');
  if (prefix !== undefined) {
    updates.push('QueuePrefix = @queuePrefix');
    req.input('queuePrefix', sql.NVarChar(3), String(prefix).toUpperCase().slice(0, 3));
  }
  int('QueueStartNumber', 'queueStartNumber', ['queueStartNumber', 'QueueStartNumber']);
  int('DefaultServiceMinutes', 'defaultServiceMinutes', [
    'defaultServiceMinutes',
    'DefaultServiceMinutes',
  ]);

  if (updates.length === 0) return [];

  updates.push('UpdatedAt = GETDATE()');
  await req.query(`
    UPDATE [dbo].[QueueBookingSettings]
    SET ${updates.join(', ')}
    WHERE BranchID = @branchId
  `);

  return updates;
}

/** Validation for the whole body, booking fields first, then queue fields. */
export function branchBookingSettingsValidationError(
  body: BranchBookingSettingsInput,
): string | null {
  return (
    bookingSettingsValidationError({
      defaultMode: pick(body, 'defaultMode'),
      slotIntervalMinutes: pick(body, 'slotIntervalMinutes'),
      minNoticeMinutes: pick(body, 'minNoticeMinutes'),
      maxBookingDaysAhead: pick(body, 'maxBookingDaysAhead'),
      defaultServiceDurationMinutes: pick(body, 'defaultServiceDurationMinutes'),
    }) ?? queueSettingsValidationError(body)
  );
}
