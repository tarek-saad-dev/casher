import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SCHOOL_CONFIG, MAX_PERCENT, academicYearEnd, cleanCrewName, crewDisplayName, crewLevelFor, newCrewCode, normalizeCrewCode, splitCrewName, cleanSchoolName, newLevelsReached, normalizeCardNumber,
  parseSchoolConfig, pickSchoolLine, schoolDiscountAmount, schoolLevelFor, schoolNameKey,
} from '../schoolRules';

const cfg = { ...DEFAULT_SCHOOL_CONFIG, services: [{ proId: 7, floorPrice: 120 }, { proId: 9, floorPrice: 170 }] };

describe('school levels', () => {
  it('stays closed below the opening count and climbs by the owner steps', () => {
    expect(schoolLevelFor('SCHOOL', 4, cfg)).toMatchObject({ open: false, level: 0, percent: 0 });
    expect(schoolLevelFor('SCHOOL', 5, cfg)).toMatchObject({ open: true, level: 1, percent: 5 });
    expect(schoolLevelFor('SCHOOL', 19, cfg)).toMatchObject({ level: 2, percent: 10, next: { members: 20, percent: 15, membersNeeded: 1 } });
    expect(schoolLevelFor('SCHOOL', 150, cfg)).toMatchObject({ level: 8, percent: 40, next: null });
    expect(schoolLevelFor('UNIVERSITY', 500, cfg)).toMatchObject({ percent: 20, next: null, maxPercent: 20 });
  });
  it('tells a closed school how many it needs to open', () => {
    expect(schoolLevelFor('SCHOOL', 2, cfg).next).toMatchObject({ level: 1, members: 5, membersNeeded: 3 });
  });
  it('lists every level passed for the level-up gems', () => {
    expect(newLevelsReached(1, schoolLevelFor('SCHOOL', 20, cfg))).toEqual([2, 3]);
    expect(newLevelsReached(3, schoolLevelFor('SCHOOL', 20, cfg))).toEqual([]);
  });
});

describe('school discount amount', () => {
  it('takes the smallest of percent, cap and floor', () => {
    expect(schoolDiscountAmount({ listPrice: 180, percent: 40, capEgp: 75, floorPrice: 120 })).toBe(60); // floor
    expect(schoolDiscountAmount({ listPrice: 180, percent: 40, capEgp: 75, floorPrice: 0 })).toBe(72); // percent
    expect(schoolDiscountAmount({ listPrice: 250, percent: 40, capEgp: 75, floorPrice: 170 })).toBe(75); // cap and floor tie
    expect(schoolDiscountAmount({ listPrice: 180, percent: 15, capEgp: 40, floorPrice: 120 })).toBe(27);
    expect(schoolDiscountAmount({ listPrice: 100, percent: 40, capEgp: 75, floorPrice: 120 })).toBe(0);
  });
  it('picks one eligible single-unit line, the one that saves most', () => {
    const lines = [
      { lineId: 'a', proId: 7, listPrice: 180, qty: 1 },
      { lineId: 'b', proId: 9, listPrice: 250, qty: 1 },
      { lineId: 'c', proId: 3, listPrice: 700, qty: 1 },
    ];
    expect(pickSchoolLine(lines, { percent: 40, capEgp: 75, services: cfg.services })).toMatchObject({ lineId: 'b', amount: 75 });
    expect(pickSchoolLine([{ lineId: 'a', proId: 7, listPrice: 180, qty: 2 }], { percent: 40, capEgp: 75, services: cfg.services })).toBeNull();
    expect(pickSchoolLine([{ lineId: 'c', proId: 3, listPrice: 700, qty: 1 }], { percent: 40, capEgp: 75, services: cfg.services })).toBeNull();
  });
});

