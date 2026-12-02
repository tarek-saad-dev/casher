/** Operator-only one-time import from the protected file. No production action by agents. */
import Module from 'node:module';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import dotenv from 'dotenv';
import { resolveOverridesForBranch } from '../../src/lib/reports/partnersEmployeeOverrides';
dotenv.config({ path: path.resolve('.env') });
dotenv.config({ path: path.resolve('.env.local'), override: true });
const loader = Module as unknown as { _load: (request: string, ...args: unknown[]) => unknown };
const originalLoad = loader._load;
loader._load = function(request, ...args) { return request === 'server-only' ? {} : originalLoad.call(loader, request, ...args); };
const arg = (name: string) => process.argv.find(a => a.startsWith('--' + name + '='))?.slice(name.length + 3);
const state = '/home/casher/.local/state/casher/partners-employee-overrides.json';

async function main() {
  const { getPool, closePool, sql } = await import('../../src/lib/db');
  const { readOverridesFile } = await import('../../src/lib/reports/partnersEmployeeOverridesStore');
  const { canonicalMonth, monthHash, emptyRevision, assertSqlPartnersCutover, decodeMonth } = await import('../../src/lib/reports/partnersEmployeeOverridesSql');
  const { resolveLegacyBranchTenantId } = await import('../../src/platform/masterData/tenantScope');
  try {
    const pool = await getPool();
    const identity = (await pool.request().query('SELECT DB_NAME() AS db, SUSER_SNAME() AS login')).recordset[0];
    if (identity.db === 'last132' ? !process.argv.includes('--allow-production') : identity.db !== 'last132_agent' || identity.login !== 'drvo_agent') throw new Error('Unexpected database or login');
    if (process.argv.includes('--ready')) {
      await assertSqlPartnersCutover(pool);
      console.log('PARTNER_SQL_READY');
      return;
    }
    const source = identity.db === 'last132' ? state : arg('source');
    if (!source) throw new Error('Provide staging fixture source');
    const raw = await readFile(source);
    const sourceHash = createHash('sha256').update(raw).digest('hex');
    const file = await readOverridesFile(source, true);
    if (!raw.equals(await readFile(source))) throw new Error('Source changed while reading');
    const branches = (await pool.request().query('SELECT BranchID,BranchCode FROM dbo.TblBranch')).recordset as {BranchID:number; BranchCode:string}[];
    const byId = new Map(branches.map(b => [String(b.BranchID), b]));
    const branchIds = new Set(Object.keys(file.branches));
    if (Object.keys(file.legacy).length) {
      const gleem = branches.filter(b => b.BranchCode === 'GLEEM');
      if (gleem.length !== 1) throw new Error('Ambiguous legacy branch');
      branchIds.add(String(gleem[0].BranchID));
    }
    const expected: {tenant:string; branch:number; month:string; payload:string; revision:string}[] = [];
    for (const id of branchIds) {
      const b = byId.get(id);
      if (!b) throw new Error('Unmapped partner source branch');
      const tenant = await resolveLegacyBranchTenantId(b.BranchID, pool);
      for (const [month, rows] of Object.entries(resolveOverridesForBranch(file,b.BranchID,b.BranchCode))) {
        const payload = canonicalMonth(rows);
        expected.push({tenant,branch:b.BranchID,month,payload,revision:monthHash(payload)});
      }
    }
    const verify = async (ex: typeof pool | InstanceType<typeof sql.Transaction>) => {
      const actual = (await ex.request().query('SELECT TenantId,BranchId,MonthKey,Payload,Revision FROM dbo.PartnerOverrideMonth')).recordset;
      if (actual.length !== expected.length) throw new Error('Partner SQL import row count mismatch');
      const index = new Map(actual.map(r => [String(r.TenantId).toLowerCase()+'/'+r.BranchId+'/'+r.MonthKey,r]));
      for (const row of expected) {
        const got = index.get(row.tenant+'/'+row.branch+'/'+row.month);
        if (!got || got.Payload !== row.payload || got.Revision !== row.revision) throw new Error('Partner SQL import parity mismatch');
        decodeMonth(got.Payload, got.Revision);
      }
    };
    if (process.argv.includes('--verify-cutover')) {
      const marker = await assertSqlPartnersCutover(pool);
      if (marker.SourceHash !== sourceHash || marker.ImportedMonths !== expected.length) throw new Error('Approved source no longer matches imported state');
      await verify(pool);
      console.log('PARTNER_SQL_IMPORT_PARITY_OK');
      return;
    }
    if (!process.argv.includes('--apply')) {
      console.log(JSON.stringify({database:identity.db,sourceHash,months:expected.length,mode:'PLAN'}));
      return;
    }
    const backup = arg('backup-reference');
    if (arg('source-sha256') !== sourceHash || !backup || backup.length > 250 || !process.argv.includes('--writers-frozen')) throw new Error('Verified source hash, backup reference and frozen writers are required');
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const check = await tx.request().query(`SELECT
        (SELECT COUNT(*) FROM dbo.PartnerOverrideCutover WITH(UPDLOCK,HOLDLOCK)) AS markers,
        (SELECT COUNT(*) FROM dbo.PartnerOverrideMonth WITH(UPDLOCK,HOLDLOCK)) AS months,
        (SELECT COUNT(*) FROM dbo.PartnerOverrideAudit WITH(UPDLOCK,HOLDLOCK)) AS audits`);
      if (Object.values(check.recordset[0]).some(n => Number(n) !== 0)) throw new Error('SQL partner state already exists; refusing import overwrite');
      for (const row of expected) {
        await tx.request().input('tenant',sql.UniqueIdentifier,row.tenant).input('branch',sql.Int,row.branch).input('month',sql.Char(7),row.month)
          .input('payload',sql.NVarChar(sql.MAX),row.payload).input('revision',sql.Char(64),row.revision).input('empty',sql.Char(64),emptyRevision)
          .input('reason',sql.NVarChar(250),backup).query(`
            INSERT dbo.PartnerOverrideMonth(TenantId,BranchId,MonthKey,Payload,Revision) VALUES(@tenant,@branch,@month,@payload,@revision);
            INSERT dbo.PartnerOverrideAudit(TenantId,BranchId,MonthKey,BeforePayload,AfterPayload,BeforeRevision,AfterRevision,ActionCode,Reason)
            VALUES(@tenant,@branch,@month,N'{}',@payload,@empty,@revision,'IMPORT',@reason);`);
      }
      await verify(tx);
      if (!raw.equals(await readFile(source))) throw new Error('Source changed during SQL import');
      await tx.request().input('hash',sql.Char(64),sourceHash).input('count',sql.Int,expected.length).input('backup',sql.NVarChar(250),backup)
        .query('INSERT dbo.PartnerOverrideCutover(Id,SourceHash,ImportedMonths,BackupReference) VALUES(1,@hash,@count,@backup)');
      await tx.commit();
      console.log('PARTNER_SQL_IMPORT_COMMITTED');
    } catch(e) { await tx.rollback().catch(()=>{}); throw e; }
  } finally { await closePool(); }
}
main().catch(e=>{console.error(e instanceof Error ? e.message : 'Partner SQL cutover failed');process.exitCode=1;});
