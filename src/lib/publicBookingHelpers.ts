/**
 * publicBookingHelpers.ts
 *
 * Shared utilities for the public booking API:
 *   - Rate limiting (in-memory, per IP)
 *   - Input validation
 *   - Booking code generator
 *   - Customer upsert
 *   - Public settings loader
 */

import { toLocalEgyptMobile, storedEgyptMobileVariants } from '@/lib/phone/egyptMobile';
import { getPool, sql } from "@/lib/db";
import { NextRequest } from "next/server";
import type { Transaction } from "mssql";
import { requireMasterDataTenantId } from "@/platform/masterData/tenantScope";

// ── Rate limiting ─────────────────────────────────────────────────────────────

const ipHits = new Map<string, { count: number; resetAt: number }>();
const RATE_WINDOW_MS = 60_000; // 1 minute
const RATE_MAX = 60; // requests per minute per IP

export function getRateLimitKey(req: NextRequest): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0].trim() ??
    req.headers.get("x-real-ip") ??
    "unknown"
  );
}

/** Returns true if the request is allowed, false if rate-limited */
export function checkRateLimit(ip: string, max = RATE_MAX): boolean {
  const now = Date.now();
  const entry = ipHits.get(ip);
  if (!entry || now > entry.resetAt) {
    ipHits.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return true;
  }
  entry.count++;
  if (entry.count > max) return false;
  return true;
}

// ── Booking code generator ────────────────────────────────────────────────────

/** Generate a short human-readable booking code, e.g. "BK-A3X9" */
export function generateBookingCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "BK-";
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

// ── Input validation ──────────────────────────────────────────────────────────

/** Validate phone — must be at least 8 digits */
export function isValidPhone(phone: string): boolean {
  return /^[\d+\s\-]{8,20}$/.test(phone.trim());
}

/**
 * Placeholder phones used by legacy ops fallback / smoke tests.
 * Never reuse these for upsert matching — they collide real walk-in customers.
 */
export const PLACEHOLDER_CUSTOMER_PHONES = new Set([
  '01000000000',
  '00000000000',
  '01099999999',
]);

/** True when phone is present, valid, and not a known test/placeholder number. */
export function isUsableCustomerPhone(phone: string | null | undefined): boolean {
  const cleaned = normalizePublicBookingPhone(phone ?? '');
  if (!cleaned) return false;
  if (PLACEHOLDER_CUSTOMER_PHONES.has(cleaned)) return false;
  return isValidPhone(cleaned);
}

/**
 * Normalize Egyptian / local phones for identity matching.
 * Strips spaces; maps +20 / 0020 prefixes to leading 0.
 */
export function normalizePublicBookingPhone(phone: string): string {
  // Number pads on Arabic keyboards can emit Arabic-Indic / Eastern Arabic digits.
  // Keep the stored and lookup phone format consistent regardless of input locale.
  let p = phone
    .trim()
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06F0))
    .replace(/[\s\u200e\u200f\u061c-]/g, '');
  if (p.startsWith('+20')) p = `0${p.slice(3)}`;
  else if (p.startsWith('0020')) p = `0${p.slice(4)}`;
  // One profile per number (Tarek 2026-12-26): every Egyptian mobile spelling, including the
  // bare country-code form 20XXXXXXXXXX, is stored and matched as 01XXXXXXXXX.
  return toLocalEgyptMobile(p) ?? p;
}

/**
 * SQL to find a customer by mobile, matching the spellings older code stored for the same number,
 * and preferring the profile already saved in the local 01… form. Binds @mobileV0..@mobileVn.
 */
export function bindMobileVariants(
  request: import('mssql').Request,
  localPhone: string,
  column = 'Mobile',
): { where: string; orderBy: string } {
  const variants = storedEgyptMobileVariants(localPhone);
  variants.forEach((v, i) => request.input(`mobileV${i}`, sql.NVarChar(30), v));
  const list = variants.map((_, i) => `@mobileV${i}`).join(', ');
  return {
    where: `${column} IN (${list})`,
    orderBy: `CASE WHEN ${column} = @mobileV0 THEN 0 ELSE 1 END, ClientID`,
  };
}

