/**
 * CUT CLUB schools and universities (owner design, 2026-12-26/27).
 *
 * A student adds their school or university in CUT CLUB. The cashier checks the
 * student card at the POS; only then does the student count. Each school's
 * discount grows with its ACTIVE members (verified, card year not over, a paid
 * visit or the card check within the last `activeDays`).
 *
 * Owner's numbers: schools up to 40%, universities up to 15%. The student keeps
 * every other CUT CLUB reward (coins on what they pay, referrals, gems). The
 * salon is protected by three rules here, not by taking anything away:
 *  - a floor price per service: the discounted price never goes below it,
 *  - a cap in pounds per visit,
 *  - one service a visit, one discounted visit a day.
 * Coins are earned on the paid total after the discount (the cashier's own rule),
 * and the pricing engine never puts a coin voucher on top of the school discount
 * on the same service (one benefit per line).
 *
 * Pure: no database, no clock unless passed in.
 */

export type SchoolKind = 'SCHOOL' | 'UNIVERSITY';
export const SCHOOL_KINDS: readonly SchoolKind[] = ['SCHOOL', 'UNIVERSITY'];

/** [active members needed, percent off]. Sorted by members ascending. */
export type SchoolLevelStep = readonly [members: number, percent: number];

export type SchoolServiceRule = Readonly<{ proId: number; floorPrice: number }>;

export type SchoolKindConfig = Readonly<{
  levels: readonly SchoolLevelStep[];
  /** Most a single visit can save, in whole pounds. */
  capEgp: number;
}>;

export type SchoolConfig = Readonly<{
  kinds: Readonly<Record<SchoolKind, SchoolKindConfig>>;
  /** Services the school discount may go on, each with the lowest price the salon accepts. */
  services: readonly SchoolServiceRule[];
  /** A verified member counts while they visited (or were checked) within this many days. */
  activeDays: number;
  /** Members a school needs before its discount starts (stops one-person "schools"). */
  minMembersToOpen: number;
  /** Card checks one cashier may do in a Cairo day. */
  verificationsPerUserPerDay: number;
  /** Month-day (MM-DD) the academic year ends; a card check lasts until the next one. */
  academicYearEnds: string;
  /** Gems each active member gets when the school reaches a new level (0 = off). */
  levelUpGems: number;
  /** Universities are crews: one student founds a group and invites friends. */
  crew: CrewConfig;
}>;

/**
 * A university crew: every member the cashier checked adds percentPerMember to the whole
 * crew, up to maxMembers seats. Milestones are the crew's levels (level-up gems).
 */
export type CrewConfig = Readonly<{
  maxMembers: number;
  percentPerMember: number;
  /** Members (founder included) before the discount starts. */
  minMembersToOpen: number;
  milestones: readonly number[];
}>;

/** Names the cashier catalog uses for the two services the owner named (resolved to ids at read time). */
export const DEFAULT_SERVICE_NAMES: readonly { names: readonly string[]; floorPrice: number }[] = [
  { names: ['hair cut', 'haircut', 'حلاقة شعر', 'قص شعر'], floorPrice: 120 },
  { names: ['hair & beard', 'hair and beard', 'hair&beard', 'شعر ودقن', 'شعر و دقن', 'شعر وذقن'], floorPrice: 170 },
];

export const DEFAULT_SCHOOL_CONFIG: SchoolConfig = Object.freeze({
  kinds: Object.freeze({
    SCHOOL: Object.freeze({
      levels: Object.freeze([[5, 5], [10, 10], [20, 15], [30, 20], [45, 25], [60, 30], [80, 35], [100, 40]] as SchoolLevelStep[]),
      capEgp: 75,
    }),
    UNIVERSITY: Object.freeze({
      /** Not used for the percent (crews grow 1% a member); kept so old settings still parse. */
      levels: Object.freeze([[5, 3], [10, 5], [20, 8], [30, 10], [45, 12], [60, 15]] as SchoolLevelStep[]),
      capEgp: 50,
    }),
  }),
  services: Object.freeze([]) as readonly SchoolServiceRule[],
  activeDays: 60,
  minMembersToOpen: 5,
  verificationsPerUserPerDay: 15,
  academicYearEnds: '08-31',
  levelUpGems: 1,
  crew: Object.freeze({ maxMembers: 20, percentPerMember: 1, minMembersToOpen: 2, milestones: Object.freeze([5, 10, 15, 20]) }),
});

