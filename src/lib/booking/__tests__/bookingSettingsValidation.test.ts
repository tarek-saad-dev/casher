import { describe, expect, it } from 'vitest';
import {
  BOOKING_MAX_DAYS_AHEAD_RANGE,
  BOOKING_MIN_NOTICE_OPTIONS,
  bookingSettingsValidationError,
} from '@/lib/booking/bookingSettingsValidation';

describe('bookingSettingsValidation', () => {
  it('accepts the lead times the settings screen offers, up to a full day', () => {
    for (const minutes of BOOKING_MIN_NOTICE_OPTIONS) {
      expect(bookingSettingsValidationError({ minNoticeMinutes: minutes })).toBeNull();
    }
    expect(BOOKING_MIN_NOTICE_OPTIONS).toContain(1440);
  });

  it('rejects a lead time that is not on the list', () => {
    expect(bookingSettingsValidationError({ minNoticeMinutes: 90 })).toMatch(/MinNoticeMinutes/);
  });

  // Regression: branches already store 365 days ahead, and the settings screen posts the value it
  // loaded, so a 60-day ceiling made every save fail with its own stored value.
  it('accepts the maximum days ahead production actually stores', () => {
    expect(BOOKING_MAX_DAYS_AHEAD_RANGE.max).toBeGreaterThanOrEqual(365);
    expect(bookingSettingsValidationError({ maxBookingDaysAhead: 365 })).toBeNull();
    expect(bookingSettingsValidationError({ maxBookingDaysAhead: 14 })).toBeNull();
  });

  it('rejects days ahead outside the range', () => {
    expect(bookingSettingsValidationError({ maxBookingDaysAhead: 0 })).toMatch(/MaxBookingDaysAhead/);
    expect(bookingSettingsValidationError({ maxBookingDaysAhead: 366 })).toMatch(/MaxBookingDaysAhead/);
  });
});
