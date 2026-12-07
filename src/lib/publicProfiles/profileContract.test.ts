import { describe, expect, it } from 'vitest';
import {
  PUBLIC_PROFILE_DAYS, validateBranchPublicProfile, validateBarberPublicProfile,
  projectBranchPublicProfile, projectBarberPublicProfile, publicDirectionsUrl,
  type PublicWeeklyHours,
} from './profileContract';

function gleemHours(): PublicWeeklyHours {
  return Object.fromEntries(PUBLIC_PROFILE_DAYS.map(day => [day, {
    opens: '11:30', closes: day === 'fri' ? '01:00' : '02:00', closesNextDay: true,
  }])) as PublicWeeklyHours;
}
const scope = { tenantId: 'tenant-a', branchId: 1 };
const barberScope = { ...scope, empId: 7 };
const services = new Set([9, 20]);

describe('branch public profile validation', () => {
  it('preserves overnight hours and Friday exception without altering booking schedule', () => {
    const result = validateBranchPublicProfile({
      addressEn: 'Mamdouh Abdel Razek St., Alexandria',
      landmarkAr: 'أمام نادي التجاريين',
      whatsapp: '+201012126899',
      weeklyHours: gleemHours(),
      coordinates: { latitude: 31.2399378, longitude: 29.9560969 },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.field);
    expect(result.value.weeklyHours?.fri).toEqual({ opens: '11:30', closes: '01:00', closesNextDay: true });
    expect(result.value.weeklyHours?.sat?.closes).toBe('02:00');
  });
  it('accepts Camp Caesar midnight as next day, not noon', () => {
    const hours = Object.fromEntries(PUBLIC_PROFILE_DAYS.map(day => [day, {
      opens: '13:00', closes: '00:00', closesNextDay: true,
    }]));
    expect(validateBranchPublicProfile({ weeklyHours: hours }).ok).toBe(true);
  });
  it('rejects incomplete weeks, invalid times, reversed day and overlaps', () => {
    const hours = gleemHours();
    expect(validateBranchPublicProfile({ weeklyHours: { mon: null } }).ok).toBe(false);
    expect(validateBranchPublicProfile({ weeklyHours: { ...hours, fri: { opens: '25:00', closes: '01:00', closesNextDay: true } } }).ok).toBe(false);
    expect(validateBranchPublicProfile({ weeklyHours: { ...hours, fri: { opens: '11:30', closes: '01:00', closesNextDay: false } } }).ok).toBe(false);
    expect(validateBranchPublicProfile({ weeklyHours: { ...hours, mon: { opens: '01:00', closes: '15:00', closesNextDay: false } } })).toEqual({ ok: false, field: 'weeklyHours.overlap' });
  });
  it('rejects arbitrary maps links, HTML, malformed contact and coordinate tampering', () => {
    for (const input of [
      { directionsUrl: 'https://evil.example' },
      { landmarkAr: '<script>bad</script>' },
      { whatsapp: '01012126899' },
      { coordinates: { latitude: 91, longitude: 29 } },
      { coordinates: { latitude: '31', longitude: 29 } },
      { coordinates: { latitude: NaN, longitude: 29 } },
      { addressEn: 'a'.repeat(257) },
      { published: true },
      { tenantId: 'foreign' },
    ]) expect(validateBranchPublicProfile(input).ok).toBe(false);
  });
  it('generates only an HTTPS Google Maps directions URL', () => {
    const url = new URL(publicDirectionsUrl({ latitude: 31.2399378, longitude: 29.9560969 }));
    expect(url.origin).toBe('https://www.google.com');
    expect(url.pathname).toBe('/maps/dir/');
    expect(url.searchParams.get('destination')).toBe('31.2399378,29.9560969');
  });
  it('does not project unpublished, foreign or invalid-revision profiles', () => {
    const profile = validateBranchPublicProfile({ weeklyHours: gleemHours() });
    if (!profile.ok) throw new Error(profile.field);
    const row = { ...scope, profile: profile.value, published: true, revision: 1 };
    expect(projectBranchPublicProfile(scope, row)?.weeklyHours?.fri?.closes).toBe('01:00');
    expect(projectBranchPublicProfile(scope, { ...row, published: false })).toBeNull();
    expect(projectBranchPublicProfile(scope, { ...row, tenantId: 'tenant-b' })).toBeNull();
    expect(projectBranchPublicProfile(scope, { ...row, branchId: 2 })).toBeNull();
    expect(projectBranchPublicProfile(scope, { ...row, revision: 0 })).toBeNull();
    expect(projectBranchPublicProfile(scope, row)).not.toHaveProperty('tenantId');
  });
});

describe('barber public profile validation', () => {
  it('accepts approved bilingual copy and deduplicates approved service IDs', () => {
    const result = validateBarberPublicProfile({ shortBioAr: 'متخصص في الفيد', shortBioEn: 'Fade specialist', specialtyServiceIds: [9, 9, 20] }, services);
    expect(result).toEqual({ ok: true, value: { shortBioAr: 'متخصص في الفيد', shortBioEn: 'Fade specialist', bioAr: null, bioEn: null, specialtyServiceIds: [9, 20] } });
  });
  it('rejects unknown IDs, coercion, private fields, oversized descriptions and injected markup', () => {
    for (const input of [
      { specialtyServiceIds: [99] }, { specialtyServiceIds: ['9'] },
      { specialtyServiceIds: [0] }, { specialtyServiceIds: Array(21).fill(9) },
      { phone: 'private' }, { salary: 1234 }, { bioAr: '<img src=x>' },
      { bioEn: 'a'.repeat(501) }, { empId: 7 },
    ]) expect(validateBarberPublicProfile(input, services).ok).toBe(false);
  });
  it('requires matching tenant, branch, employee and published revision; removes stale specialties', () => {
    const parsed = validateBarberPublicProfile({ specialtyServiceIds: [9,20] }, services);
    if (!parsed.ok) throw new Error(parsed.field);
    const row = { ...barberScope, profile: parsed.value, published: true, revision: 1 };
    expect(projectBarberPublicProfile(barberScope, row, new Set([9]))?.specialtyServiceIds).toEqual([9]);
    for (const foreign of [{ tenantId: 'b' }, { branchId: 2 }, { empId: 8 }, { published: false }, { revision: -1 }]) {
      expect(projectBarberPublicProfile(barberScope, { ...row, ...foreign }, services)).toBeNull();
    }
    expect(projectBarberPublicProfile(barberScope, row, services)).not.toHaveProperty('empId');
  });
  it('does not throw or expose corrupt stored specialties', () => {
    const parsed = validateBarberPublicProfile({}, services);
    if (!parsed.ok) throw new Error(parsed.field);
    const row = { ...barberScope, profile: { ...parsed.value, specialtyServiceIds: null as unknown as number[] }, published: true, revision: 1 };
    expect(projectBarberPublicProfile(barberScope, row, services)).toBeNull();
  });
});