/**
 * Validate date string - must be YYYY-MM-DD only.
 * Rejects ISO strings with T or Z.
 */
export function isValidDate(s: string): boolean {
  // Strict format: YYYY-MM-DD only
  // Reject if contains T or Z (ISO format indicators)
  if (s.includes("T") || s.includes("Z")) return false;
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + "T12:00:00"));
}

/**
 * Validate time string - must be HH:mm only.
 * Examples: "14:00", "23:30", "01:30"
 */
export function isValidTime(s: string): boolean {
  // Strict format: HH:mm only (24-hour format)
  if (!/^\d{2}:\d{2}$/.test(s)) return false;
  const [h, m] = s.split(":").map(Number);
  return h >= 0 && h <= 23 && m >= 0 && m <= 59;
}

// ── Public settings ───────────────────────────────────────────────────────────

export interface PublicSettings {
  salonName: string;
  timezone: string;
  currency: string;
  bookingEnabled: boolean;
  allowSpecificBarber: boolean;
  allowNearestBarber: boolean;
  defaultMode: "nearest" | "specific";
  slotIntervalMinutes: number;
  maxBookingDaysAhead: number;
  minNoticeMinutes: number;
  defaultServiceDurationMinutes: number;
}

/** Shown on public config + blocked booking APIs when BookingEnabled=0. */
export const PUBLIC_BOOKING_PAUSED_MESSAGE =
  "الحجز الإلكتروني متوقف حالياً — حاول لاحقاً";

export const PUBLIC_BOOKING_PAUSED_CODE = "BOOKING_PAUSED";

/** Client website copy when booking is off (barbers section hidden). */
export const PUBLIC_BOOKING_DISABLED_CLIENT_MESSAGE =
  "الحجز غير متاح اليوم. برجاء اتصل أو احجز عبر الواتساب";

/** Standard 403 payload for paused public booking (client website). */
export function publicBookingPausedJson(extra?: Record<string, unknown>) {
  return {
    ok: false as const,
    error: PUBLIC_BOOKING_PAUSED_MESSAGE,
    code: PUBLIC_BOOKING_PAUSED_CODE,
    bookingEnabled: false as const,
    ...extra,
  };
}

const PUBLIC_SETTINGS_TTL_MS = 45_000;
const PUBLIC_SETTINGS_GLOBAL_KEY = "__pos_public_settings_cache_by_branch_v1";

type PublicSettingsCacheState = {
  value: PublicSettings | null;
  expiresAt: number;
  inflight: Promise<PublicSettings> | null;
};

type PublicSettingsCacheByBranch = Map<number, PublicSettingsCacheState>;

function getPublicSettingsCacheRoot(): PublicSettingsCacheByBranch {
  const g = globalThis as typeof globalThis & {
    [PUBLIC_SETTINGS_GLOBAL_KEY]?: PublicSettingsCacheByBranch;
  };
  if (!g[PUBLIC_SETTINGS_GLOBAL_KEY]) {
    g[PUBLIC_SETTINGS_GLOBAL_KEY] = new Map();
  }
  return g[PUBLIC_SETTINGS_GLOBAL_KEY]!;
}

function getPublicSettingsCacheState(branchId: number): PublicSettingsCacheState {
  const root = getPublicSettingsCacheRoot();
  let state = root.get(branchId);
  if (!state) {
    state = { value: null, expiresAt: 0, inflight: null };
    root.set(branchId, state);
  }
  return state;
}

