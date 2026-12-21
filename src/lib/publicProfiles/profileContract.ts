/**
 * Public-profile domain contract. Deliberately independent from booking schedules,
 * HR eligibility and persistence. Only a verified, published profile may be projected.
 * Tenant/branch/employee ownership and publish authorization are server responsibilities.
 */
export const PUBLIC_PROFILE_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type PublicProfileDay = typeof PUBLIC_PROFILE_DAYS[number];
export type PublicDayHours = { opens: string; closes: string; closesNextDay: boolean };
export type PublicWeeklyHours = Record<PublicProfileDay, PublicDayHours | null>;
export type PublicCoordinates = { latitude: number; longitude: number };

export type BranchPublicProfile = {
  addressEn: string | null;
  landmarkAr: string | null;
  landmarkEn: string | null;
  whatsapp: string | null;
  weeklyHours: PublicWeeklyHours | null;
  coordinates: PublicCoordinates | null;
};
export type BarberPublicProfile = {
  shortBioAr: string | null;
  shortBioEn: string | null;
  bioAr: string | null;
  bioEn: string | null;
  specialtyServiceIds: number[];
};
type Validation<T> = { ok: true; value: T } | { ok: false; field: string };

class InvalidPublicProfile extends Error {
  constructor(readonly field: string) { super('Invalid public profile field'); }
}
function fail(field: string): never { throw new InvalidPublicProfile(field); }
function record(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(field);
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) fail(field);
  return value as Record<string, unknown>;
}
function exactKeys(value: Record<string, unknown>, keys: readonly string[], field: string): void {
  if (Object.keys(value).some(key => !keys.includes(key))) fail(field);
}
function nullableText(value: unknown, max: number, field: string): string | null {
  if (value == null) return null;
  if (typeof value !== 'string') fail(field);
  // Plain public copy only; reject control/bidi overrides and markup delimiters.
  if (/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069<>]/u.test(value)) fail(field);
  const text = value.trim();
  if (text.length > max) fail(field);
  return text || null;
}
function nullableWhatsapp(value: unknown): string | null {
  const text = nullableText(value, 16, 'whatsapp');
  if (text !== null && !/^\+[1-9]\d{7,14}$/.test(text)) fail('whatsapp');
  return text;
}
function time(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) fail(field);
  return value;
}
function minutes(value: string): number {
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
}
function weeklyHours(value: unknown): PublicWeeklyHours | null {
  if (value == null) return null;
  const raw = record(value, 'weeklyHours');
  exactKeys(raw, PUBLIC_PROFILE_DAYS, 'weeklyHours');
  const hours = {} as PublicWeeklyHours;
  for (const day of PUBLIC_PROFILE_DAYS) {
    if (!Object.prototype.hasOwnProperty.call(raw, day)) fail('weeklyHours.' + day);
    if (raw[day] === null) { hours[day] = null; continue; }
    const entry = record(raw[day], 'weeklyHours.' + day);
    exactKeys(entry, ['opens', 'closes', 'closesNextDay'], 'weeklyHours.' + day);
    const opens = time(entry.opens, 'weeklyHours.' + day + '.opens');
    const closes = time(entry.closes, 'weeklyHours.' + day + '.closes');
    const closesNextDay = entry.closesNextDay;
    if (typeof closesNextDay !== 'boolean') fail('weeklyHours.' + day + '.closesNextDay');
    const duration = minutes(closes) + (closesNextDay ? 1440 : 0) - minutes(opens);
    if (duration <= 0 || duration > 1440) fail('weeklyHours.' + day);
    hours[day] = { opens, closes, closesNextDay };
  }
  // Do not publish overlapping display intervals, including Sunday-to-Monday.
  for (let i = 0; i < PUBLIC_PROFILE_DAYS.length; i++) {
    const today = hours[PUBLIC_PROFILE_DAYS[i]!];
    const next = hours[PUBLIC_PROFILE_DAYS[(i + 1) % 7]!];
    if (today?.closesNextDay && next && minutes(today.closes) > minutes(next.opens)) fail('weeklyHours.overlap');
  }
  return hours;
}
function coordinates(value: unknown): PublicCoordinates | null {
  if (value == null) return null;
  const raw = record(value, 'coordinates');
  exactKeys(raw, ['latitude', 'longitude'], 'coordinates');
  const { latitude, longitude } = raw;
  if (typeof latitude !== 'number' || !Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
      typeof longitude !== 'number' || !Number.isFinite(longitude) || Math.abs(longitude) > 180) fail('coordinates');
  return { latitude, longitude };
}
function validate<T>(fn: () => T): Validation<T> {
  try { return { ok: true, value: fn() }; }
  catch (err) {
    if (err instanceof InvalidPublicProfile) return { ok: false, field: err.field };
    throw err;
  }
}
export function validateBranchPublicProfile(input: unknown): Validation<BranchPublicProfile> {
  return validate(() => {
    const raw = record(input, 'profile');
    exactKeys(raw, ['addressEn', 'landmarkAr', 'landmarkEn', 'whatsapp', 'weeklyHours', 'coordinates'], 'profile');
    return {
      addressEn: nullableText(raw.addressEn, 256, 'addressEn'),
      landmarkAr: nullableText(raw.landmarkAr, 160, 'landmarkAr'),
      landmarkEn: nullableText(raw.landmarkEn, 160, 'landmarkEn'),
      whatsapp: nullableWhatsapp(raw.whatsapp),
      weeklyHours: weeklyHours(raw.weeklyHours),
      coordinates: coordinates(raw.coordinates),
    };
  });
}
export function validateBarberPublicProfile(input: unknown, allowedServiceIds: ReadonlySet<number>): Validation<BarberPublicProfile> {
  return validate(() => {
    const raw = record(input, 'profile');
    exactKeys(raw, ['shortBioAr', 'shortBioEn', 'bioAr', 'bioEn', 'specialtyServiceIds'], 'profile');
    const ids = raw.specialtyServiceIds ?? [];
    if (!Array.isArray(ids) || ids.length > 20) fail('specialtyServiceIds');
    const normalized: number[] = [];
    for (const id of ids) {
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || !allowedServiceIds.has(id)) fail('specialtyServiceIds');
      if (!normalized.includes(id)) normalized.push(id);
    }
    return {
      shortBioAr: nullableText(raw.shortBioAr, 160, 'shortBioAr'),
      shortBioEn: nullableText(raw.shortBioEn, 160, 'shortBioEn'),
      bioAr: nullableText(raw.bioAr, 500, 'bioAr'),
      bioEn: nullableText(raw.bioEn, 500, 'bioEn'),
      specialtyServiceIds: normalized,
    };
  });
}

