#!/usr/bin/env npx tsx
/**
 * Read only, on the VPS (cut-club-schools.yml action=preview): CUT CLUB schools settings and numbers.
 * Prints the switch, the settings with the services and floor prices they resolve to (by catalog name
 * when none are saved), and counts of schools, members, card checks and discounts given. No customer
 * names, phones or ids. Writes nothing.
 */
import path from 'path';
import Module from 'module';
import dotenv from 'dotenv';

dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });
dotenv.config({ path: path.join(__dirname, '..', '..', '.env.local'), override: true });

const moduleWithLoad = Module as unknown as { _load: (request: string, parent: unknown, isMain: boolean) => unknown };
const originalModuleLoad = moduleWithLoad._load;
moduleWithLoad._load = function patchedLoad(request: string, parent: unknown, isMain: boolean) {
  if (request === 'server-only') return {};
  return originalModuleLoad.call(moduleWithLoad, request, parent, isMain);
};

async function main() {
  const { getPool, closePool } = await import('../../src/lib/db');
  const { readSchoolConfig } = await import('../../src/lib/cut-club/schools/schoolsService');
  const { cutClubTenant } = await import('../../src/lib/cut-club/memberOtp');
  try {
    const pool = await getPool();
    console.log(`CUT_CLUB_SCHOOLS_ENABLED=${process.env.CUT_CLUB_SCHOOLS_ENABLED ?? '(not set, off)'}`);
    const ready = await pool.request().query<{ Ready: number }>(`SELECT CASE WHEN OBJECT_ID(N'dbo.CutClubSchool',N'U') IS NOT NULL THEN 1 ELSE 0 END AS Ready`);
    if (Number(ready.recordset[0]?.Ready) !== 1) { console.log('Schools tables are not installed (migration 060 not applied).'); return; }
    const tenant = cutClubTenant();
    const { config, serviceNames } = await readSchoolConfig(tenant, pool);
    console.log('Settings in use:');
    for (const k of ['SCHOOL', 'UNIVERSITY'] as const)
      console.log(`  ${k}: levels ${config.kinds[k].levels.map(([m, p]) => `${m}->${p}%`).join(', ')}; cap ${config.kinds[k].capEgp} EGP a visit`);
    console.log(`  active window ${config.activeDays} days, opens at ${config.minMembersToOpen} members, ${config.verificationsPerUserPerDay} card checks per cashier a day, year ends ${config.academicYearEnds}, level-up gems ${config.levelUpGems}`);
    const prices = await pool.request().input('t', tenant).query<{ ProID: number; SPrice1: number | null }>(`SELECT ProID, SPrice1 FROM dbo.TblPro WHERE TenantId=@t`);
    const priceOf = new Map((prices.recordset as { ProID: number; SPrice1: number | null }[]).map((p) => [Number(p.ProID), Number(p.SPrice1 ?? 0)]));
    console.log(`Services with the school discount: ${config.services.length}`);
    for (const s of config.services) console.log(`  service ${s.proId} "${serviceNames.get(s.proId) ?? '?'}" price ${priceOf.get(s.proId) ?? '?'} floor ${s.floorPrice}`);
    const n = await pool.request().input('t', tenant).query<Record<string, number>>(`
      SELECT
        (SELECT COUNT(*) FROM dbo.CutClubSchool WHERE TenantId=@t AND Status<>N'MERGED') AS Schools,
        (SELECT COUNT(*) FROM dbo.CutClubSchoolMember WHERE TenantId=@t AND Status=N'PENDING') AS Pending,
        (SELECT COUNT(*) FROM dbo.CutClubSchoolMember WHERE TenantId=@t AND Status=N'VERIFIED') AS Verified,
        (SELECT COUNT(*) FROM dbo.CutClubSchoolDiscountUse WHERE TenantId=@t AND Status=N'APPLIED' AND InvID IS NOT NULL) AS Uses,
        (SELECT ISNULL(SUM(DiscountAmount),0) FROM dbo.CutClubSchoolDiscountUse WHERE TenantId=@t AND Status=N'APPLIED' AND InvID IS NOT NULL) AS Given,
        (SELECT ISNULL(SUM(CAST(Gems AS INT)),0) FROM dbo.CutClubSchoolGemAward WHERE TenantId=@t AND Status=N'ACTIVE') AS Gems`);
    console.log('Numbers:', JSON.stringify(n.recordset[0]));
  } finally {
    await closePool().catch(() => undefined);
  }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
