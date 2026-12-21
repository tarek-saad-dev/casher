/**
 * Read-only look at the agent tool trail.
 *
 * Prints the database it connected to, how many rows each table holds, and the newest rows, so a
 * pilot can be checked from a workflow run log without a database client or a person on the box.
 *
 * Read-only by construction: SELECT statements only. It is not imported by the app; it exists for the
 * "Agent Tools Pilot Check" workflow. It loads the environment and the pool exactly the way
 * scripts/drvo/production-migration-control.ts does, so it talks to the same database the app does.
 *
 * On the box, from the app directory:
 *   npx tsx scripts/agent-tools/pilot-check.ts --rows=20
 */
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import dotenv from 'dotenv';

const appDir = path.join(__dirname, '..', '..');
dotenv.config({ path: path.join(appDir, '.env') });
dotenv.config({ path: path.join(appDir, '.env.local'), override: true });

function argValue(name: string, fallback: number): number {
  const prefix = `--${name}=`;
  const found = process.argv.slice(2).find((arg) => arg.startsWith(prefix));
  if (!found) return fallback;
  const value = Number(found.slice(prefix.length));
  return Number.isFinite(value) ? value : fallback;
}

const rows = Math.min(100, Math.max(1, Math.floor(argValue('rows', 20))));

/** What the box is actually running: commit, build id, and whether the assistant is in the build. */
function printBuildState(): void {
  const appDirResolved = path.join(__dirname, '..', '..');
  const read = (relative: string): string => {
    try {
      return fs.readFileSync(path.join(appDirResolved, relative), 'utf8').trim().slice(0, 200);
    } catch {
      return '<missing>';
    }
  };
  const exists = (relative: string): string =>
    fs.existsSync(path.join(appDirResolved, relative)) ? 'yes' : 'no';

  let head = '<unknown>';
  try {
    head = execFileSync('git', ['-C', appDirResolved, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    head = '<git unavailable>';
  }

  console.log('\nBuild on the box:');
  console.log(`  git HEAD: ${head}`);
  console.log(`  .next/BUILD_ID: ${read('.next/BUILD_ID')}`);
  console.log(`  route build present: ${exists('.next/server/app/api/agent/assistant/status/route.js')}`);
  console.log(`  pos page build present: ${exists('.next/server/app/income/pos/page.js')}`);

  // The launcher label lives in the client bundle; if this is missing the browser has no button.
  let launcherChunks = 0;
  try {
    const staticDir = path.join(appDirResolved, '.next', 'static');
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.js')) {
          const content = fs.readFileSync(full, 'utf8');
          if (content.includes('مساعد الكاشير')) launcherChunks += 1;
        }
      }
    };
    if (fs.existsSync(staticDir)) walk(staticDir);
  } catch {
    launcherChunks = -1;
  }
  console.log(`  client chunks containing the launcher label: ${launcherChunks}`);
}

async function main(): Promise<void> {
  printBuildState();

  const { getPool, closePool } = await import('../../src/lib/db');
  const pool = await getPool();
  try {
    const db = await pool.request().query('SELECT DB_NAME() AS db;');
    console.log(`Database: ${db.recordset[0]?.db}`);

    const auditCount = await pool.request().query('SELECT COUNT_BIG(*) AS total FROM dbo.TblAgentToolAudit;');
    const escalationCount = await pool.request().query('SELECT COUNT_BIG(*) AS total FROM dbo.TblBotEscalation;');
    console.log(`dbo.TblAgentToolAudit rows: ${auditCount.recordset[0]?.total}`);
    console.log(`dbo.TblBotEscalation rows: ${escalationCount.recordset[0]?.total}`);

    const audit = await pool.request().query(`
      SELECT TOP (${rows})
        AuditId, CreatedAtUtc, ToolName, Status, HttpStatus, ErrorCode, DurationMs,
        UserId, TenantId, BranchId, RequestId
      FROM dbo.TblAgentToolAudit
      ORDER BY CreatedAtUtc DESC;`);

    console.log(`\nNewest ${audit.recordset.length} audit row(s):`);
    for (const row of audit.recordset) {
      console.log(
        JSON.stringify({
          at: row.CreatedAtUtc instanceof Date ? row.CreatedAtUtc.toISOString() : row.CreatedAtUtc,
          tool: row.ToolName,
          status: row.Status,
          httpStatus: row.HttpStatus,
          errorCode: row.ErrorCode,
          durationMs: row.DurationMs,
          userId: row.UserId,
          tenantId: row.TenantId,
          branchId: row.BranchId,
          requestId: row.RequestId,
          auditId: row.AuditId,
        }),
      );
    }

    const escalations = await pool.request().query(`
      SELECT TOP (${rows})
        EscalationId, CreatedAtUtc, Reason, Tag, Status, UserId, TenantId, BranchId, TurnId, RequestId,
        LEFT(Refusal, 200) AS RefusalPreview
      FROM dbo.TblBotEscalation
      ORDER BY CreatedAtUtc DESC;`);

    console.log(`\nNewest ${escalations.recordset.length} escalation row(s):`);
    for (const row of escalations.recordset) {
      console.log(
        JSON.stringify({
          at: row.CreatedAtUtc instanceof Date ? row.CreatedAtUtc.toISOString() : row.CreatedAtUtc,
          reason: row.Reason,
          tag: row.Tag,
          status: row.Status,
          userId: row.UserId,
          tenantId: row.TenantId,
          branchId: row.BranchId,
          turnId: row.TurnId,
          requestId: row.RequestId,
          refusal: row.RefusalPreview,
          escalationId: row.EscalationId,
        }),
      );
    }
  } finally {
    await closePool();
  }
}

main().catch((error) => {
  console.error(`Pilot check failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
