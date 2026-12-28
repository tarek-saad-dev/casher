import 'server-only';
import { getPool, sql } from '@/lib/db';
import { cleanSchoolName, schoolLevelFor, schoolNameKey, type SchoolKind } from './schoolRules';
import { invalidateSchoolCaches, readActiveCounts, readSchoolConfig, SchoolError } from './schoolsService';

type SchoolAdminRow = {
  SchoolID: number; Kind: SchoolKind; NameAr: string; Aliases: string | null; Status: string; MergedIntoID: number | null;
  MaxLevelReached: number; CreatedAtUtc: Date; Verified: number; Pending: number; Uses30: number; Given30: number | string; GivenAll: number | string;
};

/** Everything the admin page shows: schools with members and discount given, settings, services, cashier checks. */
export async function readSchoolsAdmin(tenantId: string) {
  const pool = await getPool();
  const { config, serviceNames } = await readSchoolConfig(tenantId, pool);
  const counts = await readActiveCounts(tenantId, config.activeDays, new Date(), undefined, true);
  const [schools, checks, services] = await Promise.all([
    pool.request().input('t', sql.UniqueIdentifier, tenantId).query<{
      SchoolID: number; Kind: SchoolKind; NameAr: string; Aliases: string | null; Status: string; MergedIntoID: number | null;
      MaxLevelReached: number; CreatedAtUtc: Date; Verified: number; Pending: number; Uses30: number; Given30: number | string; GivenAll: number | string;
    }>(`
      SELECT s.SchoolID, s.Kind, s.NameAr, s.Aliases, s.Status, s.MergedIntoID, s.MaxLevelReached, s.CreatedAtUtc,
        (SELECT COUNT(*) FROM dbo.CutClubSchoolMember m WHERE m.TenantId=s.TenantId AND m.SchoolID=s.SchoolID AND m.Status=N'VERIFIED') AS Verified,
        (SELECT COUNT(*) FROM dbo.CutClubSchoolMember m WHERE m.TenantId=s.TenantId AND m.SchoolID=s.SchoolID AND m.Status=N'PENDING') AS Pending,
        (SELECT COUNT(*) FROM dbo.CutClubSchoolDiscountUse u WHERE u.TenantId=s.TenantId AND u.SchoolID=s.SchoolID AND u.Status=N'APPLIED' AND u.InvID IS NOT NULL AND u.DayCairo>=DATEADD(DAY,-30,CAST(SYSUTCDATETIME() AS date))) AS Uses30,
        (SELECT ISNULL(SUM(u.DiscountAmount),0) FROM dbo.CutClubSchoolDiscountUse u WHERE u.TenantId=s.TenantId AND u.SchoolID=s.SchoolID AND u.Status=N'APPLIED' AND u.InvID IS NOT NULL AND u.DayCairo>=DATEADD(DAY,-30,CAST(SYSUTCDATETIME() AS date))) AS Given30,
        (SELECT ISNULL(SUM(u.DiscountAmount),0) FROM dbo.CutClubSchoolDiscountUse u WHERE u.TenantId=s.TenantId AND u.SchoolID=s.SchoolID AND u.Status=N'APPLIED' AND u.InvID IS NOT NULL) AS GivenAll
      FROM dbo.CutClubSchool s WHERE s.TenantId=@t
      ORDER BY CASE s.Status WHEN N'PENDING' THEN 0 WHEN N'ACTIVE' THEN 1 WHEN N'DISABLED' THEN 2 ELSE 3 END, s.NameAr`),
    pool.request().input('t', sql.UniqueIdentifier, tenantId).query<{ UserID: number | null; UserName: string | null; Checks7: number; Checks1: number }>(`
      SELECT m.VerifiedByUserID AS UserID, MAX(u.UserName) AS UserName,
        COUNT(*) AS Checks7,
        SUM(CASE WHEN m.VerifiedAtUtc>=DATEADD(DAY,-1,SYSUTCDATETIME()) THEN 1 ELSE 0 END) AS Checks1
      FROM dbo.CutClubSchoolMember m LEFT JOIN dbo.TblUser u ON u.UserID=m.VerifiedByUserID
      WHERE m.TenantId=@t AND m.VerifiedAtUtc>=DATEADD(DAY,-7,SYSUTCDATETIME())
      GROUP BY m.VerifiedByUserID ORDER BY COUNT(*) DESC`).catch(() => ({ recordset: [] as { UserID: number | null; UserName: string | null; Checks7: number; Checks1: number }[] })),
    pool.request().input('t', sql.UniqueIdentifier, tenantId).query<{ id: number; nameAr: string; price: number | null }>(`
      SELECT ProID AS id, COALESCE(NULLIF(ProNameAr, N''), ProName) AS nameAr, SPrice1 AS price
      FROM dbo.TblPro WHERE TenantId=@t AND ISNULL(SPrice1,0)>0 ORDER BY COALESCE(NULLIF(ProNameAr, N''), ProName)`),
  ]);
  return {
    config,
    services: services.recordset,
    serviceRules: config.services.map((s) => ({ ...s, name: serviceNames.get(s.proId) ?? '' })),
    schools: (schools.recordset as SchoolAdminRow[]).map((s) => {
      const level = schoolLevelFor(s.Kind, counts.get(Number(s.SchoolID)) ?? 0, config);
      return { id: Number(s.SchoolID), kind: s.Kind, name: s.NameAr, aliases: s.Aliases ?? '', status: s.Status, mergedIntoId: s.MergedIntoID,
        verified: Number(s.Verified), pending: Number(s.Pending), active: level.activeMembers, percent: level.percent, level: level.level,
        uses30: Number(s.Uses30), given30: Number(s.Given30), givenAll: Number(s.GivenAll) };
    }),
    cashierChecks: (checks.recordset as { UserID: number | null; UserName: string | null; Checks7: number; Checks1: number }[]).map((c) => ({ userId: c.UserID, name: c.UserName ?? '', last7Days: Number(c.Checks7), last24h: Number(c.Checks1) })),
  };
}

