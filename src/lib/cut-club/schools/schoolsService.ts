import 'server-only';
import { createHash, randomBytes } from 'crypto';
import { getPool, sql } from '@/lib/db';
import { companyInvoicePredicate } from '@/lib/reports/companyInvoiceScope';
import {
  CREW_KEY_PREFIX, DEFAULT_SERVICE_NAMES, academicYearEnd, cairoDay, cleanCrewName, cleanSchoolName, crewDisplayName,
  minMembersFor, newCrewCode, newLevelsReached, normalizeCardNumber, normalizeCrewCode,
  parseSchoolConfig, pickSchoolLine, schoolLevelFor, schoolNameKey, splitCrewName,
  type SchoolConfig, type SchoolKind, type SchoolLevel, type SchoolServiceRule,
} from './schoolRules';

/**
 * Database side of CUT CLUB schools (migration 058). Switch: CUT_CLUB_SCHOOLS_ENABLED=true.
 * Identity: the website passes only the member's session (resolved by the caller to a
 * client id); the POS passes the client the cashier selected. Card numbers are never
 * stored, only a hash, so the same card can't be checked onto two accounts.
 */
export { schoolsEnabled } from './schoolsFlag';

export class SchoolError extends Error {
  constructor(public code: string, public status = 400, message?: string) { super(message ?? code); }
}

type Db = Awaited<ReturnType<typeof getPool>>;
type Runner = { request(): InstanceType<typeof sql.Request> };

const CONFIG_TTL_MS = 60_000;
const COUNTS_TTL_MS = 60_000;
const configCache = new Map<string, { at: number; config: SchoolConfig; names: Map<number, string> }>();
const countsCache = new Map<string, { at: number; counts: Map<number, number> }>();
export function invalidateSchoolCaches(): void { configCache.clear(); countsCache.clear(); }

/** Settings row (or defaults), with the two default services resolved by name when none are set. */
export async function readSchoolConfig(tenantId: string, db?: Db): Promise<{ config: SchoolConfig; serviceNames: Map<number, string> }> {
  const hit = configCache.get(tenantId);
  if (hit && Date.now() - hit.at < CONFIG_TTL_MS) return { config: hit.config, serviceNames: hit.names };
  const pool = db ?? await getPool();
  const r = await pool.request().input('t', sql.UniqueIdentifier, tenantId)
    .query<{ ConfigJson: string }>(`SELECT TOP (1) ConfigJson FROM dbo.CutClubSchoolSettings WHERE TenantId=@t`);
  let config = parseSchoolConfig(r.recordset[0]?.ConfigJson ?? '{}');
  const svc = await pool.request().input('t', sql.UniqueIdentifier, tenantId).query<{ ProID: number; ProName: string | null; ProNameAr: string | null }>(`
    SELECT ProID, ProName, ProNameAr FROM dbo.TblPro WHERE TenantId=@t AND ISNULL(SPrice1,0)>0`);
  const names = new Map<number, string>();
  for (const p of svc.recordset as { ProID: number; ProName: string | null; ProNameAr: string | null }[]) names.set(Number(p.ProID), String(p.ProNameAr || p.ProName || '').trim());
  if (!r.recordset[0] || config.services.length === 0) {
    const fold = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
    const resolved: SchoolServiceRule[] = [];
    for (const d of DEFAULT_SERVICE_NAMES) {
      const hitRow = (svc.recordset as { ProID: number; ProName: string | null; ProNameAr: string | null }[]).find((p) => [p.ProName, p.ProNameAr].some((n) => n && d.names.includes(fold(n))));
      if (hitRow && !resolved.some((x) => x.proId === Number(hitRow.ProID))) resolved.push({ proId: Number(hitRow.ProID), floorPrice: d.floorPrice });
    }
    if (!r.recordset[0]) config = { ...config, services: resolved };
  }
  configCache.set(tenantId, { at: Date.now(), config, names });
  return { config, serviceNames: names };
}

export async function saveSchoolConfig(tenantId: string, userId: number, raw: unknown): Promise<SchoolConfig> {
  const config = parseSchoolConfig(raw);
  const json = JSON.stringify(config);
  const pool = await getPool();
  await pool.request().input('t', sql.UniqueIdentifier, tenantId).input('j', sql.NVarChar(4000), json).input('u', sql.Int, userId)
    .query(`
      UPDATE dbo.CutClubSchoolSettings SET ConfigJson=@j, UpdatedByUserID=@u, UpdatedAtUtc=SYSUTCDATETIME() WHERE TenantId=@t;
      IF @@ROWCOUNT=0 INSERT dbo.CutClubSchoolSettings(TenantId,ConfigJson,UpdatedByUserID) VALUES(@t,@j,@u);`);
  invalidateSchoolCaches();
  return config;
}

/** Active members per school: verified, card year not over, and a paid visit or a card check within activeDays. */
export async function readActiveCounts(tenantId: string, activeDays: number, now = new Date(), db?: Runner, fresh = false): Promise<Map<number, number>> {
  const key = tenantId + '|' + activeDays + '|' + cairoDay(now);
  const hit = countsCache.get(key);
  if (!fresh && hit && Date.now() - hit.at < COUNTS_TTL_MS) return hit.counts;
  const runner = db ?? await getPool();
  const r = await runner.request()
    .input('t', sql.UniqueIdentifier, tenantId).input('days', sql.Int, activeDays).input('today', sql.Date, cairoDay(now))
    .query<{ SchoolID: number; Active: number }>(`
      SELECT m.SchoolID, COUNT_BIG(*) AS Active
      FROM dbo.CutClubSchoolMember m
      WHERE m.TenantId=@t AND m.Status=N'VERIFIED' AND m.ExpiresOn>=@today
        AND (m.VerifiedAtUtc>=DATEADD(DAY,-@days,SYSUTCDATETIME())
          OR EXISTS(SELECT 1 FROM dbo.TblinvServHead h
                    WHERE h.ClientID=m.ClientID AND h.invType=N'مبيعات'
                      AND h.invDate>=DATEADD(DAY,-@days,@today) AND ${companyInvoicePredicate('h')}))
      GROUP BY m.SchoolID`);
  const counts = new Map<number, number>();
  for (const row of r.recordset as { SchoolID: number; Active: number }[]) counts.set(Number(row.SchoolID), Number(row.Active));
  countsCache.set(key, { at: Date.now(), counts });
  return counts;
}

type SchoolRow = { SchoolID: number; Kind: SchoolKind; NameAr: string; Status: string; MaxLevelReached: number; MergedIntoID: number | null };
export type SchoolSummary = Readonly<{ id: number; kind: SchoolKind; name: string; status: string; level: SchoolLevel }>;