/** Hard ceilings an admin setting can never pass (owner: schools 40%; university crews 1% a member, 20 members). */
export const MAX_PERCENT: Readonly<Record<SchoolKind, number>> = { SCHOOL: 40, UNIVERSITY: 20 };
export const MAX_CREW_MEMBERS = 30;
export const MAX_CAP_EGP = 200;

const int = (v: unknown, min: number, max: number): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
};

function parseLevels(raw: unknown, kind: SchoolKind): SchoolLevelStep[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 12) return null;
  const out: SchoolLevelStep[] = [];
  for (const step of raw) {
    const members = int(Array.isArray(step) ? step[0] : (step as { members?: unknown })?.members, 1, 100000);
    const percent = int(Array.isArray(step) ? step[1] : (step as { percent?: unknown })?.percent, 1, MAX_PERCENT[kind]);
    if (members === null || percent === null) return null;
    const prev = out[out.length - 1];
    if (prev && (members <= prev[0] || percent < prev[1])) return null;
    out.push([members, percent]);
  }
  return out;
}

/** Admin settings, read defensively: anything invalid falls back to the default for that field. */
export function parseSchoolConfig(raw: unknown): SchoolConfig {
  let v: Record<string, unknown> = {};
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) v = parsed as Record<string, unknown>;
  } catch { /* default */ }
  const d = DEFAULT_SCHOOL_CONFIG;
  const kindsRaw = (v.kinds && typeof v.kinds === 'object' ? v.kinds : {}) as Record<string, Record<string, unknown> | undefined>;
  const kinds = {} as Record<SchoolKind, SchoolKindConfig>;
  for (const k of SCHOOL_KINDS) {
    const r = kindsRaw[k] ?? {};
    kinds[k] = {
      levels: parseLevels(r.levels, k) ?? d.kinds[k].levels,
      capEgp: int(r.capEgp, 1, MAX_CAP_EGP) ?? d.kinds[k].capEgp,
    };
  }
  const services: SchoolServiceRule[] = [];
  if (Array.isArray(v.services)) {
    for (const s of v.services.slice(0, 20)) {
      const proId = int((s as { proId?: unknown })?.proId, 1, 2_000_000_000);
      const floorPrice = int((s as { floorPrice?: unknown })?.floorPrice, 0, 100000);
      if (proId !== null && floorPrice !== null && !services.some((x) => x.proId === proId)) services.push({ proId, floorPrice });
    }
  }
  const ends = typeof v.academicYearEnds === 'string' && /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(v.academicYearEnds)
    ? v.academicYearEnds : d.academicYearEnds;
  return {
    kinds,
    services: v.services === undefined ? d.services : services,
    activeDays: int(v.activeDays, 7, 365) ?? d.activeDays,
    minMembersToOpen: int(v.minMembersToOpen, 1, 100) ?? d.minMembersToOpen,
    verificationsPerUserPerDay: int(v.verificationsPerUserPerDay, 1, 200) ?? d.verificationsPerUserPerDay,
    academicYearEnds: ends,
    levelUpGems: int(v.levelUpGems, 0, 5) ?? d.levelUpGems,
    crew: parseCrew(v.crew),
  };
}

function parseCrew(raw: unknown): CrewConfig {
  const d = DEFAULT_SCHOOL_CONFIG.crew;
  const r = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const percentPerMember = int(r.percentPerMember, 1, 5) ?? d.percentPerMember;
  const maxMembers = Math.min(int(r.maxMembers, 2, MAX_CREW_MEMBERS) ?? d.maxMembers, Math.floor(MAX_PERCENT.UNIVERSITY / percentPerMember));
  const minMembersToOpen = Math.min(maxMembers, int(r.minMembersToOpen, 1, MAX_CREW_MEMBERS) ?? d.minMembersToOpen);
  let milestones: number[] = [];
  if (Array.isArray(r.milestones)) {
    for (const m of r.milestones.slice(0, 10)) {
      const n = int(m, 2, maxMembers);
      if (n === null || (milestones.length && n <= milestones[milestones.length - 1]!)) { milestones = []; break; }
      milestones.push(n);
    }
  }
  if (milestones.length === 0) milestones = d.milestones.filter((m) => m <= maxMembers);
  return { maxMembers, percentPerMember, minMembersToOpen, milestones };
}