/** Admin actions on one school: approve, disable, reopen, rename (with aliases) or merge into another. */
export async function updateSchoolAdmin(tenantId: string, userId: number, schoolId: number, body: Record<string, unknown>) {
  const pool = await getPool();
  const action = String(body.action ?? '');
  const rq = () => pool.request().input('t', sql.UniqueIdentifier, tenantId).input('s', sql.Int, schoolId).input('u', sql.Int, userId);
  const exists = await rq().query<{ Status: string; Kind: SchoolKind }>(`SELECT Status, Kind FROM dbo.CutClubSchool WHERE TenantId=@t AND SchoolID=@s`);
  const row = exists.recordset[0];
  if (!row) throw new SchoolError('SCHOOL_NOT_FOUND', 404);
  if (row.Status === 'MERGED') throw new SchoolError('SCHOOL_MERGED', 409);
  if (action === 'approve' || action === 'reopen') {
    await rq().query(`UPDATE dbo.CutClubSchool SET Status=N'ACTIVE', UpdatedByUserID=@u, UpdatedAtUtc=SYSUTCDATETIME() WHERE TenantId=@t AND SchoolID=@s`);
  } else if (action === 'disable') {
    await rq().query(`UPDATE dbo.CutClubSchool SET Status=N'DISABLED', UpdatedByUserID=@u, UpdatedAtUtc=SYSUTCDATETIME() WHERE TenantId=@t AND SchoolID=@s`);
  } else if (action === 'rename') {
    const name = cleanSchoolName(body.name);
    if (!name) throw new SchoolError('SCHOOL_NAME_INVALID', 400);
    const aliases = String(body.aliases ?? '').split(/[,،\n]/).map((a) => schoolNameKey(a)).filter((a) => a.length >= 2).slice(0, 10).join(' | ').slice(0, 500);
    await rq().input('n', sql.NVarChar(120), name).input('k', sql.NVarChar(160), schoolNameKey(name)).input('a', sql.NVarChar(500), aliases || null)
      .query(`UPDATE dbo.CutClubSchool SET NameAr=@n, NameKey=@k, Aliases=@a, UpdatedByUserID=@u, UpdatedAtUtc=SYSUTCDATETIME() WHERE TenantId=@t AND SchoolID=@s`);
  } else if (action === 'merge') {
    const into = Number(body.intoId);
    if (!Number.isSafeInteger(into) || into <= 0 || into === schoolId) throw new SchoolError('SCHOOL_NOT_FOUND', 400);
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const t = () => new sql.Request(tx).input('t', sql.UniqueIdentifier, tenantId).input('s', sql.Int, schoolId).input('i', sql.Int, into).input('u', sql.Int, userId);
      const target = await t().query<{ Status: string; Kind: SchoolKind }>(`SELECT Status, Kind FROM dbo.CutClubSchool WITH (UPDLOCK) WHERE TenantId=@t AND SchoolID=@i`);
      if (!target.recordset[0] || target.recordset[0].Status === 'MERGED' || target.recordset[0].Kind !== row.Kind) throw new SchoolError('SCHOOL_NOT_FOUND', 400);
      // Members move to the school they really belong to; their card checks stay as they are.
      await t().query(`
        UPDATE dbo.CutClubSchoolMember SET SchoolID=@i, UpdatedAtUtc=SYSUTCDATETIME() WHERE TenantId=@t AND SchoolID=@s AND Status IN(N'PENDING',N'VERIFIED');
        UPDATE dbo.CutClubSchool SET Status=N'MERGED', MergedIntoID=@i, UpdatedByUserID=@u, UpdatedAtUtc=SYSUTCDATETIME() WHERE TenantId=@t AND SchoolID=@s;`);
      await tx.commit();
    } catch (e) { await tx.rollback().catch(() => undefined); throw e; }
  } else {
    throw new SchoolError('BAD_ACTION', 400);
  }
  invalidateSchoolCaches();
}