const summarize = (row: SchoolRow, counts: Map<number, number>, config: SchoolConfig): SchoolSummary => ({
  id: Number(row.SchoolID), kind: row.Kind, name: row.NameAr, status: row.Status,
  level: schoolLevelFor(row.Kind, counts.get(Number(row.SchoolID)) ?? 0, config),
});

export async function searchSchools(tenantId: string, q: string, kind: SchoolKind | null, limit = 10, includeCrews = false): Promise<SchoolSummary[]> {
  if (!includeCrews && kind === 'UNIVERSITY') return [];
  const key = schoolNameKey(q);
  const pool = await getPool();
  const { config } = await readSchoolConfig(tenantId, pool);
  const r = await pool.request().input('t', sql.UniqueIdentifier, tenantId).input('k', sql.NVarChar(160), key)
    .input('kind', sql.NVarChar(10), kind).input('take', sql.Int, Math.min(25, Math.max(1, limit))).input('crews', sql.Bit, includeCrews ? 1 : 0)
    .query<SchoolRow & { Aliases: string | null }>(`
      SELECT TOP (@take) SchoolID, Kind, NameAr, Status, MaxLevelReached, MergedIntoID, Aliases
      FROM dbo.CutClubSchool
      WHERE TenantId=@t AND Status IN(N'ACTIVE',N'PENDING') AND (@kind IS NULL OR Kind=@kind)
        AND (@crews=1 OR Kind=N'SCHOOL')
        AND (@k=N'' OR NameKey LIKE N'%'+@k+N'%' OR ISNULL(Aliases,N'') LIKE N'%'+@k+N'%')
      ORDER BY CASE WHEN NameKey=@k THEN 0 ELSE 1 END, CASE Status WHEN N'ACTIVE' THEN 0 ELSE 1 END, NameAr`);
  const counts = await readActiveCounts(tenantId, config.activeDays);
  return (r.recordset as SchoolRow[]).map((row) => summarize(row, counts, config))
    .sort((a: SchoolSummary, b: SchoolSummary) => b.level.activeMembers - a.level.activeMembers);
}

/** Top schools of one kind by active members, for the website board. */
export async function schoolBoard(tenantId: string, kind: SchoolKind, limit = 10): Promise<SchoolSummary[]> {
  const pool = await getPool();
  const { config } = await readSchoolConfig(tenantId, pool);
  const counts = await readActiveCounts(tenantId, config.activeDays);
  const ids = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
  if (ids.length === 0) return [];
  const r = await pool.request().input('t', sql.UniqueIdentifier, tenantId).input('kind', sql.NVarChar(10), kind)
    .query<SchoolRow>(`SELECT SchoolID, Kind, NameAr, Status, MaxLevelReached, MergedIntoID FROM dbo.CutClubSchool
      WHERE TenantId=@t AND Kind=@kind AND Status IN(N'ACTIVE',N'PENDING')`);
  const byId = new Map((r.recordset as SchoolRow[]).map((x) => [Number(x.SchoolID), x] as const));
  return ids.filter((id) => byId.has(id)).slice(0, limit).map((id) => summarize(byId.get(id)!, counts, config));
}

export type MemberStanding = Readonly<{
  status: 'NONE' | 'PENDING' | 'VERIFIED' | 'EXPIRED';
  school: SchoolSummary | null;
  expiresOn: string | null;
  /** First names of active members, for the seats (no surnames, no phones). */
  seats: readonly string[];
  board: readonly { id: number; name: string; activeMembers: number; percent: number; mine: boolean }[];
  /** Services the discount goes on (names only: floor prices stay inside the salon). */
  services: readonly { proId: number; name: string }[];
  capEgp: number | null;
  /** University crews only: the invite code, the founder and every seat (checked or waiting). */
  crew: CrewStanding | null;
}>;

/**
 * COUNTS: card checked and visited lately, so it adds to the crew's percent.
 * IDLE: card checked but no visit within the active window (doesn't add until the next visit).
 * WAITING: joined, the cashier hasn't seen the card yet.
 * RENEW: last year's card check ended; show this year's card.
 */
export type CrewSeatState = 'COUNTS' | 'IDLE' | 'WAITING' | 'RENEW';
export type CrewSeat = Readonly<{ memberId: number | null; name: string; checked: boolean; state: CrewSeatState; founder: boolean; me: boolean }>;
export type CrewStanding = Readonly<{
  code: string; crewName: string; university: string; isFounder: boolean;
  maxMembers: number; percentPerMember: number; minMembersToOpen: number; milestones: readonly number[];
  /** Waiting plus currently checked members (the ones that hold a seat). */
  seatsTaken: number;
  members: readonly CrewSeat[];
}>;


const firstName = (name: unknown) => String(name ?? '').trim().split(/\s+/)[0]?.slice(0, 20) ?? '';

/** The member's school, its level and its board. Read only. */
export async function readMemberStanding(tenantId: string, clientId: number, now = new Date()): Promise<MemberStanding> {
  const pool = await getPool();
  const { config, serviceNames } = await readSchoolConfig(tenantId, pool);
  const m = await pool.request().input('t', sql.UniqueIdentifier, tenantId).input('c', sql.Int, clientId)
    .query<SchoolRow & { MStatus: string; ExpiresOn: Date | string | null }>(`
      SELECT TOP (1) s.SchoolID, s.Kind, s.NameAr, s.Status, s.MaxLevelReached, s.MergedIntoID, m.Status AS MStatus,
             CONVERT(char(10), m.ExpiresOn, 23) AS ExpiresOn
      FROM dbo.CutClubSchoolMember m JOIN dbo.CutClubSchool s ON s.SchoolID=m.SchoolID AND s.TenantId=m.TenantId
      WHERE m.TenantId=@t AND m.ClientID=@c AND m.Status IN(N'PENDING',N'VERIFIED')
      ORDER BY m.MemberID DESC`);
  const services = config.services.map((s) => ({ proId: s.proId, name: serviceNames.get(s.proId) ?? '' }));
  const row = m.recordset[0];
  if (!row) return { status: 'NONE', school: null, expiresOn: null, seats: [], board: [], services, capEgp: null, crew: null };
  const counts = await readActiveCounts(tenantId, config.activeDays, now);
  const school = summarize(row, counts, config);
  const today = cairoDay(now);
  const expires = row.ExpiresOn ? String(row.ExpiresOn).slice(0, 10) : null;
  const status = row.MStatus === 'VERIFIED' ? (expires && expires >= today ? 'VERIFIED' : 'EXPIRED') : 'PENDING';
  const seatsQ = await pool.request().input('t', sql.UniqueIdentifier, tenantId).input('s', sql.Int, school.id)
    .input('today', sql.Date, today).input('days', sql.Int, config.activeDays)
    .query<{ ClientName: string | null }>(`
      SELECT TOP (120) c.ClientName
      FROM dbo.CutClubSchoolMember m JOIN dbo.TblClient c ON c.ClientID=m.ClientID AND c.TenantId=m.TenantId
      WHERE m.TenantId=@t AND m.SchoolID=@s AND m.Status=N'VERIFIED' AND m.ExpiresOn>=@today
        AND (m.VerifiedAtUtc>=DATEADD(DAY,-@days,SYSUTCDATETIME())
          OR EXISTS(SELECT 1 FROM dbo.TblinvServHead h WHERE h.ClientID=m.ClientID AND h.invType=N'مبيعات'
                    AND h.invDate>=DATEADD(DAY,-@days,@today) AND ${companyInvoicePredicate('h')}))
      ORDER BY m.VerifiedAtUtc`);
  const board = (await schoolBoard(tenantId, school.kind, 10)).map((b) => ({
    id: b.id, name: b.name, activeMembers: b.level.activeMembers, percent: b.level.percent, mine: b.id === school.id,
  }));
  const crew = school.kind === 'UNIVERSITY' ? await readCrew(pool, tenantId, school.id, clientId, config, now) : null;
  return {
    status, school, expiresOn: expires,
    seats: (seatsQ.recordset as { ClientName: string | null }[]).map((x) => firstName(x.ClientName)).filter(Boolean),
    board, services, capEgp: config.kinds[school.kind].capEgp, crew,
  };
}

