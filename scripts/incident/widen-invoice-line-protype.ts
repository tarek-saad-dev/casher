#!/usr/bin/env npx tsx
/**
 * Owner-approved 2026-12-25 (no backup, per owner): widen dbo.TblinvServDetail.ProType from
 * nvarchar(2) to nvarchar(20) so sale lines can store 'serv' / 'pro' (product target capture needs it).
 * Widening an nvarchar column keeps every existing value. Prints schema facts only; no customer data.
 * MODE=check  : print the column, and anything that depends on it (indexes, stats, constraints,
 *               schema-bound modules, computed columns); no writes.
 * MODE=apply  : refuse if anything depends on it; otherwise ALTER COLUMN and print the new type.
 */
import path from 'path';
import Module from 'module';
import dotenv from 'dotenv';

dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });
dotenv.config({ path: path.join(__dirname, '..', '..', '.env.local'), override: true });
const m = Module as unknown as { _load: (r: string, p: unknown, i: boolean) => unknown };
const orig = m._load;
m._load = function (r: string, p: unknown, i: boolean) { if (r === 'server-only') return {}; return orig.call(m, r, p, i); };

const DEPS = `
SELECT N'index' AS Kind, i.name AS Name FROM sys.index_columns ic JOIN sys.indexes i ON i.object_id=ic.object_id AND i.index_id=ic.index_id
 JOIN sys.columns c ON c.object_id=ic.object_id AND c.column_id=ic.column_id
 WHERE ic.object_id=OBJECT_ID(N'dbo.TblinvServDetail') AND c.name=N'ProType'
UNION ALL SELECT N'stats', s.name FROM sys.stats_columns sc JOIN sys.stats s ON s.object_id=sc.object_id AND s.stats_id=sc.stats_id
 JOIN sys.columns c ON c.object_id=sc.object_id AND c.column_id=sc.column_id
 WHERE sc.object_id=OBJECT_ID(N'dbo.TblinvServDetail') AND c.name=N'ProType' AND s.user_created=1
UNION ALL SELECT N'check', cc.name FROM sys.check_constraints cc WHERE cc.parent_object_id=OBJECT_ID(N'dbo.TblinvServDetail') AND cc.definition LIKE N'%ProType%'
UNION ALL SELECT N'default', dc.name FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id=dc.parent_object_id AND c.column_id=dc.parent_column_id
 WHERE dc.parent_object_id=OBJECT_ID(N'dbo.TblinvServDetail') AND c.name=N'ProType'
UNION ALL SELECT N'computed', c.name FROM sys.computed_columns c WHERE c.object_id=OBJECT_ID(N'dbo.TblinvServDetail') AND c.definition LIKE N'%ProType%'
UNION ALL SELECT N'schemabound', OBJECT_NAME(d.referencing_id) FROM sys.sql_expression_dependencies d
 JOIN sys.sql_modules sm ON sm.object_id=d.referencing_id
 WHERE d.referenced_id=OBJECT_ID(N'dbo.TblinvServDetail') AND sm.is_schema_bound=1`;

async function main() {
  const mode = process.env.MODE;
  if (mode !== 'check' && mode !== 'apply') throw new Error('MODE must be check or apply');
  const { getPool, closePool } = await import('../../src/lib/db');
  try {
    const pool = await getPool();
    const db = await pool.request().query<{ D: string }>('SELECT DB_NAME() AS D');
    console.log('Database: ' + db.recordset[0]?.D);
    const col = async () => (await pool.request().query<{ Ty: string; L: number; N: string }>(
      `SELECT DATA_TYPE AS Ty, CHARACTER_MAXIMUM_LENGTH AS L, IS_NULLABLE AS N FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA='dbo' AND TABLE_NAME='TblinvServDetail' AND COLUMN_NAME='ProType'`)).recordset[0];
    const before = await col();
    console.log(`ProType before: ${before?.Ty}(${before?.L}) null=${before?.N}`);
    const deps = (await pool.request().query<{ Kind: string; Name: string }>(DEPS)).recordset;
    console.log('Dependencies: ' + (deps.map(d => `${d.Kind}:${d.Name}`).join(', ') || 'none'));
    if (mode === 'check') return;
    if (!before || before.Ty !== 'nvarchar') throw new Error('Unexpected column shape; nothing changed');
    if (before.L >= 20 || before.L === -1) { console.log('Already wide enough; nothing changed'); return; }
    if (deps.length) throw new Error('Column has dependencies; nothing changed');
    await pool.request().batch(`SET LOCK_TIMEOUT 15000; ALTER TABLE dbo.TblinvServDetail ALTER COLUMN ProType nvarchar(20) ${before.N === 'YES' ? 'NULL' : 'NOT NULL'};`);
    const after = await col();
    console.log(`ProType after: ${after?.Ty}(${after?.L}) null=${after?.N}`);
    if (after?.L !== 20) throw new Error('Column did not change');
  } finally { await closePool(); }
}
main().catch((e) => { console.error('Failed: ' + (e instanceof Error ? e.message.slice(0, 300) : 'error')); process.exit(1); });
