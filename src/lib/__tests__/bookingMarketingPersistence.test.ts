import { describe, expect, it, vi } from 'vitest';
import { insertBookingHead } from '@/lib/booking/insertBookingHead';
import fs from 'node:fs';
import type sql from 'mssql';

describe('booking head attribution persistence contract', () => {
  it('keeps old SQL shape and no optional parameter for legacy requests', async () => {
    const query = vi.fn(async (_statement:string) => ({recordset:[{BookingID:1}]}));
    const input = vi.fn();
    await insertBookingHead({input,query} as unknown as sql.Request,null);
    expect(input).not.toHaveBeenCalled();
    expect(query.mock.calls[0][0]).not.toContain('MarketingAttributionJson');
  });
  it('binds JSON, never interpolates untrusted values into SQL', async () => {
    const query = vi.fn(async (_statement:string) => ({recordset:[{BookingID:1}]}));
    const input = vi.fn();
    const json = '{"version":1}';
    await insertBookingHead({input,query} as unknown as sql.Request,json);
    expect(input).toHaveBeenCalledWith('marketingJson',expect.anything(),json);
    expect(query.mock.calls[0][0]).toContain('MarketingAttributionJson');
    expect(query.mock.calls[0][0]).toContain('@marketingJson');
    expect(query.mock.calls[0][0]).not.toContain(json);
  });
  it('keeps insert inside the existing transaction, after replay returns', () => {
    const src = fs.readFileSync('src/lib/booking/publicBookingCreate.ts','utf8');
    const insert = src.indexOf('await insertBookingHead(bookingHeadRequest, marketingJson)');
    expect(insert).toBeGreaterThan(src.indexOf('await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE)'));
    expect(insert).toBeLessThan(src.indexOf('await completeIdempotencySuccess(transaction,'));
    expect(insert).toBeLessThan(src.indexOf('await transaction.commit()'));
    expect(src.indexOf("claim.kind === 'replay'")).toBeLessThan(insert);
  });
});

describe('attribution privacy projection regression', () => {
  it.each(['src/lib/booking/publicBookingReader.ts','src/app/api/bookings/route.ts','src/app/api/bookings/[id]/route.ts'])('keeps %s free of raw attribution projections and direct booking wildcards', file => {
    const text = fs.readFileSync(file,'utf8');
    expect(text).not.toMatch(/MarketingAttributionJson|marketingAttribution/i);
    expect(text).not.toMatch(/SELECT\s+(?:TOP\s+\d+\s+)?(?:\*|b\.\*)\s*(?:,|FROM)\s*(?:\[dbo\]\.\[Bookings\]|dbo\.Bookings)/i);
    expect(text).not.toMatch(/\bb\.\*/i);
  });
});