type CrewRow = { MemberID: number; ClientID: number; Status: string; ClientName: string | null; Checked: number; Active: number };

/**
 * Everyone in a crew: waiting members, checked ones, and checked ones whose card year ended (they still
 * belong, they only stop counting). A seat is taken by a waiting or currently checked member.
 */
async function crewRows(runner: Runner, tenantId: string, crewId: number, today: string, activeDays: number) {
  const r = await runner.request().input('t', sql.UniqueIdentifier, tenantId).input('s', sql.Int, crewId).input('today', sql.Date, today)
    .input('days', sql.Int, activeDays)
    .query<CrewRow>(`
      SELECT m.MemberID, m.ClientID, m.Status, c.ClientName,
        CASE WHEN m.Status=N'VERIFIED' AND m.ExpiresOn>=@today THEN 1 ELSE 0 END AS Checked,
        CASE WHEN m.Status=N'VERIFIED' AND m.ExpiresOn>=@today
          AND (m.VerifiedAtUtc>=DATEADD(DAY,-@days,SYSUTCDATETIME())
            OR EXISTS(SELECT 1 FROM dbo.TblinvServHead h WHERE h.ClientID=m.ClientID AND h.invType=N'مبيعات'
                      AND h.invDate>=DATEADD(DAY,-@days,@today) AND ${companyInvoicePredicate('h')})) THEN 1 ELSE 0 END AS Active
      FROM dbo.CutClubSchoolMember m LEFT JOIN dbo.TblClient c ON c.ClientID=m.ClientID AND c.TenantId=m.TenantId
      WHERE m.TenantId=@t AND m.SchoolID=@s AND m.Status IN(N'PENDING',N'VERIFIED')
      ORDER BY m.RequestedAtUtc, m.MemberID`);
  return r.recordset as CrewRow[];
}
const takesSeat = (m: CrewRow) => m.Status === 'PENDING' || Number(m.Checked) === 1;
const seatState = (m: CrewRow): CrewSeatState => m.Status === 'PENDING' ? 'WAITING' : Number(m.Checked) !== 1 ? 'RENEW' : Number(m.Active) === 1 ? 'COUNTS' : 'IDLE';

/** When a founder leaves a crew others are still in, the earliest remaining member becomes the founder. */
async function handOverFounder(runner: Runner, tenantId: string, crewId: number, leavingClientId: number) {
  await runner.request().input('t', sql.UniqueIdentifier, tenantId).input('s', sql.Int, crewId).input('c', sql.Int, leavingClientId)
    .query(`
      UPDATE s SET RequestedByClientID=x.ClientID, UpdatedAtUtc=SYSUTCDATETIME()
      FROM dbo.CutClubSchool s
      CROSS APPLY (SELECT TOP (1) m.ClientID FROM dbo.CutClubSchoolMember m
                   WHERE m.TenantId=s.TenantId AND m.SchoolID=s.SchoolID AND m.Status IN(N'PENDING',N'VERIFIED') AND m.ClientID<>@c
                   ORDER BY CASE m.Status WHEN N'VERIFIED' THEN 0 ELSE 1 END, m.RequestedAtUtc, m.MemberID) x
      WHERE s.TenantId=@t AND s.SchoolID=@s AND s.Kind=N'UNIVERSITY' AND s.RequestedByClientID=@c`);
}

async function readCrew(pool: Db, tenantId: string, crewId: number, clientId: number, config: SchoolConfig, now: Date): Promise<CrewStanding | null> {
  const h = await pool.request().input('t', sql.UniqueIdentifier, tenantId).input('s', sql.Int, crewId)
    .query<{ NameAr: string; NameKey: string; RequestedByClientID: number | null }>(`SELECT NameAr, NameKey, RequestedByClientID FROM dbo.CutClubSchool WHERE TenantId=@t AND SchoolID=@s`);
  const head = h.recordset[0];
  if (!head || !head.NameKey.startsWith(CREW_KEY_PREFIX)) return null;
  const founderId = head.RequestedByClientID === null ? null : Number(head.RequestedByClientID);
  const isFounder = founderId === clientId;
  const rows = await crewRows(pool, tenantId, crewId, cairoDay(now), config.activeDays);
  const { crew: crewName, university } = splitCrewName(head.NameAr);
  return {
    code: head.NameKey.slice(CREW_KEY_PREFIX.length).toUpperCase(), crewName, university, isFounder,
    maxMembers: config.crew.maxMembers, percentPerMember: config.crew.percentPerMember,
    minMembersToOpen: config.crew.minMembersToOpen, milestones: config.crew.milestones,
    seatsTaken: rows.filter(takesSeat).length,
    members: rows.map((m) => ({
      memberId: isFounder && m.Status === 'PENDING' && Number(m.ClientID) !== clientId ? Number(m.MemberID) : null,
      name: firstName(m.ClientName) || 'عضو',
      checked: Number(m.Checked) === 1,
      state: seatState(m),
      founder: Number(m.ClientID) === founderId,
      me: Number(m.ClientID) === clientId,
    })),
  };
}

