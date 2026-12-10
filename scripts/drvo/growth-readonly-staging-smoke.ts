/** Dedicated staging SQL proof: no application boot, migrations, inserts or deletes. */
import sql from 'mssql';
import { randomUUID } from 'node:crypto';
import { BOOKING_GROWTH_SQL } from '../../src/lib/growth/bookingGrowthSql';

async function main() {
  if (process.env.GROWTH_STAGING_READ_ONLY !== '1' || !process.env.DRVO_STAGING_DB_PASSWORD) throw new Error('Missing explicit staging gate');
  const pool = new sql.ConnectionPool({
    server: '127.0.0.1', port: 14330, database: 'last132_agent', user: 'drvo_agent',
    password: process.env.DRVO_STAGING_DB_PASSWORD,
    options: { encrypt: false, trustServerCertificate: true, enableArithAbort: true },
    connectionTimeout: 15000, requestTimeout: 20000, pool: { min: 0, max: 1, idleTimeoutMillis: 5000 },
  });
  try {
    await pool.connect();
    const identity = (await pool.request().query('SELECT DB_NAME() AS db, SUSER_SNAME() AS login')).recordset[0];
    if (identity?.db !== 'last132_agent' || String(identity?.login).toLowerCase() !== 'drvo_agent') throw new Error('Unexpected database identity');
    console.log('Staging DB/login verified');
    const locations = (await pool.request().query(`
      SELECT l.TenantId, l.LegacyBranchId, l.BranchCode, l.Timezone
      FROM dbo.Location l JOIN dbo.Tenant t ON t.TenantId=l.TenantId
      WHERE t.Code=N'CASHER_BOOT' AND t.Status=N'active' AND l.Status=N'active'
        AND l.BranchCode IN (N'GLEEM',N'CAMP_CAESAR')
      ORDER BY l.BranchCode
    `)).recordset;
    if (locations.length !== 2 || new Set(locations.map(l=>l.BranchCode)).size !== 2) throw new Error('Expected two active CUT staging locations');
    const unrelated = randomUUID();
    const unrelatedCount = (await pool.request().input('tenant',sql.UniqueIdentifier,unrelated).query('SELECT COUNT_BIG(*) AS n FROM dbo.Tenant WHERE TenantId=@tenant')).recordset[0];
    if (Number(unrelatedCount.n) !== 0) throw new Error('Unexpected test identity collision');
    const foreign = (await pool.request().input('owner',sql.UniqueIdentifier,locations[0].TenantId)
      .query("SELECT TOP (1) TenantId FROM dbo.Tenant WHERE TenantId<>@owner AND Status=N'active' ORDER BY TenantId")).recordset[0];
    let verified = 0, foreignVerified = 0;
    const now = new Date();
    for (const location of locations) {
      const parts = new Intl.DateTimeFormat('en-CA',{timeZone:location.Timezone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);
      const part = (name:string) => Number(parts.find(p=>p.type===name)?.value);
      const end = Date.UTC(part('year'),part('month')-1,part('day'));
      const date = (ms:number) => new Date(ms).toISOString().slice(0,10);
      for (const days of [7,30,90]) {
        const request = (tenant:string) => pool.request().input('tenant',sql.UniqueIdentifier,tenant).input('branch',sql.Int,location.LegacyBranchId).input('from',sql.Date,date(end-days*86400000)).input('end',sql.Date,date(end));
        const start=performance.now();
        const grouped = (await request(location.TenantId).query(BOOKING_GROWTH_SQL)).recordset;
        let total=0;
        for (const row of grouped) {
          const count=Number(row.count), linked=Number(row.linked);
          if (!Number.isSafeInteger(count)||count<0||!Number.isSafeInteger(linked)||linked<0||linked>count) throw new Error('Invalid staged aggregate');
          total+=count;
        }
        const control=(await request(location.TenantId).query(`
          SELECT COUNT_BIG(*) AS n FROM dbo.Bookings b
          WHERE b.BranchID=@branch AND b.BookingDate>=@from AND b.BookingDate<@end
          AND EXISTS (SELECT 1 FROM dbo.Location l WHERE l.TenantId=@tenant AND l.LegacyBranchId=b.BranchID)
        `)).recordset[0];
        if (total!==Number(control.n)) throw new Error('Staging count mismatch (including possible concurrent fixture changes)');
        const assertDenied = async (tenant:string) => {
          try {
            await request(tenant).query(BOOKING_GROWTH_SQL);
          } catch (err) {
            if ((err as {number?:number})?.number === 51040) return;
            throw new Error('Unexpected ownership-denial result');
          }
          throw new Error('Cross-tenant ownership was not denied');
        };
        await assertDenied(unrelated);
        if (foreign?.TenantId) {
          await assertDenied(String(foreign.TenantId));
          foreignVerified++;
        }
        verified++;
        console.log(location.BranchCode+' '+days+' days: aggregate and unrelated-tenant isolation PASS; '+Math.round(performance.now()-start)+' ms');
      }
    }
    console.log('Read-only SQL windows verified: '+verified+'/6. Empty datasets are valid; this does not prove live authenticated UI behavior or query plan/index efficiency.');
    console.log(foreign ? 'Existing foreign tenant denial verified: '+foreignVerified+'/6.' : 'Existing foreign tenant denial SKIPPED: no active foreign tenant in staging. Synthetic SQL collision tests remain required.');
  } finally { if (pool.connected) await pool.close(); }
}
main().catch(()=>{console.error('Growth staging proof failed. No business data or SQL error details logged.');process.exitCode=1;});