/** Invalidate cache for one branch, or all branches when branchId is omitted. */
export function invalidatePublicSettingsCache(branchId?: number): void {
  if (branchId == null) {
    getPublicSettingsCacheRoot().clear();
  } else {
    const state = getPublicSettingsCacheState(branchId);
    state.value = null;
    state.expiresAt = 0;
    state.inflight = null;
  }
  void import('@/lib/booking/v2Frontend/buildPublicBootstrap')
    .then((m) => m.invalidatePublicBookingV2Bootstrap())
    .catch(() => undefined);
  void import('@/lib/booking/cache/WarmMatrixContextCache')
    .then((m) => m.bumpWarmMatrixContextRevision('public_settings'))
    .catch(() => undefined);
}

function bitEnabled(value: unknown, fallback = true): boolean {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    if (v === "0" || v === "false") return false;
    if (v === "1" || v === "true") return true;
  }
  return Boolean(value);
}

function mapSettingsRow(row: Record<string, unknown> | undefined): PublicSettings {
  if (!row) {
    return {
      salonName: "Cut Salon",
      timezone: "Africa/Cairo",
      currency: "EGP",
      bookingEnabled: true,
      allowSpecificBarber: true,
      allowNearestBarber: true,
      defaultMode: "nearest",
      slotIntervalMinutes: 15,
      maxBookingDaysAhead: 14,
      minNoticeMinutes: 30,
      defaultServiceDurationMinutes: 30,
    };
  }
  return {
    salonName: String(row.SalonName ?? "Cut Salon"),
    timezone: String(row.Timezone ?? "Africa/Cairo"),
    currency: String(row.Currency ?? "EGP"),
    // Same flag as /operations toggle + GET /api/public/booking/status
    bookingEnabled: bitEnabled(row.BookingEnabled, true),
    allowSpecificBarber: bitEnabled(row.AllowSpecificBarber, true),
    allowNearestBarber: bitEnabled(row.AllowNearestBarber, true),
    defaultMode: row.DefaultMode === "specific" ? "specific" : "nearest",
    slotIntervalMinutes: Number(row.SlotIntervalMinutes) || 15,
    maxBookingDaysAhead: Number(row.MaxBookingDaysAhead) || 14,
    minNoticeMinutes: Number(row.MinNoticeMinutes) || 30,
    defaultServiceDurationMinutes:
      Number(row.DefaultServiceDurationMinutes) || 30,
  };
}

async function loadPublicSettingsFromDb(branchId: number): Promise<PublicSettings> {
  try {
    const db = await getPool();
    const res = await db
      .request()
      .input("branchId", sql.Int, branchId)
      .query(
        `
      SELECT TOP 1
        ISNULL(SalonName, N'Cut Salon') AS SalonName,
        ISNULL(Timezone, N'Africa/Cairo') AS Timezone,
        ISNULL(Currency, N'EGP') AS Currency,
        ISNULL(BookingEnabled, 1) AS BookingEnabled,
        ISNULL(AllowSpecificBarber, 1) AS AllowSpecificBarber,
        ISNULL(AllowNearestBarber, 1) AS AllowNearestBarber,
        ISNULL(DefaultMode, N'nearest') AS DefaultMode,
        ISNULL(SlotIntervalMinutes, 15) AS SlotIntervalMinutes,
        ISNULL(MaxBookingDaysAhead, 14) AS MaxBookingDaysAhead,
        ISNULL(MinNoticeMinutes, 30) AS MinNoticeMinutes,
        ISNULL(DefaultServiceDurationMinutes, ISNULL(DefaultServiceMinutes, 30)) AS DefaultServiceDurationMinutes
      FROM [dbo].[QueueBookingSettings]
      WHERE BranchID = @branchId
    `,
      )
      .catch(() => ({ recordset: [] as any[] }));

    return mapSettingsRow(res.recordset[0]);
  } catch (err) {
    console.error("[getPublicSettings] DB error, using fallbacks:", err);
    return mapSettingsRow(undefined);
  }
}

/**
 * Public booking settings — short TTL process cache + shared in-flight promise,
 * keyed per BranchID so settings never leak across branches.
 * Must not cache occupancy / dynamic availability.
 */
