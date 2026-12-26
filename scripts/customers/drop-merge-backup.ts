#!/usr/bin/env npx tsx
/**
 * Delete the backup taken before the duplicate-phone merge, once the merge is verified (owner asked,
 * Tarek 2026-12-26, because of server space). Only a file that msdb records as a full backup of the
 * connected database taken in the last 3 days can be deleted.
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
  const name = process.env.BACKUP_FILE || '';
  if (!/^last132_\d{8}T\d{6}Z\.bak$/.test(name)) throw new Error('BACKUP_FILE must look like last132_YYYYMMDDTHHMMSSZ.bak');
  const full = `/var/opt/mssql/backup/${name}`;
  const { getPool, closePool, sql } = await import('../../src/lib/db');
  try {
    const pool = await getPool();
    const rec = (await pool.request().input('p', sql.NVarChar(400), full).query(`
      SELECT TOP 1 bs.backup_finish_date AS Finished, bs.backup_size AS Size, bs.database_name AS Db
      FROM msdb.dbo.backupset bs JOIN msdb.dbo.backupmediafamily mf ON mf.media_set_id=bs.media_set_id
      WHERE mf.physical_device_name=@p AND bs.type='D' AND bs.database_name=DB_NAME()
        AND bs.backup_finish_date > DATEADD(DAY,-3,GETDATE())
      ORDER BY bs.backup_finish_date DESC`)).recordset[0];
    if (!rec) throw new Error('No recent full backup of this database is recorded at that path; nothing deleted.');
    console.log(`Backup found: ${name}, ${(Number(rec.Size) / 1024 / 1024).toFixed(0)} MB, finished ${new Date(rec.Finished).toISOString()}`);
    try {
      await pool.request().input('p', sql.NVarChar(400), full).query(`EXEC master.sys.xp_delete_files @p`);
      console.log('Deleted.');
    } catch (err) {
      console.log(`Could not delete it from here: ${err instanceof Error ? err.message.split('\n')[0] : err}`);
      process.exitCode = 2;
    }
  } finally {
    await closePool().catch(() => {});
  }
}
main().catch((err) => { console.error(err instanceof Error ? err.message : err); process.exit(1); });
