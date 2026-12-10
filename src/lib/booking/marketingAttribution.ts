/**
 * Public marketing metadata is untrusted and optional. It is never used for
 * booking authorization, price, availability, tenant or operational Source.
 * No arbitrary URLs, search terms, customer identifiers or free text.
 */
export const ATTRIBUTION_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const CLOCK_SKEW_MS = 5 * 60 * 1000;
export const MARKETING_SOURCES: readonly string[] = Object.freeze(["google", "bing", "facebook", "instagram", "whatsapp", "tiktok", "youtube", "email", "direct", "referral", "other"]);
const SOURCES = new Set(MARKETING_SOURCES);
export const MARKETING_MEDIA: readonly string[] = Object.freeze(["organic", "cpc", "paid", "paid_social", "social", "referral", "email", "message", "none", "other"]);
const MEDIA = new Set(MARKETING_MEDIA);
const PUBLIC_PATHS = new Set([
  "/", "/book", "/prices", "/branches/gleem", "/branches/camp-caesar",
  "/services", "/services/hair-protein", "/groom", "/cut-club",
  "/offers/december", "/gleem", "/camp-caesar",
  "/en", "/en/prices", "/en/branches/gleem", "/en/branches/camp-caesar",
  "/en/services", "/en/services/hair-protein", "/en/groom",
  "/guides/barber-prices-alexandria", "/guides/groom-preparation-checklist",
  "/guides/low-mid-high-fade", "/guides/men-hair-protein",
]);
export type MarketingTouch = {
  source: string;
  medium: string;
  campaign?: string;
  content?: string;
  landingPath: string;
  capturedAt: number;
};
export type BookingMarketingAttribution = {
  version: 1;
  firstTouch: MarketingTouch;
  lastTouch: MarketingTouch;
};
function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}
function normalized(value: unknown, allowed: Set<string>): string | null {
  if (typeof value !== "string" || value.length > 32) return null;
  const key = value.trim().toLowerCase();
  return allowed.has(key) ? key : null;
}
// Closed, reviewed campaign vocabulary. A syntactically valid personal name
// or tracking identifier is still not an approved campaign code.
// Extend deliberately in both API and website contracts for future campaigns.
export const MARKETING_CAMPAIGNS: readonly string[] = Object.freeze(["gbp_gleem", "gbp_camp_caesar"]);
const CAMPAIGNS = new Set(MARKETING_CAMPAIGNS);
const CONTENT_CODES = new Set(["booking_button"]);
function campaignCode(value: unknown, allowed: Set<string>): string | undefined {
  if (typeof value !== "string" || value.length > 64) return undefined;
  const code = value.trim().toLowerCase();
  return allowed.has(code) ? code : undefined;
}
function parseTouch(value: unknown, now: number): MarketingTouch | null {
  const v = record(value);
  if (!v) return null;
  const source = normalized(v.source, SOURCES);
  const medium = normalized(v.medium, MEDIA);
  const landingPath = v.landingPath;
  const capturedAt = v.capturedAt;
  if (!source || !medium || typeof landingPath !== "string" || !PUBLIC_PATHS.has(landingPath) ||
      typeof capturedAt !== "number" || !Number.isSafeInteger(capturedAt) ||
      capturedAt < now - ATTRIBUTION_WINDOW_MS || capturedAt > now + CLOCK_SKEW_MS) return null;
  // Direct visits do not carry campaign data or override a known last touch.
  if (source === "direct") {
    if (medium !== "none") return null;
    return { source, medium, landingPath, capturedAt };
  }
  if (medium === "none") return null;
  const campaign = campaignCode(v.campaign, CAMPAIGNS), content = campaignCode(v.content, CONTENT_CODES);
  return { source, medium, landingPath, capturedAt,
    ...(campaign ? { campaign } : {}), ...(content ? { content } : {}) };
}
/** Returns only allowlisted fields; malformed or absent metadata is not a booking error. */
export function normalizeBookingMarketingAttribution(value: unknown, now = Date.now()): BookingMarketingAttribution | null {
  if (!Number.isSafeInteger(now)) return null;
  const v = record(value);
  if (!v || v.version !== 1) return null;
  const firstTouch = parseTouch(v.firstTouch, now);
  const lastTouch = parseTouch(v.lastTouch, now);
  if (!firstTouch || !lastTouch || firstTouch.capturedAt > lastTouch.capturedAt) return null;
  if (firstTouch.source !== "direct" && lastTouch.source === "direct") return null;
  return { version: 1, firstTouch, lastTouch };
}