export async function getPublicSettings(branchId: number): Promise<PublicSettings> {
  if (branchId == null || !Number.isFinite(branchId)) {
    throw new Error('getPublicSettings requires a branchId');
  }
  const state = getPublicSettingsCacheState(branchId);
  const now = Date.now();
  if (state.value && now < state.expiresAt) {
    return state.value;
  }
  if (state.inflight) {
    return state.inflight;
  }

  state.inflight = loadPublicSettingsFromDb(branchId)
    .then((value) => {
      // Only retain successful-shaped results (including DB empty → defaults)
      state.value = value;
      state.expiresAt = Date.now() + PUBLIC_SETTINGS_TTL_MS;
      state.inflight = null;
      return value;
    })
    .catch((err) => {
      state.inflight = null;
      throw err;
    });

  return state.inflight;
}

let globalTimingCacheState: PublicSettingsCacheState = {
  value: null,
  expiresAt: 0,
  inflight: null,
};

async function loadGlobalTimingDefaultsFromDb(
  db?: Awaited<ReturnType<typeof getPool>> | Transaction,
  installedSchemaOnly=false,
  strictBranchId?:number,
): Promise<PublicSettings> {
  try {
    const conn = (db ?? (await getPool())) as Awaited<ReturnType<typeof getPool>>;
    const req=conn.request();
    if(installedSchemaOnly){if(!Number.isSafeInteger(strictBranchId)||!strictBranchId||strictBranchId<=0)throw Error('SCHEDULE_SCHEMA_UNPROVEN');req.input('strictBranchId',sql.Int,strictBranchId);}
    const res=await req.query(
        `
      SELECT TOP 1
        ISNULL(SalonName, N'Cut Salon') AS SalonName,
        ISNULL(Timezone, N'Africa/Cairo') AS Timezone,
        ISNULL(Currency, N'EGP') AS Currency,
        ISNULL(BookingEnabled, 1) AS BookingEnabled,
        ISNULL(AllowSpecificBarber, 1) AS AllowSpecificBarber,
        ISNULL(AllowNearestBarber, 1) AS AllowNearestBarber,
        ISNULL(DefaultMode, N'nearest') AS DefaultMode,
        ISNULL(SlotIntervalMinutes, 15) AS SlotIntervalMinutes,
        ISNULL(MaxBookingDaysAhead, 14) AS MaxBookingDaysAhead,
        ISNULL(MinNoticeMinutes, 30) AS MinNoticeMinutes,
        ISNULL(DefaultServiceDurationMinutes, ISNULL(DefaultServiceMinutes, 30)) AS DefaultServiceDurationMinutes
      FROM [dbo].[QueueBookingSettings]
      ${installedSchemaOnly?'WHERE BranchID=@strictBranchId':''}
      ORDER BY BranchID
    `,
      )
      .catch((err:unknown) => {if(installedSchemaOnly)throw err;return {recordset:[] as any[]};});

    if(installedSchemaOnly&&!res.recordset[0])throw Error('SCHEDULE_SCHEMA_UNPROVEN');
    return mapSettingsRow(res.recordset[0]);
  } catch (err) {
    if(installedSchemaOnly)throw err;
    console.error("[getGlobalTimingDefaults] DB error, using fallbacks:", err);
    return mapSettingsRow(undefined);
  }
}

/**
 * Branch-agnostic timing defaults (timezone / default service duration) for the
 * employee-global schedule engine (scheduleIntegrity, queueEstimateEngine,
 * bookingRescheduleCore). Employee busy conflicts stay global across branches
 * per Phase 1F frozen rules — this must never be used to gate per-branch
 * visibility, capacity, or public settings.
 *
 * Phase 2.5: optional `transaction` reads on the TX connection (bypasses cache
 * so write-guard evaluations see the same connection context).
 */