/** Where a university crew stands: percent grows one step per counted member, levels are milestones. */
export function crewLevelFor(activeMembers: number, crew: CrewConfig): SchoolLevel {
  const raw = Number.isSafeInteger(activeMembers) && activeMembers > 0 ? activeMembers : 0;
  const n = Math.min(raw, crew.maxMembers);
  const open = n >= crew.minMembersToOpen;
  const percent = open ? n * crew.percentPerMember : 0;
  const levelAt = (members: number) => crew.milestones.filter((m) => m <= members).length;
  const level = open ? levelAt(n) : 0;
  let next: SchoolLevel['next'] = null;
  if (n < crew.maxMembers) {
    const members = Math.max(n + 1, crew.minMembersToOpen);
    next = { level: levelAt(members), members, percent: members * crew.percentPerMember, membersNeeded: members - n };
  }
  return { level, percent, activeMembers: raw, open, next, maxPercent: crew.maxMembers * crew.percentPerMember };
}

export type SchoolLevel = Readonly<{
  /** 0 = not open yet. 1 = first step. */
  level: number;
  percent: number;
  activeMembers: number;
  open: boolean;
  next: Readonly<{ level: number; members: number; percent: number; membersNeeded: number }> | null;
  maxPercent: number;
}>;

/** Where a school stands with this many active members. */
export function schoolLevelFor(kind: SchoolKind, activeMembers: number, config: SchoolConfig): SchoolLevel {
  if (kind === 'UNIVERSITY') return crewLevelFor(activeMembers, config.crew);
  const levels = config.kinds[kind].levels;
  const n = Number.isSafeInteger(activeMembers) && activeMembers > 0 ? activeMembers : 0;
  const open = n >= config.minMembersToOpen;
  let level = 0;
  let percent = 0;
  if (open) levels.forEach(([members, p], i) => { if (n >= members) { level = i + 1; percent = p; } });
  const nextIdx = levels.findIndex(([members], i) => i >= level && members > n);
  const nextStep = nextIdx >= 0 ? levels[nextIdx] : undefined;
  const needFor = (members: number) => Math.max(members, config.minMembersToOpen);
  const next = nextStep
    ? { level: nextIdx + 1, members: needFor(nextStep[0]), percent: nextStep[1], membersNeeded: Math.max(1, needFor(nextStep[0]) - n) }
    : null;
  return { level, percent, activeMembers: n, open, next, maxPercent: levels[levels.length - 1]?.[1] ?? 0 };
}

/**
 * Pounds off one service: the percent, then the cap per visit, then the floor price.
 * Whole pounds, rounded half up; never negative, never more than the price.
 */
export function schoolDiscountAmount(input: { listPrice: number; percent: number; capEgp: number; floorPrice: number }): number {
  const price = Math.max(0, Math.round(Number(input.listPrice) || 0));
  const pct = Math.max(0, Math.min(100, Number(input.percent) || 0));
  if (price <= 0 || pct <= 0) return 0;
  const byPercent = Math.round((price * pct) / 100);
  const byCap = Math.max(0, Math.floor(Number(input.capEgp) || 0));
  const byFloor = Math.max(0, price - Math.max(0, Math.round(Number(input.floorPrice) || 0)));
  return Math.max(0, Math.min(byPercent, byCap, byFloor, price));
}

export type SchoolLineChoice = Readonly<{ lineId: string; proId: number; listPrice: number; amount: number }>;

/**
 * The one line the school discount goes on: an eligible single-unit service line
 * where it saves the most (first such line on a tie).
 */
export function pickSchoolLine(
  lines: readonly { lineId: string; proId: number; listPrice: number; qty: number }[],
  input: { percent: number; capEgp: number; services: readonly SchoolServiceRule[] },
): SchoolLineChoice | null {
  let best: SchoolLineChoice | null = null;
  for (const l of lines) {
    if (l.qty !== 1) continue;
    const rule = input.services.find((s) => s.proId === l.proId);
    if (!rule) continue;
    const amount = schoolDiscountAmount({ listPrice: l.listPrice, percent: input.percent, capEgp: input.capEgp, floorPrice: rule.floorPrice });
    if (amount > 0 && (!best || amount > best.amount)) best = { lineId: l.lineId, proId: l.proId, listPrice: Math.round(l.listPrice), amount };
  }
  return best;
}

