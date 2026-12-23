/**
 * available-days must report the real number of bookable start times, not 1 per available day.
 */
import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

describe('available-days slot count', () => {
  it('the range probe counts every free start time', () => {
    const eng = read('src/lib/booking/publicAvailableDaysRange.ts');
    expect(eng).toContain('availableSlotCount += 1');
    expect(eng).toContain('availableSlotCount: number;');
  });

  it('the legacy wire passes the probe count through instead of 1', () => {
    const src = read('src/lib/booking/publicBookingAvailability.ts');
    expect(src).toContain('availableSlotCount: p.availableSlotCount,');
    expect(src).not.toContain('availableSlotCount: p.available ? 1 : 0,');
  });

  it('the v2 adapter counts distinct starts instead of 1', () => {
    const src = read('src/lib/booking/projection/bookingV2PublicReadAdapter.ts');
    expect(src).toContain('availableSlotCount: cell.starts.size,');
    expect(src).not.toContain('availableSlotCount: cell.available ? 1 : 0,');
  });
});

describe('available-days roster', () => {
  it('reads the roster from the same function the slots endpoint uses, for every day', () => {
    const eng = read('src/lib/booking/publicAvailableDaysRange.ts');
    expect(eng).toContain('dates.map(async (date) =>');
    expect(eng).toContain('listPublicBookingBarbers');
    expect(eng).not.toContain('Union of bookable emps at range start + end');
  });

  it('the caller hands the probe the branch code so it can read that roster', () => {
    const src = read('src/lib/booking/publicBookingAvailability.ts');
    expect(src).toContain('branchCode: branchCtx.branchCode,');
  });
});
