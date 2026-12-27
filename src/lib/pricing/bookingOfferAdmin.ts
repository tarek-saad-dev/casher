/** Validation for the cashier's booking offers page. Pure: no database. */
export type BookingOfferInput = {
  titleAr: string;
  titleEn: string | null;
  kind: "PERCENT" | "FIXED_PRICE" | "GIFT";
  /** null = every service (PERCENT events only). */
  targetProId: number | null;
  percentOff: number | null;
  fixedPrice: number | null;
  giftProId: number | null;
  audience: "ALL" | "CUT_CLUB";
  branchId: number | null;
  startsOn: string;
  endsOn: string;
  status: "DRAFT" | "ACTIVE" | "PAUSED" | "ENDED";
  /** Event fields (migration 058): weekday bitmask (bit 0 = Sunday) and Cairo minutes, end exclusive. */
  daysMask: number | null;
  startMinute: number | null;
  endMinute: number | null;
};

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
/** "HH:MM" to minutes; "24:00" allowed as an end. */
export function parseClock(v: unknown, allowEndOfDay = false): number | null | "bad" {
  if (v == null || v === "") return null;
  const t = String(v).trim();
  if (allowEndOfDay && t === "24:00") return 1440;
  const m = HHMM.exec(t);
  if (!m) return "bad";
  return Number(m[1]) * 60 + Number(m[2]);
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const posInt = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null);

export function parseBookingOfferInput(
  body: unknown,
  opts: { events?: boolean } = {},
): { ok: true; value: BookingOfferInput } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "بيانات غلط" };
  const b = body as Record<string, unknown>;
  const titleAr = String(b.titleAr ?? "").trim();
  if (titleAr.length < 2 || titleAr.length > 80) return { ok: false, error: "اكتب اسم العرض (من 2 لـ 80 حرف)" };
  const titleEnRaw = String(b.titleEn ?? "").trim();
  if (titleEnRaw.length > 80) return { ok: false, error: "الاسم الإنجليزي طويل" };
  const kind = b.kind;
  if (kind !== "PERCENT" && kind !== "FIXED_PRICE" && kind !== "GIFT") return { ok: false, error: "اختار نوع العرض" };
  const allServices = b.allServices === true;
  if (allServices && !opts.events) return { ok: false, error: "إيفنتات الخصم لسه مش متشغّلة" };
  if (allServices && kind !== "PERCENT") return { ok: false, error: "«كل الخدمات» بتنفع مع خصم النسبة بس" };
  const targetProId = allServices ? null : posInt(b.targetProId);
  if (!allServices && !targetProId) return { ok: false, error: "اختار الخدمة" };
  let percentOff: number | null = null;
  let fixedPrice: number | null = null;
  let giftProId: number | null = null;
  if (kind === "PERCENT") {
    const p = Number(b.percentOff);
    if (!Number.isSafeInteger(p) || p < 1 || p > 100) return { ok: false, error: "نسبة الخصم من 1 لـ 100" };
    percentOff = p;
  } else if (kind === "FIXED_PRICE") {
    const f = Number(b.fixedPrice);
    if (!Number.isFinite(f) || f < 0 || f > 100000) return { ok: false, error: "سعر العرض غلط" };
    fixedPrice = Math.round(f);
  } else {
    giftProId = posInt(b.giftProId);
    if (!giftProId) return { ok: false, error: "اختار خدمة الهدية" };
  }
  const audience = b.audience === "CUT_CLUB" ? "CUT_CLUB" : b.audience === "ALL" || b.audience == null ? "ALL" : null;
  if (!audience) return { ok: false, error: "اختار مين ياخد العرض" };
  const branchId = b.branchId == null || b.branchId === "" ? null : posInt(Number(b.branchId));
  if (b.branchId != null && b.branchId !== "" && !branchId) return { ok: false, error: "الفرع غلط" };
  const startsOn = String(b.startsOn ?? "");
  const endsOn = String(b.endsOn ?? "");
  if (!YMD.test(startsOn) || !YMD.test(endsOn) || startsOn > endsOn) return { ok: false, error: "تاريخ البداية والنهاية غلط" };
  const status = b.status ?? "DRAFT";
  if (status !== "DRAFT" && status !== "ACTIVE" && status !== "PAUSED" && status !== "ENDED") return { ok: false, error: "الحالة غلط" };
  // Event: chosen weekdays and/or a time of day.
  const daysIn = Array.isArray(b.days) ? b.days : [];
  if (daysIn.some((d) => !Number.isSafeInteger(d) || (d as number) < 0 || (d as number) > 6)) return { ok: false, error: "الأيام غلط" };
  const daySet = [...new Set(daysIn as number[])];
  const daysMask = daySet.length === 0 || daySet.length === 7 ? null : daySet.reduce((m, d) => m | (1 << d), 0);
  const startMinute = parseClock(b.startTime);
  const endMinute = parseClock(b.endTime, true);
  if (startMinute === "bad" || endMinute === "bad") return { ok: false, error: "الوقت غلط، اكتبه زي 12:00" };
  if ((startMinute == null) !== (endMinute == null)) return { ok: false, error: "اكتب الوقت من ولحد، أو سيبهم فاضيين" };
  if (startMinute != null && endMinute != null && !(startMinute < endMinute))
    return { ok: false, error: "وقت البداية لازم يبقى قبل وقت النهاية في نفس اليوم" };
  if ((daysMask != null || startMinute != null) && !opts.events) return { ok: false, error: "إيفنتات الخصم لسه مش متشغّلة" };
  return {
    ok: true,
    value: {
      titleAr, titleEn: titleEnRaw || null, kind, targetProId, percentOff, fixedPrice, giftProId, audience, branchId, startsOn, endsOn, status,
      daysMask, startMinute, endMinute,
    },
  };
}