export async function getGlobalTimingDefaults(opts?: {
  transaction?: Transaction;
  installedSchemaOnly?: boolean;
  strictBranchId?:number;
}): Promise<PublicSettings> {
  if(opts?.installedSchemaOnly&&!opts.transaction)throw Error('SCHEDULE_SCHEMA_UNPROVEN');
  if (opts?.transaction) {
    return loadGlobalTimingDefaultsFromDb(opts.transaction,opts.installedSchemaOnly,opts.strictBranchId);
  }

  const state = globalTimingCacheState;
  const now = Date.now();
  if (state.value && now < state.expiresAt) {
    return state.value;
  }
  if (state.inflight) {
    return state.inflight;
  }

  state.inflight = loadGlobalTimingDefaultsFromDb()
    .then((value) => {
      state.value = value;
      state.expiresAt = Date.now() + PUBLIC_SETTINGS_TTL_MS;
      state.inflight = null;
      return value;
    })
    .catch((err) => {
      state.inflight = null;
      throw err;
    });

  return state.inflight;
}

// ── Customer upsert ───────────────────────────────────────────────────────────

/**
 * Find an existing client by phone or create one.
 * Returns the ClientID.
 *
 * Empty / placeholder phones always create a NEW client (never match smoke-test rows).
 */
export async function upsertCustomer(
  name: string,
  phone: string | null | undefined,
  transaction: import('mssql').Transaction | undefined,
  tenantId: string,
): Promise<number> {
  const tid = requireMasterDataTenantId(tenantId, 'upsertCustomer');
  const db = (transaction ?? (await getPool())) as
    | Awaited<ReturnType<typeof getPool>>
    | import('mssql').Transaction;
  const cleanedPhone = normalizePublicBookingPhone(phone ?? '');
  const usablePhone = isUsableCustomerPhone(cleanedPhone) ? cleanedPhone : '';

  const req = () =>
    (transaction ? new sql.Request(transaction) : (db as Awaited<ReturnType<typeof getPool>>).request())
      .input('tenantId', sql.UniqueIdentifier, tid);

  const trimmedName = name.trim();

  if (usablePhone) {
    const existingReq = req();
    const mv = bindMobileVariants(existingReq, usablePhone);
    const existing = await existingReq.query(
      `SELECT TOP 1 ClientID, [Name] FROM [dbo].[TblClient] WHERE TenantId = @tenantId AND ${mv.where} ORDER BY ${mv.orderBy}`,
    );

    if (existing.recordset.length > 0) {
      const clientId = existing.recordset[0].ClientID as number;
      const previous =
        existing.recordset[0].Name != null ? String(existing.recordset[0].Name) : null;
      if (
        trimmedName.length >= 2 &&
        trimmedName.localeCompare(previous ?? '', undefined, { sensitivity: 'accent' }) !== 0
      ) {
        await req()
          .input('id', sql.Int, clientId)
          .input('name', sql.NVarChar, trimmedName)
          .query(
            `UPDATE [dbo].[TblClient] SET [Name] = @name WHERE ClientID = @id AND TenantId = @tenantId`,
          );
      }
      return clientId;
    }
  }

  try {
    const inserted = await req()
      .input('name', sql.NVarChar, trimmedName)
      .input('mobile', sql.NVarChar, usablePhone || null).query(`
      INSERT INTO [dbo].[TblClient] (TenantId, [Name], Mobile, RegisterDate)
      OUTPUT INSERTED.ClientID
      VALUES (@tenantId, @name, @mobile, GETDATE())
    `);
    return inserted.recordset[0].ClientID as number;
  } catch (err: unknown) {
    // Concurrent insert race — re-select by phone and apply submitted name
    if (usablePhone) {
      const againReq = req();
      const mv2 = bindMobileVariants(againReq, usablePhone);
      const again = await againReq.query(
        `SELECT TOP 1 ClientID, [Name] FROM [dbo].[TblClient] WHERE TenantId = @tenantId AND ${mv2.where} ORDER BY ${mv2.orderBy}`,
      );
      const row = again.recordset[0] as { ClientID?: number; Name?: string | null } | undefined;
      if (row?.ClientID) {
        const clientId = row.ClientID as number;
        const previous = row.Name != null ? String(row.Name) : null;
        if (
          trimmedName.length >= 2 &&
          trimmedName.localeCompare(previous ?? '', undefined, { sensitivity: 'accent' }) !== 0
        ) {
          await req()
            .input('id', sql.Int, clientId)
            .input('name', sql.NVarChar, trimmedName)
            .query(
              `UPDATE [dbo].[TblClient] SET [Name] = @name WHERE ClientID = @id AND TenantId = @tenantId`,
            );
        }
        return clientId;
      }
    }
    throw err;
  }
}