/** Move the member to this school or crew (ending a request they had elsewhere). Runs inside the caller's transaction. */
async function switchMembership(tx: InstanceType<typeof sql.Transaction>, tenantId: string, clientId: number, schoolId: number) {
  const cur = await new sql.Request(tx).input('t', sql.UniqueIdentifier, tenantId).input('c', sql.Int, clientId)
    .query<{ MemberID: number; SchoolID: number; Status: string; ExpiresOn: string | null }>(`
      SELECT TOP (1) MemberID, SchoolID, Status, CONVERT(char(10), ExpiresOn, 23) AS ExpiresOn FROM dbo.CutClubSchoolMember WITH (UPDLOCK, HOLDLOCK)
      WHERE TenantId=@t AND ClientID=@c AND Status IN(N'PENDING',N'VERIFIED') ORDER BY MemberID DESC`);
  const c = cur.recordset[0];
  if (c && Number(c.SchoolID) === schoolId) return false;
  if (c && c.Status === 'VERIFIED' && (c.ExpiresOn ?? '') >= cairoDay(new Date())) throw new SchoolError('CHANGE_AT_CASHIER', 409);
  if (c) {
    await new sql.Request(tx).input('id', sql.Int, c.MemberID)
      .query(`UPDATE dbo.CutClubSchoolMember SET Status=N'ENDED', EndedAtUtc=SYSUTCDATETIME(), EndReason=N'CHANGED_SCHOOL', UpdatedAtUtc=SYSUTCDATETIME() WHERE MemberID=@id`);
    await handOverFounder({ request: () => new sql.Request(tx) }, tenantId, Number(c.SchoolID), clientId);
  }
  await new sql.Request(tx).input('t', sql.UniqueIdentifier, tenantId).input('c', sql.Int, clientId).input('s', sql.Int, schoolId)
    .query(`INSERT dbo.CutClubSchoolMember(TenantId,ClientID,SchoolID) VALUES(@t,@c,@s)`);
  return true;
}

/** Website: a student founds a university crew and becomes its first member (waiting for the card check). */
export async function createCrew(tenantId: string, clientId: number, input: { crewName?: unknown; university?: unknown }) {
  const crewName = cleanCrewName(input.crewName);
  const university = cleanSchoolName(input.university);
  if (!crewName || !university || university.length > 70) throw new SchoolError('CREW_NAME_INVALID', 400);
  const pool = await getPool();
  const tx = new sql.Transaction(pool);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const recent = await new sql.Request(tx).input('t', sql.UniqueIdentifier, tenantId).input('c', sql.Int, clientId)
      .query<{ n: number }>(`SELECT COUNT(*) AS n FROM dbo.CutClubSchool WHERE TenantId=@t AND Kind=N'UNIVERSITY' AND RequestedByClientID=@c AND CreatedAtUtc>=DATEADD(DAY,-30,SYSUTCDATETIME())`);
    if (Number(recent.recordset[0]?.n) >= 2) throw new SchoolError('TOO_MANY_CREWS', 429);
    let crewId = 0;
    let code = '';
    for (let attempt = 0; attempt < 5 && !crewId; attempt++) {
      code = newCrewCode((n) => randomBytes(n));
      const taken = await new sql.Request(tx).input('t', sql.UniqueIdentifier, tenantId).input('k', sql.NVarChar(160), CREW_KEY_PREFIX + code.toLowerCase())
        .query<{ n: number }>(`SELECT COUNT(*) AS n FROM dbo.CutClubSchool WITH (UPDLOCK, HOLDLOCK) WHERE TenantId=@t AND Kind=N'UNIVERSITY' AND NameKey=@k`);
      if (Number(taken.recordset[0]?.n) > 0) continue;
      const ins = await new sql.Request(tx).input('t', sql.UniqueIdentifier, tenantId).input('name', sql.NVarChar(120), crewDisplayName(crewName, university))
        .input('k', sql.NVarChar(160), CREW_KEY_PREFIX + code.toLowerCase()).input('c', sql.Int, clientId).input('al', sql.NVarChar(500), schoolNameKey(university).slice(0, 500))
        .query<{ SchoolID: number }>(`INSERT dbo.CutClubSchool(TenantId,Kind,NameAr,NameKey,Aliases,Status,RequestedByClientID)
          OUTPUT INSERTED.SchoolID VALUES(@t,N'UNIVERSITY',@name,@k,@al,N'ACTIVE',@c)`);
      crewId = Number(ins.recordset[0]!.SchoolID);
    }
    if (!crewId) throw new SchoolError('CONFLICT', 409);
    await switchMembership(tx, tenantId, clientId, crewId);
    await tx.commit();
    invalidateSchoolCaches();
    return { crewId, code };
  } catch (e) {
    await tx.rollback().catch(() => undefined);
    throw e;
  }
}

async function findCrewByCode(runner: Runner, tenantId: string, rawCode: unknown) {
  const code = normalizeCrewCode(rawCode);
  if (!code) throw new SchoolError('CREW_CODE_INVALID', 400);
  const r = await runner.request().input('t', sql.UniqueIdentifier, tenantId).input('k', sql.NVarChar(160), CREW_KEY_PREFIX + code.toLowerCase())
    .query<{ SchoolID: number; NameAr: string; Status: string; RequestedByClientID: number | null }>(`
      SELECT TOP (1) SchoolID, NameAr, Status, RequestedByClientID FROM dbo.CutClubSchool WHERE TenantId=@t AND Kind=N'UNIVERSITY' AND NameKey=@k`);
  const row = r.recordset[0];
  if (!row) throw new SchoolError('CREW_NOT_FOUND', 404);
  if (row.Status === 'DISABLED' || row.Status === 'MERGED') throw new SchoolError('SCHOOL_DISABLED', 409);
  return { crewId: Number(row.SchoolID), nameAr: row.NameAr, founderId: row.RequestedByClientID === null ? null : Number(row.RequestedByClientID) };
}

/** Website (signed in or not): what an invite link opens. Names stay first names only. */
export async function crewPreview(tenantId: string, rawCode: unknown, now = new Date()) {
  const pool = await getPool();
  const { config } = await readSchoolConfig(tenantId, pool);
  const crew = await findCrewByCode(pool, tenantId, rawCode);
  const rows = (await crewRows(pool, tenantId, crew.crewId, cairoDay(now), config.activeDays)).filter(takesSeat);
  const counts = await readActiveCounts(tenantId, config.activeDays, now);
  const level = schoolLevelFor('UNIVERSITY', counts.get(crew.crewId) ?? 0, config);
  const founder = rows.find((m) => Number(m.ClientID) === crew.founderId);
  const { crew: crewName, university } = splitCrewName(crew.nameAr);
  return {
    crewName, university, founder: founder ? firstName(founder.ClientName) : '',
    seatsTaken: rows.length, maxMembers: config.crew.maxMembers, percent: level.percent,
    maxPercent: level.maxPercent, full: rows.length >= config.crew.maxMembers,
  };
}

