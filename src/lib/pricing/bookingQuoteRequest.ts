/** Pure request parsing for the member booking quote (no DB imports, testable). */
export type BookingQuoteRequest = Readonly<{
  branchCode: string;
  serviceIds: readonly number[];
  excludedRefs?: readonly string[];
  /** Visit start (ISO). Defaults to now. */
  at?: string | null;
}>;

export class BookingQuoteError extends Error {
  constructor(public code: string, public status: number) { super(code); }
}

const MAX_SERVICES = 12;

export function parseBookingQuoteRequest(body: unknown): BookingQuoteRequest {
  if (!body || typeof body !== "object") throw new BookingQuoteError("INVALID_REQUEST", 400);
  const b = body as Record<string, unknown>;
  const branchCode = typeof b.branchCode === "string" ? b.branchCode.trim().toUpperCase() : "";
  if (!/^[A-Z0-9_-]{1,40}$/.test(branchCode)) throw new BookingQuoteError("INVALID_BRANCH", 400);
  const ids = Array.isArray(b.serviceIds) ? b.serviceIds : [];
  if (ids.length === 0 || ids.length > MAX_SERVICES || !ids.every((x) => Number.isSafeInteger(x) && (x as number) > 0))
    throw new BookingQuoteError("INVALID_SERVICE_IDS", 400);
  const excluded = Array.isArray(b.excludedRefs) ? b.excludedRefs : [];
  if (excluded.length > 20 || !excluded.every((x) => typeof x === "string" && x.length <= 80))
    throw new BookingQuoteError("INVALID_REQUEST", 400);
  const at = typeof b.at === "string" && b.at.length <= 40 && Number.isFinite(Date.parse(b.at)) ? b.at : null;
  return { branchCode, serviceIds: ids as number[], excludedRefs: excluded as string[], at };
}