// ── CORS headers for public endpoints ────────────────────────────────────────
//
// Booking Phase 7C1: public *booking* routes must use
// `src/lib/booking/publicBookingCors.ts` (origin allowlist).
// This wildcard constant remains only for legacy non-booking public/client helpers
// that have not yet migrated (e.g. /api/public/client/*). Do not use for booking.

export const PUBLIC_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, x-public-booking-key, Idempotency-Key",
  "Cache-Control": "no-store",
};

// ── Timezone helpers ─────────────────────────────────────────────────────────

/**
 * Convert a salon-local wall-clock time (YYYY-MM-DD HH:MM) to UTC epoch milliseconds.
 * This compensates for server timezone differences (e.g., server=UTC vs salon=Africa/Cairo).
 */
export function salonDateTimeToMs(
  dateStr: string,
  hhmm: string,
  tz: string,
): number {
  try {
    const [h, m] = hhmm.split(":").map(Number);
    // Reference: noon UTC on that date — to find offset
    const noonUtc = new Date(`${dateStr}T12:00:00Z`);
    const noonLocal = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZoneName: "shortOffset",
    }).formatToParts(noonUtc);
    // Extract offset from the formatted parts (e.g., "GMT+3" → +180)
    const offsetPart =
      noonLocal.find((p) => p.type === "timeZoneName")?.value ?? "GMT+0";
    const offsetMatch = offsetPart.match(/GMT([+-]\d+(?::\d+)?)/);
    let offsetMinutes = 0;
    if (offsetMatch) {
      const parts = offsetMatch[1].split(":");
      offsetMinutes =
        parseInt(parts[0], 10) * 60 +
        (parts[1]
          ? parseInt(parts[1], 10) * Math.sign(parseInt(parts[0], 10))
          : 0);
    }
    // Construct epoch: midnight UTC on that date, minus TZ offset (to get midnight local),
    // then add desired HH:MM
    const midnightUtcMs = new Date(`${dateStr}T00:00:00Z`).getTime();
    return midnightUtcMs - offsetMinutes * 60_000 + (h * 60 + m) * 60_000;
  } catch {
    // Fallback: treat as local server time
    return new Date(`${dateStr}T${hhmm}:00`).getTime();
  }
}

/** Returns "YYYY-MM-DD" for today in the given IANA timezone. */
export function dateInTimezone(now: Date, tz: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(now);
    const y = parts.find((p) => p.type === "year")?.value ?? "";
    const mo = parts.find((p) => p.type === "month")?.value ?? "";
    const d = parts.find((p) => p.type === "day")?.value ?? "";
    return `${y}-${mo}-${d}`;
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/** Returns "HH:MM" for the given time in the specified timezone. */
export function timeInTimezone(dt: Date, tz: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(dt);
    const h = parts.find((p) => p.type === "hour")?.value ?? "00";
    const m = parts.find((p) => p.type === "minute")?.value ?? "00";
    return `${h}:${m}`;
  } catch {
    return `${String(dt.getHours()).padStart(2, "0")}:${String(dt.getMinutes()).padStart(2, "0")}`;
  }
}