/** Website: join a crew by its invite code. Refused when every seat is taken. */
export async function joinCrew(tenantId: string, clientId: number, rawCode: unknown, now = new Date()) {
  const pool = await getPool();
  const { config } = await readSchoolConfig(tenantId, pool);
  const tx = new sql.Transaction(pool);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const runner = { request: () => new sql.Request(tx) };
    const crew = await findCrewByCode(runner, tenantId, rawCode);
    await new sql.Request(tx).input('t', sql.UniqueIdentifier, tenantId).input('s', sql.Int, crew.crewId)
      .query(`SELECT SchoolID FROM dbo.CutClubSchool WITH (UPDLOCK, HOLDLOCK) WHERE TenantId=@t AND SchoolID=@s`);
    const rows = (await crewRows(runner, tenantId, crew.crewId, cairoDay(now), config.activeDays)).filter(takesSeat);
    const already = rows.some((m) => Number(m.ClientID) === clientId);
    if (!already && rows.length >= config.crew.maxMembers) throw new SchoolError('CREW_FULL', 409);
    const changed = already ? false : await switchMembership(tx, tenantId, clientId, crew.crewId);
    await tx.commit();
    invalidateSchoolCaches();
    return { crewId: crew.crewId, changed };
  } catch (e) {
    await tx.rollback().catch(() => undefined);
    throw e;
  }
}

/** Website: the founder frees a seat a friend took but never had checked at the cashier. */
export async function removeCrewMember(tenantId: string, founderClientId: number, memberId: unknown): Promise<boolean> {
  const id = Number(memberId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new SchoolError('BAD_REQUEST', 400);
  const pool = await getPool();
  const r = await pool.request().input('t', sql.UniqueIdentifier, tenantId).input('c', sql.Int, founderClientId).input('id', sql.Int, id)
    .query(`
      UPDATE m SET Status=N'ENDED', EndedAtUtc=SYSUTCDATETIME(), EndReason=N'CREW_REMOVED', UpdatedAtUtc=SYSUTCDATETIME()
      FROM dbo.CutClubSchoolMember m JOIN dbo.CutClubSchool s ON s.SchoolID=m.SchoolID AND s.TenantId=m.TenantId
      WHERE m.TenantId=@t AND m.MemberID=@id AND m.Status=N'PENDING' AND m.ClientID<>@c
        AND s.Kind=N'UNIVERSITY' AND s.RequestedByClientID=@c`);
  invalidateSchoolCaches();
  return (r.rowsAffected[0] ?? 0) > 0;
}

/** Website: the member picks a school, or names a new one (it starts as PENDING for the admin). Universities go through crews. */
export async function joinSchool(tenantId: string, clientId: number, input: { schoolId?: unknown; name?: unknown; kind?: unknown }) {
  if (input.kind === 'UNIVERSITY') throw new SchoolError('USE_CREW', 409);
  const pool = await getPool();
  const tx = new sql.Transaction(pool);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    let schoolId: number | null = null;
    const pickId = Number(input.schoolId);
    if (Number.isSafeInteger(pickId) && pickId > 0) {
      const s = await new sql.Request(tx).input('t', sql.UniqueIdentifier, tenantId).input('id', sql.Int, pickId)
        .query<{ SchoolID: number; Status: string; MergedIntoID: number | null; Kind: SchoolKind }>(`SELECT SchoolID, Status, MergedIntoID, Kind FROM dbo.CutClubSchool WITH (UPDLOCK) WHERE TenantId=@t AND SchoolID=@id`);
      const row = s.recordset[0];
      if (!row) throw new SchoolError('SCHOOL_NOT_FOUND', 404);
      if (row.Kind === 'UNIVERSITY') throw new SchoolError('USE_CREW', 409);
      if (row.Status === 'MERGED' && row.MergedIntoID) schoolId = Number(row.MergedIntoID);
      else if (row.Status === 'DISABLED') throw new SchoolError('SCHOOL_DISABLED', 409);
      else schoolId = Number(row.SchoolID);
    } else {
      const name = cleanSchoolName(input.name);
      const kind = input.kind === 'SCHOOL' || input.kind === undefined ? 'SCHOOL' : null;
      if (!name || !kind) throw new SchoolError('SCHOOL_NAME_INVALID', 400);
      const key = schoolNameKey(name);
      if (key.length < 2) throw new SchoolError('SCHOOL_NAME_INVALID', 400);
      const existing = await new sql.Request(tx).input('t', sql.UniqueIdentifier, tenantId).input('k', sql.NVarChar(160), key).input('kind', sql.NVarChar(10), kind)
        .query<{ SchoolID: number; Status: string }>(`SELECT TOP (1) SchoolID, Status FROM dbo.CutClubSchool WITH (UPDLOCK, HOLDLOCK)
          WHERE TenantId=@t AND Kind=@kind AND NameKey=@k AND Status<>N'MERGED'`);
      if (existing.recordset[0]) {
        if (existing.recordset[0].Status === 'DISABLED') throw new SchoolError('SCHOOL_DISABLED', 409);
        schoolId = Number(existing.recordset[0].SchoolID);
      } else {
        const pendingByMe = await new sql.Request(tx).input('t', sql.UniqueIdentifier, tenantId).input('c', sql.Int, clientId)
          .query<{ n: number }>(`SELECT COUNT(*) AS n FROM dbo.CutClubSchool WHERE TenantId=@t AND Kind=N'SCHOOL' AND RequestedByClientID=@c AND CreatedAtUtc>=DATEADD(DAY,-30,SYSUTCDATETIME())`);
        if (Number(pendingByMe.recordset[0]?.n) >= 2) throw new SchoolError('TOO_MANY_NEW_SCHOOLS', 429);
        const ins = await new sql.Request(tx).input('t', sql.UniqueIdentifier, tenantId).input('kind', sql.NVarChar(10), kind)
          .input('name', sql.NVarChar(120), name).input('k', sql.NVarChar(160), key).input('c', sql.Int, clientId)
          .query<{ SchoolID: number }>(`INSERT dbo.CutClubSchool(TenantId,Kind,NameAr,NameKey,RequestedByClientID)
            OUTPUT INSERTED.SchoolID VALUES(@t,@kind,@name,@k,@c)`);
        schoolId = Number(ins.recordset[0]!.SchoolID);
      }
    }
    const changed = await switchMembership(tx, tenantId, clientId, schoolId!);
    await tx.commit();
    invalidateSchoolCaches();
    return { schoolId, changed };
  } catch (e) {
    await tx.rollback().catch(() => undefined);
    throw e;
  }
}

