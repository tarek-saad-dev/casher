import Module from 'node:module';
import assert from 'node:assert/strict';
const loader = Module as unknown as { _load: (request: string, ...args: unknown[]) => unknown };
const original = loader._load;
loader._load = function(request, ...args) { return request === 'server-only' ? {} : original.call(loader, request, ...args); };

async function main() {
  const { getPool, closePool, sql } = await import('../../src/lib/db');
  const { saveSqlPartnersOverridesInTransaction, emptyRevision, canonicalMonth, monthHash } = await import('../../src/lib/reports/partnersEmployeeOverridesSql');
  const { applyFieldAdjust } = await import('../../src/lib/reports/partnersEmployeeOverrides');
  const { resolveLegacyBranchTenantId } = await import('../../src/platform/masterData/tenantScope');
  const pool = await getPool();
  try {
    const identity = (await pool.request().query('SELECT DB_NAME() db,SUSER_SNAME() login')).recordset[0];
    assert.equal(identity.db,'last132_agent'); assert.equal(identity.login,'drvo_agent');
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const b = (await tx.request().query(`SELECT TOP(1) l.LegacyBranchId AS branchId
        FROM dbo.Location l JOIN dbo.Tenant t ON t.TenantId=l.TenantId
        WHERE l.Status=N'active' AND t.Status=N'active' AND l.LegacyBranchId IS NOT NULL ORDER BY l.LegacyBranchId`)).recordset[0];
      assert.ok(b); const branch = Number(b.branchId);
      const tenant = await resolveLegacyBranchTenantId(branch,tx);
      const period='2099-12';
      const actor=Number((await tx.request().query('SELECT TOP(1) UserID FROM dbo.TblUser WHERE UserID>0 ORDER BY UserID')).recordset[0]?.UserID);
      assert.ok(actor>0);
      await tx.request().query(`IF NOT EXISTS(SELECT 1 FROM dbo.PartnerOverrideCutover)
        INSERT dbo.PartnerOverrideCutover(Id,SourceHash,ImportedMonths,BackupReference)
        VALUES(1,REPLICATE('0',64),0,N'rollback-only staging fixture')`);
      const scope=()=>tx.request().input('tenant',sql.UniqueIdentifier,tenant).input('branch',sql.Int,branch).input('month',sql.Char(7),period);
      assert.equal((await scope().query('SELECT COUNT(*) AS n FROM dbo.PartnerOverrideMonth WHERE TenantId=@tenant AND BranchId=@branch AND MonthKey=@month')).recordset[0].n,0);
      const first={22:{salaryAndTarget:6000,advanceExcess:0}};
      const saved=await saveSqlPartnersOverridesInTransaction(tx,branch,period,first,emptyRevision,actor);
      assert.ok(saved);
      assert.equal(applyFieldAdjust(9000,saved[period][22].salaryAndTarget).value,6000);
      assert.equal(applyFieldAdjust(500,saved[period][22].advanceExcess).value,0);
      assert.equal(await saveSqlPartnersOverridesInTransaction(tx,branch,period,{},emptyRevision,actor),null);
      const reset=await saveSqlPartnersOverridesInTransaction(tx,branch,period,{},monthHash(canonicalMonth(first)),actor);
      assert.ok(reset); assert.equal(reset[period],undefined);
      const audit=(await scope().query('SELECT ActorUserId,BeforePayload,AfterPayload FROM dbo.PartnerOverrideAudit WHERE TenantId=@tenant AND BranchId=@branch AND MonthKey=@month ORDER BY AuditId')).recordset;
      assert.equal(audit.length,2); assert.equal(audit[0].ActorUserId,actor);
      assert.equal(audit[0].BeforePayload,'{}'); assert.equal(audit[0].AfterPayload,canonicalMonth(first));
      assert.equal(audit[1].BeforePayload,canonicalMonth(first)); assert.equal(audit[1].AfterPayload,'{}');
      console.log('PARTNER_SQL_TRANSACTION_AND_AUDIT_PASS');
    } finally { await tx.rollback(); }
    const remaining=await pool.request().query("SELECT COUNT(*) AS n FROM dbo.PartnerOverrideAudit WHERE MonthKey='2099-12'");
    assert.equal(remaining.recordset[0].n,0);
    console.log('PARTNER_SQL_ROLLBACK_CLEANUP_PASS');
  } finally { await closePool(); }
}
main().catch(e=>{console.error(e instanceof Error?e.message:'Staging partner smoke failed');process.exitCode=1;});