/** Arabic + Latin folding so «مدرسة الإسكندرية للغات» and «الاسكندريه للغات» meet. */
export function schoolNameKey(name: string): string {
  let s = String(name ?? '').normalize('NFKC').toLowerCase();
  s = s.replace(/[\u064B-\u065F\u0670\u0640]/g, '');
  s = s.replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي');
  s = s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const stop = new Set(['مدرسه', 'مدارس', 'جامعه', 'كليه', 'معهد', 'ال', 'school', 'schools', 'university', 'univ', 'college', 'the', 'of']);
  const words = s.split(' ').filter((w) => w && !stop.has(w)).map((w) => (w.startsWith('ال') && w.length > 3 ? w.slice(2) : w));
  return words.join(' ').slice(0, 160);
}

/** Clean a school name for display: trimmed, single spaces, 2..120 characters, letters required. */
export function cleanSchoolName(name: unknown): string | null {
  const s = String(name ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
  if (s.length < 3 || s.length > 120) return null;
  if (!/\p{L}/u.test(s)) return null;
  if (/https?:|www\.|[<>{}]/i.test(s)) return null;
  return s;
}

/** Student card number as typed by the cashier: letters and digits only, 3..30 of them. */
export function normalizeCardNumber(raw: unknown): string | null {
  const s = String(raw ?? '').normalize('NFKC').toUpperCase()
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[^A-Z0-9]/g, '');
  return s.length >= 3 && s.length <= 30 ? s : null;
}

/** YYYY-MM-DD of an instant in Cairo. */
export function cairoDay(at: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

/** The next academic-year end on or after the given Cairo day. */
export function academicYearEnd(todayCairo: string, monthDay: string): string {
  const year = Number(todayCairo.slice(0, 4));
  const thisYear = `${year}-${monthDay}`;
  return todayCairo <= thisYear ? thisYear : `${year + 1}-${monthDay}`;
}

/** Levels a school passed between two active counts (for level-up gems), highest last. */
export function newLevelsReached(previousMax: number, now: SchoolLevel): number[] {
  const out: number[] = [];
  for (let l = Math.max(0, previousMax) + 1; l <= now.level; l++) out.push(l);
  return out;
}

export const kindLabelAr = (k: SchoolKind) => (k === 'UNIVERSITY' ? 'جروب جامعة' : 'مدرسة');

/** Members before a school or crew's discount starts. */
export const minMembersFor = (k: SchoolKind, config: SchoolConfig) => (k === 'UNIVERSITY' ? config.crew.minMembersToOpen : config.minMembersToOpen);

/** Crew names live as «crew · university» in NameAr, and the invite code as NameKey «crew:CODE». */
export const CREW_KEY_PREFIX = 'crew:';
const CREW_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function newCrewCode(random: (n: number) => Uint8Array): string {
  const bytes = random(6);
  return Array.from(bytes, (b) => CREW_ALPHABET[b % CREW_ALPHABET.length]).join('');
}
export function normalizeCrewCode(raw: unknown): string | null {
  const s = String(raw ?? '').normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return /^[A-Z2-9]{6}$/.test(s) && [...s].every((ch) => CREW_ALPHABET.includes(ch)) ? s : null;
}
export function crewDisplayName(crewName: string, university: string): string {
  return `${crewName} · ${university}`.slice(0, 120);
}
export function splitCrewName(nameAr: string): { crew: string; university: string } {
  const i = nameAr.indexOf(' · ');
  return i < 0 ? { crew: nameAr, university: '' } : { crew: nameAr.slice(0, i), university: nameAr.slice(i + 3) };
}
/** Crew name: 2..40 characters, letters required, no links. */
export function cleanCrewName(name: unknown): string | null {
  const s = String(name ?? '').normalize('NFKC').replace(/·/g, ' ').replace(/\s+/g, ' ').trim();
  if (s.length < 2 || s.length > 40 || !/\p{L}/u.test(s) || /https?:|www\.|[<>{}]/i.test(s)) return null;
  return s;
}