/** Website: leave the school request (a verified member keeps the card check until the cashier changes it). */
export async function leavePendingSchool(tenantId: string, clientId: number): Promise<boolean> {
  const pool = await getPool();
  const r = await pool.request().input('t', sql.UniqueIdentifier, tenantId).input('c', sql.Int, clientId)
    .query<{ SchoolID: number }>(`UPDATE dbo.CutClubSchoolMember SET Status=N'ENDED', EndedAtUtc=SYSUTCDATETIME(), EndReason=N'LEFT', UpdatedAtUtc=SYSUTCDATETIME()
      OUTPUT INSERTED.SchoolID WHERE TenantId=@t AND ClientID=@c AND Status=N'PENDING'`);
  for (const row of r.recordset as { SchoolID: number }[]) await handOverFounder(pool, tenantId, Number(row.SchoolID), clientId);
  invalidateSchoolCaches();
  return (r.rowsAffected[0] ?? 0) > 0;
}

export function cardHash(tenantId: string, card: string): string {
  return createHash('sha256').update('cut-club-school-card|' + tenantId.toLowerCase() + '|' + card).digest('hex');
}

/** POS: the cashier saw the student card. Sets the member VERIFIED until the academic year ends. */
export async function verifyAtPos(input: {
  tenantId: string; userId: number; branchId: number | null; clientId: number;
  cardNumber: unknown; schoolId?: unknown; now?: Date;
}): Promise<{ schoolId: number; expiresOn: string; levelUp: number[] }> {
  const card = normalizeCardNumber(input.cardNumber);
  if (!card) throw new SchoolError('CARD_INVALID', 400);
  const now = input.now ?? new Date();
  const today = cairoDay(now);
  const pool = await getPool();
  const { config } = await readSchoolConfig(input.tenantId, pool);
  const hash = cardHash(input.tenantId, card);
  const tx = new sql.Transaction(pool);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const rq = () => new sql.Request(tx).input('t', sql.UniqueIdentifier, input.tenantId).input('c', sql.Int, input.clientId);
    const client = await rq().query<{ n: number }>(`SELECT COUNT(*) AS n FROM dbo.TblClient WHERE TenantId=@t AND ClientID=@c`);
    if (Number(client.recordset[0]?.n) !== 1) throw new SchoolError('CLIENT_NOT_FOUND', 404);
    const cur = await rq().query<{ MemberID: number; SchoolID: number; Status: string }>(`
      SELECT TOP (1) MemberID, SchoolID, Status FROM dbo.CutClubSchoolMember WITH (UPDLOCK, HOLDLOCK)
      WHERE TenantId=@t AND ClientID=@c AND Status IN(N'PENDING',N'VERIFIED') ORDER BY MemberID DESC`);
    const pick = Number(input.schoolId);
    let schoolId = Number.isSafeInteger(pick) && pick > 0 ? pick : cur.recordset[0] ? Number(cur.recordset[0].SchoolID) : 0;
    if (!schoolId) throw new SchoolError('SCHOOL_REQUIRED', 400);
    const s = await new sql.Request(tx).input('t', sql.UniqueIdentifier, input.tenantId).input('s', sql.Int, schoolId)
      .query<{ Status: string; MergedIntoID: number | null }>(`SELECT Status, MergedIntoID FROM dbo.CutClubSchool WHERE TenantId=@t AND SchoolID=@s`);
    const srow = s.recordset[0];
    if (!srow) throw new SchoolError('SCHOOL_NOT_FOUND', 404);
    if (srow.Status === 'MERGED' && srow.MergedIntoID) schoolId = Number(srow.MergedIntoID);
    else if (srow.Status === 'DISABLED') throw new SchoolError('SCHOOL_DISABLED', 409);
    const kindQ = await new sql.Request(tx).input('t', sql.UniqueIdentifier, input.tenantId).input('s', sql.Int, schoolId)
      .query<{ Kind: SchoolKind }>(`SELECT Kind FROM dbo.CutClubSchool WHERE TenantId=@t AND SchoolID=@s`);
    if (kindQ.recordset[0]?.Kind === 'UNIVERSITY') {
      const seats = (await crewRows({ request: () => new sql.Request(tx) }, input.tenantId, schoolId, today, config.activeDays)).filter(takesSeat);
      if (!seats.some((m) => Number(m.ClientID) === input.clientId) && seats.length >= config.crew.maxMembers) throw new SchoolError('CREW_FULL', 409);
    }
    const mine = await new sql.Request(tx).input('t', sql.UniqueIdentifier, input.tenantId).input('u', sql.Int, input.userId).input('today', sql.Date, today)
      .query<{ n: number }>(`SELECT COUNT(*) AS n FROM dbo.CutClubSchoolMember WHERE TenantId=@t AND VerifiedByUserID=@u
        AND VerifiedAtUtc>=DATEADD(HOUR,-2,CAST(@today AS datetime2)) AND VerifiedAtUtc<DATEADD(HOUR,22,CAST(@today AS datetime2))`);
    if (Number(mine.recordset[0]?.n) >= config.verificationsPerUserPerDay) throw new SchoolError('VERIFY_LIMIT', 429);
    const used = await new sql.Request(tx).input('t', sql.UniqueIdentifier, input.tenantId).input('h', sql.Char(64), hash).input('c', sql.Int, input.clientId)
      .query<{ n: number }>(`SELECT COUNT(*) AS n FROM dbo.CutClubSchoolMember WITH (UPDLOCK, HOLDLOCK) WHERE TenantId=@t AND CardHash=@h AND Status=N'VERIFIED' AND ClientID<>@c`);
    if (Number(used.recordset[0]?.n) > 0) throw new SchoolError('CARD_USED', 409);
    const expires = academicYearEnd(today, config.academicYearEnds);
    const c = cur.recordset[0];
    if (c) {
      await new sql.Request(tx).input('id', sql.Int, c.MemberID)
        .query(`UPDATE dbo.CutClubSchoolMember SET Status=N'ENDED', EndedAtUtc=SYSUTCDATETIME(), EndReason=N'RECHECKED', UpdatedAtUtc=SYSUTCDATETIME() WHERE MemberID=@id`);
      if (Number(c.SchoolID) !== schoolId) await handOverFounder({ request: () => new sql.Request(tx) }, input.tenantId, Number(c.SchoolID), input.clientId);
    }
    await rq().input('s', sql.Int, schoolId).input('h', sql.Char(64), hash).input('u', sql.Int, input.userId)
      .input('b', sql.Int, input.branchId).input('exp', sql.Date, expires)
      .query(`INSERT dbo.CutClubSchoolMember(TenantId,ClientID,SchoolID,Status,CardHash,VerifiedAtUtc,VerifiedByUserID,VerifiedBranchID,ExpiresOn)
        VALUES(@t,@c,@s,N'VERIFIED',@h,SYSUTCDATETIME(),@u,@b,@exp)`);
    const levelUp = await awardLevelUps(tx, input.tenantId, schoolId, config, now);
    await tx.commit();
    invalidateSchoolCaches();
    return { schoolId, expiresOn: expires, levelUp };
  } catch (e) {
    await tx.rollback().catch(() => undefined);
    throw e;
  }
}

