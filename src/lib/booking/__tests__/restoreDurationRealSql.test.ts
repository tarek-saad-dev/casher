/**
 * Runs the restored-booking duration query on a disposable SQL Server 2022 container at
 * compatibility level 110, below production's (no STRING_SPLIT there). CI only, never staging
 * or production; shares the CUT STORE disposable server's gates.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mssql from 'mssql';
import { restoreDurationSql } from '../restoreDurationSql';

const enabled = process.env.CI === 'true' && process.env.CUT_STORE_EPHEMERAL_SQL === '1' &&
  process.env.CUT_STORE_EPHEMERAL_HOST === '127.0.0.1' && !!process.env.CUT_STORE_EPHEMERAL_SA_PASSWORD &&
  !process.env.CLOUD_DB_SERVER && !process.env.DB_SERVER;
const DB = 'restore_duration_disposable';
const cfg = (database: string) => ({
  server: '127.0.0.1', port: 1433, database, user: 'sa', password: process.env.CUT_STORE_EPHEMERAL_SA_PASSWORD!,
  options: { encrypt: false, trustServerCertificate: true },
});
let pool: mssql.ConnectionPool;

describe.skipIf(!enabled)('restored booking duration at compatibility level 110', () => {
  beforeAll(async () => {
    const root = await new mssql.ConnectionPool(cfg('master')).connect();
    try {
      await root.request().query(`IF DB_ID(N'${DB}') IS NOT NULL THROW 51963,'RESTORE_DURATION_DB_COLLISION',1; CREATE DATABASE ${DB};`);
      await root.request().query(`ALTER DATABASE ${DB} SET COMPATIBILITY_LEVEL = 110;`);
    } finally { await root.close(); }
    pool = await new mssql.ConnectionPool(cfg(DB)).connect();
    await pool.request().batch(`
      CREATE TABLE dbo.TblServices(ProID INT PRIMARY KEY, DurationMinutes INT NULL);
      INSERT dbo.TblServices VALUES (1, 30), (2, 45), (3, NULL);`);
  }, 60_000);
  afterAll(async () => { await pool?.close(); });

  it('the old STRING_SPLIT form fails at this level, the new one sums the services', async () => {
    await expect(pool.request().query(`SELECT value FROM STRING_SPLIT('1,2', ',')`)).rejects.toThrow(/STRING_SPLIT/);
    const r = await pool.request().query(restoreDurationSql([1, 2, 3])!);
    expect(r.recordset[0].totalDuration).toBe(75);
    const none = await pool.request().query(restoreDurationSql([99])!);
    expect(none.recordset[0].totalDuration).toBe(30);
  });
});