describe('settings', () => {
  it('never lets a setting pass the owner ceilings', () => {
    const c = parseSchoolConfig({ kinds: { SCHOOL: { levels: [[5, 50]], capEgp: 75 }, UNIVERSITY: { levels: [[5, 30]], capEgp: 40 } }, crew: { maxMembers: 30, percentPerMember: 2 } });
    expect(c.kinds.SCHOOL.levels).toEqual(DEFAULT_SCHOOL_CONFIG.kinds.SCHOOL.levels);
    expect(c.kinds.UNIVERSITY.levels).toEqual(DEFAULT_SCHOOL_CONFIG.kinds.UNIVERSITY.levels);
    expect(MAX_PERCENT).toEqual({ SCHOOL: 40, UNIVERSITY: 20 });
    expect(c.crew.maxMembers * c.crew.percentPerMember).toBeLessThanOrEqual(20);
  });
  it('keeps valid fields and drops bad ones', () => {
    const c = parseSchoolConfig(JSON.stringify({ activeDays: 3, minMembersToOpen: 8, services: [{ proId: 7, floorPrice: 130 }, { proId: 7, floorPrice: 1 }, { proId: -1 }] }));
    expect(c.activeDays).toBe(60);
    expect(c.minMembersToOpen).toBe(8);
    expect(c.services).toEqual([{ proId: 7, floorPrice: 130 }]);
    expect(parseSchoolConfig('not json').kinds.SCHOOL.capEgp).toBe(75);
  });
  it('rejects levels that go down', () => {
    expect(parseSchoolConfig({ kinds: { SCHOOL: { levels: [[5, 10], [10, 5]] } } }).kinds.SCHOOL.levels).toEqual(DEFAULT_SCHOOL_CONFIG.kinds.SCHOOL.levels);
  });
});

describe('names and cards', () => {
  it('folds spellings of the same school together', () => {
    expect(schoolNameKey('مدرسة الإسكندرية للغات')).toBe(schoolNameKey('الاسكندريه للغات'));
    expect(schoolNameKey('جامعة الإسكندرية')).toBe(schoolNameKey('الأسكندرية'));
    expect(schoolNameKey('Alexandria University')).toBe('alexandria');
  });
  it('refuses links and empty names', () => {
    expect(cleanSchoolName('  مدرسة   النصر  ')).toBe('مدرسة النصر');
    expect(cleanSchoolName('www.x.com')).toBeNull();
    expect(cleanSchoolName('12')).toBeNull();
  });
  it('reads card numbers with Arabic digits and spaces', () => {
    expect(normalizeCardNumber('٢٠٢٤ ٥٥-١٢')).toBe('20245512');
    expect(normalizeCardNumber('ab')).toBeNull();
  });
  it('ends a card check at the next academic year end', () => {
    expect(academicYearEnd('2026-12-27', '08-31')).toBe('2027-08-31');
    expect(academicYearEnd('2027-05-01', '08-31')).toBe('2027-08-31');
    expect(academicYearEnd('2027-08-31', '08-31')).toBe('2027-08-31');
  });
});

describe('university crews', () => {
  const crew = DEFAULT_SCHOOL_CONFIG.crew;
  it('adds 1% a member from two members, up to 20 members and 20%', () => {
    expect(crewLevelFor(1, crew)).toMatchObject({ open: false, percent: 0, next: { members: 2, percent: 2, membersNeeded: 1 } });
    expect(crewLevelFor(2, crew)).toMatchObject({ open: true, percent: 2, level: 0, next: { members: 3, percent: 3 } });
    expect(crewLevelFor(5, crew)).toMatchObject({ percent: 5, level: 1 });
    expect(crewLevelFor(20, crew)).toMatchObject({ percent: 20, level: 4, next: null, maxPercent: 20 });
    expect(crewLevelFor(25, crew)).toMatchObject({ percent: 20 });
  });
  it('gives level-up gems only at the milestones', () => {
    expect(newLevelsReached(0, crewLevelFor(4, crew))).toEqual([]);
    expect(newLevelsReached(0, crewLevelFor(10, crew))).toEqual([1, 2]);
  });
  it('makes and reads invite codes', () => {
    const code = newCrewCode((n) => new Uint8Array(n).map((_, i) => i * 7));
    expect(code).toMatch(/^[A-Z2-9]{6}$/);
    expect(normalizeCrewCode(' ' + code.toLowerCase() + ' ')).toBe(code);
    expect(normalizeCrewCode('ABC10O')).toBeNull();
    expect(normalizeCrewCode('ABC')).toBeNull();
  });
  it('keeps crew and university names apart', () => {
    expect(splitCrewName(crewDisplayName('شلة الهندسة', 'جامعة طنطا'))).toEqual({ crew: 'شلة الهندسة', university: 'جامعة طنطا' });
    expect(cleanCrewName('  شلة · الهندسة ')).toBe('شلة الهندسة');
    expect(cleanCrewName('https://x.co')).toBeNull();
  });
});