/** When a school passes into a new level, every active member gets the level-up gems once. */
async function awardLevelUps(tx: InstanceType<typeof sql.Transaction>, tenantId: string, schoolId: number, config: SchoolConfig, now: Date): Promise<number[]> {
  const s = await new sql.Request(tx).input('t', sql.UniqueIdentifier, tenantId).input('s', sql.Int, schoolId)
    .query<{ Kind: SchoolKind; MaxLevelReached: number }>(`SELECT Kind, MaxLevelReached FROM dbo.CutClubSchool WITH (UPDLOCK) WHERE TenantId=@t AND SchoolID=@s`);
  const row = s.recordset[0];
  if (!row) return [];
  const counts = await readActiveCounts(tenantId, config.activeDays, now, { request: () => new sql.Request(tx) }, true);
  const level = schoolLevelFor(row.Kind, counts.get(schoolId) ?? 0, config);
  const levels = newLevelsReached(Number(row.MaxLevelReached) || 0, level);
  if (levels.length === 0) return [];
  await new sql.Request(tx).input('t', sql.UniqueIdentifier, tenantId).input('s', sql.Int, schoolId).input('l', sql.TinyInt, level.level)
    .query(`UPDATE dbo.CutClubSchool SET MaxLevelReached=@l, UpdatedAtUtc=SYSUTCDATETIME() WHERE TenantId=@t AND SchoolID=@s AND MaxLevelReached<@l`);
  if (config.levelUpGems > 0) {
    await new sql.Request(tx).input('t', sql.UniqueIdentifier, tenantId).input('s', sql.Int, schoolId).input('l', sql.TinyInt, level.level)
      .input('g', sql.TinyInt, config.levelUpGems).input('days', sql.Int, config.activeDays).input('today', sql.Date, cairoDay(now))
      .query(`
        INSERT dbo.CutClubSchoolGemAward(TenantId,SchoolID,LevelReached,ClientID,Gems)
        SELECT m.TenantId, m.SchoolID, @l, m.ClientID, @g
        FROM dbo.CutClubSchoolMember m
        WHERE m.TenantId=@t AND m.SchoolID=@s AND m.Status=N'VERIFIED' AND m.ExpiresOn>=@today
          AND (m.VerifiedAtUtc>=DATEADD(DAY,-@days,SYSUTCDATETIME())
            OR EXISTS(SELECT 1 FROM dbo.TblinvServHead h WHERE h.ClientID=m.ClientID AND h.invType=N'مبيعات'
                      AND h.invDate>=DATEADD(DAY,-@days,@today) AND ${companyInvoicePredicate('h')}))
          AND NOT EXISTS(SELECT 1 FROM dbo.CutClubSchoolGemAward a WHERE a.TenantId=m.TenantId AND a.SchoolID=m.SchoolID AND a.LevelReached=@l AND a.ClientID=m.ClientID)`);
  }
  return levels;
}

export type PosSchoolLine = { lineId: string; proId: number; listPrice: number; qty: number };
export type PosSchoolQuote = Readonly<{
  status: MemberStanding['status'];
  school: { id: number; name: string; kind: SchoolKind; percent: number; open: boolean; activeMembers: number; next: SchoolLevel['next']; minMembersToOpen: number } | null;
  expiresOn: string | null;
  usedToday: boolean;
  choice: { lineId: string; proId: number; listPrice: number; amount: number; percentApplied: number } | null;
  capEgp: number | null;
  reason: string | null;
}>;

async function todayUse(runner: Runner, tenantId: string, clientId: number, day: string) {
  const r = await runner.request().input('t', sql.UniqueIdentifier, tenantId).input('c', sql.Int, clientId).input('d', sql.Date, day)
    .query<{ UseID: number | string; ProID: number; DiscountAmount: number | string; PercentApplied: number | string; InvID: number | null }>(`
      SELECT TOP (1) UseID, ProID, DiscountAmount, PercentApplied, InvID FROM dbo.CutClubSchoolDiscountUse
      WHERE TenantId=@t AND ClientID=@c AND DayCairo=@d AND Status=N'APPLIED'`);
  return r.recordset[0] ?? null;
}

/** POS: what the school gives this invoice right now. Read only. */
export async function quoteAtPos(tenantId: string, clientId: number, lines: readonly PosSchoolLine[], now = new Date()): Promise<PosSchoolQuote> {
  const pool = await getPool();
  const { config } = await readSchoolConfig(tenantId, pool);
  const standing = await readMemberStanding(tenantId, clientId, now);
  const base = { status: standing.status, expiresOn: standing.expiresOn, capEgp: standing.capEgp };
  if (!standing.school) return { ...base, school: null, usedToday: false, choice: null, reason: null };
  const l = standing.school.level;
  const school = { id: standing.school.id, name: standing.school.name, kind: standing.school.kind, percent: l.percent, open: l.open,
    activeMembers: l.activeMembers, next: l.next, minMembersToOpen: minMembersFor(standing.school.kind, config) };
  const use = await todayUse(pool, tenantId, clientId, cairoDay(now));
  if (use && use.InvID) return { ...base, school, usedToday: true, choice: null, reason: 'USED_TODAY' };
  if (standing.status !== 'VERIFIED') return { ...base, school, usedToday: false, choice: null, reason: standing.status === 'EXPIRED' ? 'CARD_EXPIRED' : 'NOT_VERIFIED' };
  if (!l.open || l.percent <= 0) return { ...base, school, usedToday: false, choice: null, reason: 'NOT_OPEN' };
  const pick = pickSchoolLine(lines, { percent: l.percent, capEgp: config.kinds[school.kind].capEgp, services: config.services });
  if (!pick) return { ...base, school, usedToday: false, choice: null, reason: 'NO_ELIGIBLE_SERVICE' };
  const percentApplied = Math.round((pick.amount / pick.listPrice) * 10000) / 100;
  return { ...base, school, usedToday: false, choice: { ...pick, percentApplied }, reason: null };
}

