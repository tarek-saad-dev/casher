import 'server-only';
import { createHash } from 'crypto';
import { getPool, sql } from '@/lib/db';
import { companyInvoicePredicate } from '@/lib/reports/companyInvoiceScope';
import {
  DEFAULT_SERVICE_NAMES, academicYearEnd, cairoDay, cleanSchoolName, newLevelsReached, normalizeCardNumber,
  parseSchoolConfig, pickSchoolLine, schoolLevelFor, schoolNameKey,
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

export async function searchSchools(tenantId: string, q: string, kind: SchoolKind | null, limit = 10): Promise<SchoolSummary[]> {
  const key = schoolNameKey(q);
  const pool = await getPool();
  const { config } = await readSchoolConfig(tenantId, pool);
  const r = await pool.request().input('t', sql.UniqueIdentifier, tenantId).input('k', sql.NVarChar(160), key)
    .input('kind', sql.NVarChar(10), kind).input('take', sql.Int, Math.min(25, Math.max(1, limit)))
    .query<SchoolRow & { Aliases: string | null }>(`
      SELECT TOP (@take) SchoolID, Kind, NameAr, Status, MaxLevelReached, MergedIntoID, Aliases
      FROM dbo.CutClubSchool
      WHERE TenantId=@t AND Status IN(N'ACTIVE',N'PENDING') AND (@kind IS NULL OR Kind=@kind)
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
  if (!row) return { status: 'NONE', school: null, expiresOn: null, seats: [], board: [], services, capEgp: null };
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
  return {
    status, school, expiresOn: expires,
    seats: (seatsQ.recordset as { ClientName: string | null }[]).map((x) => firstName(x.ClientName)).filter(Boolean),
    board, services, capEgp: config.kinds[school.kind].capEgp,
  };
}

/** Website: the member picks a school, or names a new one (it starts as PENDING for the admin). */
export async function joinSchool(tenantId: string, clientId: number, input: { schoolId?: unknown; name?: unknown; kind?: unknown }) {
  const pool = await getPool();
  const tx = new sql.Transaction(pool);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    let schoolId: number | null = null;
    const pickId = Number(input.schoolId);
    if (Number.isSafeInteger(pickId) && pickId > 0) {
      const s = await new sql.Request(tx).input('t', sql.UniqueIdentifier, tenantId).input('id', sql.Int, pickId)
        .query<{ SchoolID: number; Status: string; MergedIntoID: number | null }>(`SELECT SchoolID, Status, MergedIntoID FROM dbo.CutClubSchool WITH (UPDLOCK) WHERE TenantId=@t AND SchoolID=@id`);
      const row = s.recordset[0];
      if (!row) throw new SchoolError('SCHOOL_NOT_FOUND', 404);
      if (row.Status === 'MERGED' && row.MergedIntoID) schoolId = Number(row.MergedIntoID);
      else if (row.Status === 'DISABLED') throw new SchoolError('SCHOOL_DISABLED', 409);
      else schoolId = Number(row.SchoolID);
    } else {
      const name = cleanSchoolName(input.name);
      const kind = input.kind === 'UNIVERSITY' ? 'UNIVERSITY' : input.kind === 'SCHOOL' ? 'SCHOOL' : null;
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
          .query<{ n: number }>(`SELECT COUNT(*) AS n FROM dbo.CutClubSchool WHERE TenantId=@t AND RequestedByClientID=@c AND CreatedAtUtc>=DATEADD(DAY,-30,SYSUTCDATETIME())`);
        if (Number(pendingByMe.recordset[0]?.n) >= 2) throw new SchoolError('TOO_MANY_NEW_SCHOOLS', 429);
        const ins = await new sql.Request(tx).input('t', sql.UniqueIdentifier, tenantId).input('kind', sql.NVarChar(10), kind)
          .input('name', sql.NVarChar(120), name).input('k', sql.NVarChar(160), key).input('c', sql.Int, clientId)
          .query<{ SchoolID: number }>(`INSERT dbo.CutClubSchool(TenantId,Kind,NameAr,NameKey,RequestedByClientID)
            OUTPUT INSERTED.SchoolID VALUES(@t,@kind,@name,@k,@c)`);
        schoolId = Number(ins.recordset[0]!.SchoolID);
      }
    }
    const cur = await new sql.Request(tx).input('t', sql.UniqueIdentifier, tenantId).input('c', sql.Int, clientId)
      .query<{ MemberID: number; SchoolID: number; Status: string; ExpiresOn: string | null }>(`
        SELECT TOP (1) MemberID, SchoolID, Status, CONVERT(char(10), ExpiresOn, 23) AS ExpiresOn FROM dbo.CutClubSchoolMember WITH (UPDLOCK, HOLDLOCK)
        WHERE TenantId=@t AND ClientID=@c AND Status IN(N'PENDING',N'VERIFIED') ORDER BY MemberID DESC`);
    const c = cur.recordset[0];
    if (c && Number(c.SchoolID) === schoolId) { await tx.commit(); return { schoolId, changed: false }; }
    if (c && c.Status === 'VERIFIED' && (c.ExpiresOn ?? '') >= cairoDay(new Date())) throw new SchoolError('CHANGE_AT_CASHIER', 409);
    if (c) await new sql.Request(tx).input('id', sql.Int, c.MemberID)
      .query(`UPDATE dbo.CutClubSchoolMember SET Status=N'ENDED', EndedAtUtc=SYSUTCDATETIME(), EndReason=N'CHANGED_SCHOOL', UpdatedAtUtc=SYSUTCDATETIME() WHERE MemberID=@id`);
    await new sql.Request(tx).input('t', sql.UniqueIdentifier, tenantId).input('c', sql.Int, clientId).input('s', sql.Int, schoolId)
      .query(`INSERT dbo.CutClubSchoolMember(TenantId,ClientID,SchoolID) VALUES(@t,@c,@s)`);
    await tx.commit();
    invalidateSchoolCaches();
    return { schoolId, changed: true };
  } catch (e) {
    await tx.rollback().catch(() => undefined);
    throw e;
  }
}

/** Website: leave the school request (a verified member keeps the card check until the cashier changes it). */
export async function leavePendingSchool(tenantId: string, clientId: number): Promise<boolean> {
  const pool = await getPool();
  const r = await pool.request().input('t', sql.UniqueIdentifier, tenantId).input('c', sql.Int, clientId)
    .query(`UPDATE dbo.CutClubSchoolMember SET Status=N'ENDED', EndedAtUtc=SYSUTCDATETIME(), EndReason=N'LEFT', UpdatedAtUtc=SYSUTCDATETIME()
      WHERE TenantId=@t AND ClientID=@c AND Status=N'PENDING'`);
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
    const mine = await new sql.Request(tx).input('t', sql.UniqueIdentifier, input.tenantId).input('u', sql.Int, input.userId).input('today', sql.Date, today)
      .query<{ n: number }>(`SELECT COUNT(*) AS n FROM dbo.CutClubSchoolMember WHERE TenantId=@t AND VerifiedByUserID=@u
        AND VerifiedAtUtc>=DATEADD(HOUR,-2,CAST(@today AS datetime2)) AND VerifiedAtUtc<DATEADD(HOUR,22,CAST(@today AS datetime2))`);
    if (Number(mine.recordset[0]?.n) >= config.verificationsPerUserPerDay) throw new SchoolError('VERIFY_LIMIT', 429);
    const used = await new sql.Request(tx).input('t', sql.UniqueIdentifier, input.tenantId).input('h', sql.Char(64), hash).input('c', sql.Int, input.clientId)
      .query<{ n: number }>(`SELECT COUNT(*) AS n FROM dbo.CutClubSchoolMember WITH (UPDLOCK, HOLDLOCK) WHERE TenantId=@t AND CardHash=@h AND Status=N'VERIFIED' AND ClientID<>@c`);
    if (Number(used.recordset[0]?.n) > 0) throw new SchoolError('CARD_USED', 409);
    const expires = academicYearEnd(today, config.academicYearEnds);
    const c = cur.recordset[0];
    if (c) await new sql.Request(tx).input('id', sql.Int, c.MemberID)
      .query(`UPDATE dbo.CutClubSchoolMember SET Status=N'ENDED', EndedAtUtc=SYSUTCDATETIME(), EndReason=N'RECHECKED', UpdatedAtUtc=SYSUTCDATETIME() WHERE MemberID=@id`);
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
    activeMembers: l.activeMembers, next: l.next, minMembersToOpen: config.minMembersToOpen };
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
