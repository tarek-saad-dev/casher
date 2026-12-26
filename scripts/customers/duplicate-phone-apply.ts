#!/usr/bin/env npx tsx
/**
 * APPLY the duplicate-phone merge on the VPS (owner request, Tarek 2026-12-26). Runs only with
 * EXPECT_GROUPS and EXPECT_RENAMES equal to what the dry run he approved showed; if the plan has
 * changed, nothing is touched. Audit lines (full deleted rows, keys of every moved row) go to a file
 * on the VPS only, never to the public log. The log shows counts only.
 */
import fs from 'fs';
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
  const expectGroups = Number(process.env.EXPECT_GROUPS);
  const expectRenames = Number(process.env.EXPECT_RENAMES);
  const auditDir = process.env.AUDIT_DIR || '';
  if (!Number.isInteger(expectGroups) || !Number.isInteger(expectRenames)) throw new Error('EXPECT_GROUPS and EXPECT_RENAMES are required');
  if (!auditDir.startsWith('/home/')) throw new Error('AUDIT_DIR must be under /home');
  fs.mkdirSync(auditDir, { recursive: true, mode: 0o700 });
  const file = path.join(auditDir, `customer-phone-merge-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);
  const fd = fs.openSync(file, 'a', 0o600);
  const { getPool, closePool } = await import('../../src/lib/db');
  const { mergeDuplicatePhones } = await import('./duplicate-phone-merge-core');
  try {
    const pool = await getPool();
    const db = (await pool.request().query('SELECT DB_NAME() AS Db')).recordset[0].Db;
    console.log(`Database: ${db}`);
    const res = await mergeDuplicatePhones(pool, {
      expectGroups, expectRenames,
      onAudit: (a) => fs.writeSync(fd, JSON.stringify(a) + '\n'),
    });
    fs.fsyncSync(fd);
    console.log(`Groups planned: ${res.groups}; merged: ${res.merged}; failed and left as they were: ${res.failed}`);
    console.log(`Rows moved to the kept profiles: ${res.rowsMoved}; wallets combined: ${res.walletsCombined}; coins moved: ${res.coinsMoved}`);
    console.log(`Country-code-only numbers rewritten to 01…: ${res.renamed}; changed since the dry run (left): ${res.renameFailed}`);
    const reasons = new Map<string, number>();
    for (const a of res.audits) if (a.status === 'failed') reasons.set(a.error ?? 'unknown', (reasons.get(a.error ?? 'unknown') ?? 0) + 1);
    for (const [k, v] of reasons) console.log(`  failed: ${v} x ${k.replace(/\d{3,}/g, '#')}`);
    console.log(`Audit file on the VPS: ${path.basename(file)}`);
  } finally {
    fs.closeSync(fd);
    await closePool().catch(() => {});
  }
}

main().catch((err) => { console.error(err instanceof Error ? err.message : err); process.exit(1); });