/**
 * POS: hold today's school discount for this invoice. One discounted visit a day: a
 * hold that no invoice used yet is reused (the cashier can redo the cart); a hold an
 * invoice already used stops a second one.
 */
export async function claimAtPos(input: { tenantId: string; userId: number; branchId: number | null; clientId: number; lines: readonly PosSchoolLine[]; now?: Date }) {
  const now = input.now ?? new Date();
  const day = cairoDay(now);
  const q = await quoteAtPos(input.tenantId, input.clientId, input.lines, now);
  if (!q.choice || !q.school) throw new SchoolError(q.reason ?? 'NOT_AVAILABLE', 409);
  const pool = await getPool();
  const tx = new sql.Transaction(pool);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const runner = { request: () => new sql.Request(tx) };
    const existing = await todayUse(runner, input.tenantId, input.clientId, day);
    if (existing?.InvID) throw new SchoolError('USED_TODAY', 409);
    let useId: number;
    if (existing) {
      useId = Number(existing.UseID);
      await new sql.Request(tx).input('id', sql.BigInt, useId).input('p', sql.Int, q.choice.proId).input('lp', sql.Decimal(10, 2), q.choice.listPrice)
        .input('a', sql.Decimal(10, 2), q.choice.amount).input('pc', sql.Decimal(5, 2), q.choice.percentApplied).input('s', sql.Int, q.school.id)
        .input('u', sql.Int, input.userId).input('b', sql.Int, input.branchId)
        .query(`UPDATE dbo.CutClubSchoolDiscountUse SET ProID=@p, ListPrice=@lp, DiscountAmount=@a, PercentApplied=@pc, SchoolID=@s, CreatedByUserID=@u, BranchID=@b WHERE UseID=@id AND InvID IS NULL`);
    } else {
      const ins = await new sql.Request(tx).input('t', sql.UniqueIdentifier, input.tenantId).input('c', sql.Int, input.clientId).input('s', sql.Int, q.school.id)
        .input('d', sql.Date, day).input('p', sql.Int, q.choice.proId).input('lp', sql.Decimal(10, 2), q.choice.listPrice)
        .input('a', sql.Decimal(10, 2), q.choice.amount).input('pc', sql.Decimal(5, 2), q.choice.percentApplied)
        .input('u', sql.Int, input.userId).input('b', sql.Int, input.branchId)
        .query<{ UseID: number | string }>(`INSERT dbo.CutClubSchoolDiscountUse(TenantId,ClientID,SchoolID,DayCairo,ProID,ListPrice,DiscountAmount,PercentApplied,CreatedByUserID,BranchID)
          OUTPUT INSERTED.UseID VALUES(@t,@c,@s,@d,@p,@lp,@a,@pc,@u,@b)`);
      useId = Number(ins.recordset[0]!.UseID);
    }
    await tx.commit();
    return { useId, school: q.school, choice: q.choice };
  } catch (e) {
    await tx.rollback().catch(() => undefined);
    throw e;
  }
}

/** POS: the cashier took the school discount off before saving. Only an unused hold is freed. */
export async function releaseAtPos(tenantId: string, clientId: number, useId: number): Promise<boolean> {
  const pool = await getPool();
  const r = await pool.request().input('t', sql.UniqueIdentifier, tenantId).input('c', sql.Int, clientId).input('id', sql.BigInt, useId)
    .query(`UPDATE dbo.CutClubSchoolDiscountUse SET Status=N'VOIDED' WHERE TenantId=@t AND ClientID=@c AND UseID=@id AND InvID IS NULL AND Status=N'APPLIED'`);
  return (r.rowsAffected[0] ?? 0) > 0;
}

/** POS: the invoice was saved; tie the hold to it (the invoice must be this client's, today's, with that service). */
export async function linkUseToInvoice(tenantId: string, clientId: number, useId: number, invId: number): Promise<boolean> {
  const pool = await getPool();
  const r = await pool.request().input('t', sql.UniqueIdentifier, tenantId).input('c', sql.Int, clientId).input('id', sql.BigInt, useId).input('inv', sql.Int, invId)
    .query(`
      UPDATE u SET InvID=@inv
      FROM dbo.CutClubSchoolDiscountUse u
      WHERE u.TenantId=@t AND u.ClientID=@c AND u.UseID=@id AND u.Status=N'APPLIED' AND u.InvID IS NULL
        AND EXISTS(SELECT 1 FROM dbo.TblinvServHead h JOIN dbo.TblinvServDetail d ON d.invID=h.invID AND d.invType=h.invType
                   WHERE h.invID=@inv AND h.invType=N'مبيعات' AND h.ClientID=@c AND d.ProID=u.ProID)`);
  invalidateSchoolCaches();
  return (r.rowsAffected[0] ?? 0) > 0;
}

export { type SchoolConfig } from './schoolRules';

/** Light read for the pricing engine: the member's school percent today (0 when not verified or not open). */
export async function memberSchoolDiscount(tenantId: string, clientId: number, now = new Date()) {
  const pool = await getPool();
  const { config } = await readSchoolConfig(tenantId, pool);
  const r = await pool.request().input('t', sql.UniqueIdentifier, tenantId).input('c', sql.Int, clientId).input('today', sql.Date, cairoDay(now))
    .query<{ SchoolID: number; NameAr: string; Kind: SchoolKind }>(`
      SELECT TOP (1) s.SchoolID, s.NameAr, s.Kind
      FROM dbo.CutClubSchoolMember m JOIN dbo.CutClubSchool s ON s.SchoolID=m.SchoolID AND s.TenantId=m.TenantId
      WHERE m.TenantId=@t AND m.ClientID=@c AND m.Status=N'VERIFIED' AND m.ExpiresOn>=@today AND s.Status IN(N'ACTIVE',N'PENDING')
      ORDER BY m.MemberID DESC`);
  const row = r.recordset[0];
  if (!row) return { discount: null, config };
  const counts = await readActiveCounts(tenantId, config.activeDays, now);
  const level = schoolLevelFor(row.Kind, counts.get(Number(row.SchoolID)) ?? 0, config);
  if (!level.open || level.percent <= 0) return { discount: null, config };
  return { discount: { schoolId: Number(row.SchoolID), schoolName: row.NameAr, kind: row.Kind, percent: level.percent }, config };
}
