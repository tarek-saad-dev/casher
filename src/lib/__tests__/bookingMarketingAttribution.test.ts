import { describe, expect, it } from "vitest";
import { ATTRIBUTION_WINDOW_MS, normalizeBookingMarketingAttribution as normalize } from "@/lib/booking/marketingAttribution";
const now = Date.UTC(2026, 11, 7, 10);
const touch = {
  source: "google", medium: "organic", campaign: "gbp_gleem", content: "booking_button",
  landingPath: "/branches/gleem", capturedAt: now - 1000,
};
const dto = { version: 1, firstTouch: touch, lastTouch: touch };
describe("optional public booking marketing attribution", () => {
  it("preserves controlled GBP labels and normalizes case", () => {
    expect(normalize({...dto, firstTouch: {...touch, source: " GOOGLE "}}, now)).toEqual(dto);
  });
  it("accepts first direct touch followed by a tagged campaign", () => {
    const direct = { source: "direct", medium: "none", landingPath: "/", capturedAt: now - 5000 };
    expect(normalize({...dto, firstTouch: direct}, now)).toEqual({...dto, firstTouch: direct});
  });
  it("does not allow a direct visit to overwrite a tagged last touch", () => {
    expect(normalize({...dto, lastTouch: {source: "direct", medium: "none", landingPath: "/", capturedAt: now}}, now)).toBeNull();
  });
  it("drops unknown and obviously sensitive optional fields", () => {
    const dirty = {...touch, campaign: "person@example.com", content: "phone_01012126899", term: "private", phone: "private", referrer: "https://example.com/?token=secret"};
    const clean = {source: "google", medium: "organic", landingPath: touch.landingPath, capturedAt: touch.capturedAt};
    expect(normalize({version: 1, firstTouch: dirty, lastTouch: dirty, tenantId: "spoof"}, now)).toEqual({version: 1, firstTouch: clean, lastTouch: clean});
  });
  it.each(["/booking?code=ABC", "/book?token=ABC", "https://evil.test/", "/club/home", "/api/public/booking/create"])("rejects non-public or parameterized path %s", landingPath => {
    expect(normalize({...dto, firstTouch: {...touch, landingPath}}, now)).toBeNull();
  });
  it("rejects expired, future, reversed, unknown and malformed metadata", () => {
    for (const value of [null, [], {}, {...dto, version: 2}, {...dto, firstTouch: {...touch, capturedAt: now - ATTRIBUTION_WINDOW_MS - 1}}, {...dto, lastTouch: {...touch, capturedAt: now + 300001}}, {...dto, firstTouch: {...touch, capturedAt: now}}, {...dto, lastTouch: {...touch, source: "person@example.com"}}, {...dto, lastTouch: {...touch, medium: "none"}}, {...dto, lastTouch: {...touch, capturedAt: "2026-12-07"}}]) {
      expect(normalize(value, now)).toBeNull();
    }
  });
  it("drops arbitrary slug-shaped personal names and tracking IDs", () => {
    const dirty = {...touch, campaign:"customer_full_name", content:"tracking_abcd1234"};
    const result = normalize({...dto, firstTouch:dirty, lastTouch:dirty}, now);
    expect(result?.firstTouch).not.toHaveProperty("campaign");
    expect(result?.firstTouch).not.toHaveProperty("content");
    expect(result?.lastTouch).not.toHaveProperty("campaign");
  });
  it("does not mutate the input or retain unexpected properties", () => {
    const frozen = Object.freeze({...touch, campaign: "GBP_CAMP_CAESAR", junk: true});
    const result = normalize(Object.freeze({version: 1, firstTouch: frozen, lastTouch: frozen}), now);
    expect(result?.firstTouch.campaign).toBe("gbp_camp_caesar");
    expect(result?.firstTouch).not.toHaveProperty("junk");
    expect(frozen.campaign).toBe("GBP_CAMP_CAESAR");
  });
});