/** A blank draft is permitted; a published record must contain useful copy.
 * Optional fields stay optional, and no factual content is manufactured. */
export function hasPublishablePublicProfileContent(profile: BranchPublicProfile | BarberPublicProfile): boolean {
  if ('specialtyServiceIds' in profile) {
    return Boolean(profile.shortBioAr || profile.shortBioEn || profile.bioAr || profile.bioEn || profile.specialtyServiceIds.length);
  }
  return Boolean(profile.addressEn || profile.landmarkAr || profile.landmarkEn || profile.whatsapp || profile.coordinates || profile.weeklyHours);
}

// Never accept arbitrary user-supplied navigation URLs. Derive the directions link
// exclusively from verified published coordinates; no API key or third-party request.
export function publicDirectionsUrl(point: PublicCoordinates): string {
  const verified = coordinates(point);
  if (!verified) fail('coordinates');
  return 'https://www.google.com/maps/dir/?api=1&destination=' +
    encodeURIComponent(verified.latitude + ',' + verified.longitude);
}

type BranchScope = { tenantId: string; branchId: number };
type BarberScope = BranchScope & { empId: number };
type Stored<S> = S & { published: boolean; profile: unknown; revision: number };
function sameBranch(a: BranchScope, b: BranchScope): boolean {
  return Boolean(a.tenantId && b.tenantId && a.tenantId.toLowerCase() === b.tenantId.toLowerCase() &&
    Number.isSafeInteger(a.branchId) && a.branchId > 0 && a.branchId === b.branchId);
}
function validRevision(value: number): boolean { return Number.isSafeInteger(value) && value > 0; }

/** The caller supplies only an already-authorized branch context and row. */
export function projectBranchPublicProfile(scope: BranchScope, row: Stored<BranchScope> | null) {
  if (!row || row.published !== true || !validRevision(row.revision) || !sameBranch(scope, row)) return null;
  const parsed = validateBranchPublicProfile(row.profile);
  if (!parsed.ok) return null;
  return { ...parsed.value, directionsUrl: parsed.value.coordinates ? publicDirectionsUrl(parsed.value.coordinates) : null };
}

/** No specialties survive if the current approved/eligible service set no longer includes them. */
export function projectBarberPublicProfile(scope: BarberScope, row: Stored<BarberScope> | null,
  allowedServiceIds: ReadonlySet<number>): BarberPublicProfile | null {
  if (!row || row.published !== true || !validRevision(row.revision) || !sameBranch(scope, row) ||
    !Number.isSafeInteger(scope.empId) || scope.empId <= 0 || row.empId !== scope.empId) return null;
  // Re-validate stored copy and filter formerly approved IDs that are no longer available.
  if (!row.profile || typeof row.profile !== 'object' || Array.isArray(row.profile)) return null;
  const rawIds = (row.profile as Record<string, unknown>).specialtyServiceIds;
  if (!Array.isArray(rawIds) || rawIds.length > 20) return null;
  const stored = validateBarberPublicProfile(row.profile, new Set(rawIds));
  if (!stored.ok) return null;
  return { ...stored.value, specialtyServiceIds: stored.value.specialtyServiceIds.filter(id => allowedServiceIds.has(id)) };
}
