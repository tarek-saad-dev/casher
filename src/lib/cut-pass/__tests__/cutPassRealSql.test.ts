/**
 * CUT PASS on a real SQL Server (disposable container, CI only; cut-pass-real-sql.yml).
 * Applies migration 059 twice on a minimal synthetic schema, then runs the real sale-transaction,
 * delete and target code against it. Never runs against any configured database.
 */
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mssql from 'mssql';

let pool: mssql.ConnectionPool | null = null;
vi.mock('@/lib/db', async () => ({ sql: (await import('mssql')).default, getPool: async () => { if (!pool) throw Error('POOL_REQUIRED'); return pool; } }));

import { executeSqlFile } from '../../../../scripts/drvo/sqlBatch';
import { applyCutPassOnNewSale, assertCutPassInvoiceNotEdited, reverseCutPassBeforeSaleDeletion } from '../saleTransaction';
import { readCutPassTargetRows, readCutPassLiability, readPosCutPassState } from '../sql';
import { CutPassError } from '../model';

const enabled = process.env.CI === 'true' && process.env.CUT_PASS_EPHEMERAL_SQL === '1' && process.env.CUT_PASS_EPHEMERAL_HOST === '127.0.0.1'
  && !process.env.DB_SERVER && !process.env.CLOUD_DB_SERVER;
const T = '413d433e-f36b-1410-8820-009ec495c7e1';
const SCHEMA = path.join(process.cwd(), 'db/drvo-migrations/059-cut-pass/schema.sql');
const REQUESTS = path.join(process.cwd(), 'db/drvo-migrations/066-cut-pass-requests/schema.sql');

async function atomic<R>(fn: (tx: mssql.Transaction) => Promise<R>): Promise<R> {
  const tx = new mssql.Transaction(pool!);
  await tx.begin(mssql.ISOLATION_LEVEL.SERIALIZABLE);
  try { const r = await fn(tx); await tx.commit(); return r; } catch (e) { await tx.rollback().catch(() => null); throw e; }
}
async function lines(tx: mssql.Transaction, invId: number, rows: { proId: number; emp: number; price: number; net: number }[]) {
  await new mssql.Request(tx).input('id', mssql.Int, invId).query(`INSERT dbo.TblinvServHead(invID,invType,invDate,BranchID) VALUES(@id,N'مبيعات','2026-12-27',1)`);
  for (const r of rows) {
    await new mssql.Request(tx).input('id', mssql.Int, invId).input('p', mssql.Int, r.proId).input('e', mssql.Int, r.emp).input('s', mssql.Decimal(10, 2), r.price).input('n', mssql.Decimal(10, 2), r.net)
      .query(`INSERT dbo.TblinvServDetail(invID,invType,ProID,EmpID,Qty,SPrice,SPriceAfterDis) VALUES(@id,N'مبيعات',@p,@e,1,@s,@n)`);
  }
}
const base = { tenantId: T, branchId: 1, invType: 'مبيعات', headerDiscountValue: 0, headerDiscountPercent: 0 };

describe.skipIf(!enabled)('CUT PASS on real SQL', () => {
  beforeAll(async () => {
    const master = await new mssql.ConnectionPool({ server: '127.0.0.1', port: 1433, database: 'master', user: 'sa', password: process.env.CUT_PASS_EPHEMERAL_SA_PASSWORD!, options: { encrypt: false, trustServerCertificate: true } }).connect();
    await master.request().query(`IF DB_ID('CutPassSmoke') IS NULL CREATE DATABASE CutPassSmoke`);
    await master.close();
    pool = await new mssql.ConnectionPool({ server: '127.0.0.1', port: 1433, database: 'CutPassSmoke', user: 'sa', password: process.env.CUT_PASS_EPHEMERAL_SA_PASSWORD!, options: { encrypt: false, trustServerCertificate: true } }).connect();
    await pool.request().batch(`
      CREATE TABLE dbo.TblPro(ProID INT PRIMARY KEY, TenantId UNIQUEIDENTIFIER NOT NULL, ProName NVARCHAR(80), ProNameAr NVARCHAR(80), SPrice1 DECIMAL(10,2), isDeleted BIT NULL);
      CREATE TABLE dbo.TblinvServHead(invID INT NOT NULL, invType NVARCHAR(20) NOT NULL, invDate DATE NOT NULL, BranchID INT NOT NULL, PRIMARY KEY(invID, invType));
      CREATE TABLE dbo.TblinvServDetail(ID INT IDENTITY(1,1) PRIMARY KEY, invID INT, invType NVARCHAR(20), ProID INT, EmpID INT NULL, Qty DECIMAL(8,2), SPrice DECIMAL(10,2), SPriceAfterDis DECIMAL(10,2));`);
    await executeSqlFile(pool, SCHEMA);
    await executeSqlFile(pool, SCHEMA); // re-runnable
    await executeSqlFile(pool, REQUESTS);
    await executeSqlFile(pool, REQUESTS); // re-runnable
    await pool.request().input('t', mssql.UniqueIdentifier, T).query(`
      INSERT dbo.TblPro VALUES(10,@t,N'Hair & Beard',N'شعر ودقن',250,0),(30,@t,N'Hot towel',N'فوطة سخنة',50,0),(900,@t,N'CUT PASS',N'PASS شعر ودقن ×4',1000,0);
      INSERT dbo.TblPassProduct(TenantId,NameAr,SaleProID,ValidityDays,Status) VALUES(@t,N'PASS شعر ودقن ×4',900,120,N'ACTIVE');
      INSERT dbo.TblPassProductItem(PassProductID,ProID,Qty,IsBonus) SELECT PassProductID,10,4,0 FROM dbo.TblPassProduct;
      INSERT dbo.TblPassProductItem(PassProductID,ProID,Qty,IsBonus) SELECT PassProductID,30,4,1 FROM dbo.TblPassProduct;`);
    process.env.CUT_PASS_ENABLED = 'true';
  });
  afterAll(async () => { await pool?.close(); pool = null; });
  beforeEach(async () => {
    await pool!.request().query(`DELETE dbo.TblClientPassRequest; DELETE dbo.TblClientPassUnit; DELETE dbo.TblClientPass; DELETE dbo.TblinvServDetail; DELETE dbo.TblinvServHead;`);
  });

  async function sell(invId = 1, clientId = 501) {
    return atomic(async (tx) => {
      await lines(tx, invId, [{ proId: 900, emp: 7, price: 1000, net: 1000 }]);
      return applyCutPassOnNewSale(tx, { ...base, clientId, invId, items: [{ proId: 900, qty: 1 }], lineNets: [1000], unitIds: [] });
    });
  }
  const units = async () => (await pool!.request().query<{ UnitID: number; ProID: number; IsBonus: boolean; UnitValue: number; Status: string; UsedDetailID: number | null }>(
    `SELECT UnitID, ProID, IsBonus, UnitValue, Status, UsedDetailID FROM dbo.TblClientPassUnit ORDER BY UnitID`)).recordset;

  it('selling the card makes 4 visits of 250 and 4 gift towels of 0, and needs a customer', async () => {
    expect(await sell()).toEqual({ issued: 1, used: 0 });
    const u = await units();
    expect(u.filter((x) => !x.IsBonus).map((x) => Number(x.UnitValue))).toEqual([250, 250, 250, 250]);
    expect(u.filter((x) => x.IsBonus).map((x) => Number(x.UnitValue))).toEqual([0, 0, 0, 0]);
    const liability = await readCutPassLiability(T);
    expect(liability).toMatchObject({ openValue: 1000, openVisits: 4, openGifts: 4, activeCards: 1, soldTotal: 1000 });
    await expect(atomic(async (tx) => {
      await lines(tx, 2, [{ proId: 900, emp: 7, price: 1000, net: 1000 }]);
      return applyCutPassOnNewSale(tx, { ...base, clientId: null, invId: 2, items: [{ proId: 900, qty: 1 }], lineNets: [1000], unitIds: [] });
    })).rejects.toBeInstanceOf(CutPassError);
    expect((await pool!.request().query(`SELECT COUNT(*) n FROM dbo.TblinvServHead WHERE invID=2`)).recordset[0].n).toBe(0);
  });

  it('uses a visit and a gift on 100%-off lines, counts the target at 250, and never twice', async () => {
    await sell();
    const u = await units();
    const visit = u.find((x) => !x.IsBonus)!; const towel = u.find((x) => x.IsBonus)!;
    const r = await atomic(async (tx) => {
      await lines(tx, 3, [{ proId: 10, emp: 8, price: 250, net: 0 }, { proId: 30, emp: 8, price: 50, net: 0 }]);
      return applyCutPassOnNewSale(tx, { ...base, clientId: 501, invId: 3, items: [{ proId: 10, qty: 1 }, { proId: 30, qty: 1 }], lineNets: [0, 0], unitIds: [visit.UnitID, towel.UnitID] });
    });
    expect(r).toEqual({ issued: 0, used: 2 });
    const target = await readCutPassTargetRows(pool!, { fromDate: '2026-12-27', toDate: '2026-12-27', branchId: 1 });
    expect(target.saleLines).toEqual([{ invID: 1, invType: 'مبيعات', saleProId: 900 }]);
    expect(target.usedLines.map((x) => Number(x.unitValue)).sort()).toEqual([0, 250]);
    await expect(atomic(async (tx) => {
      await lines(tx, 4, [{ proId: 10, emp: 8, price: 250, net: 0 }]);
      return applyCutPassOnNewSale(tx, { ...base, clientId: 501, invId: 4, items: [{ proId: 10, qty: 1 }], lineNets: [0], unitIds: [visit.UnitID] });
    })).rejects.toMatchObject({ code: 'CUT_PASS_UNIT_UNAVAILABLE' });
    const state = await readPosCutPassState(T, 1, 501);
    expect(state.passes[0]).toMatchObject({ usedCount: 1, totalCount: 4 });
    expect(state.passes[0]!.units).toHaveLength(6);
  });

  it('refuses a visit with no fully discounted line, another customer\'s card and a paid line', async () => {
    await sell();
    const visit = (await units()).find((x) => !x.IsBonus)!;
    await expect(atomic(async (tx) => {
      await lines(tx, 5, [{ proId: 10, emp: 8, price: 250, net: 250 }]);
      return applyCutPassOnNewSale(tx, { ...base, clientId: 501, invId: 5, items: [{ proId: 10, qty: 1 }], lineNets: [250], unitIds: [visit.UnitID] });
    })).rejects.toMatchObject({ code: 'CUT_PASS_LINE_MISSING' });
    await expect(atomic(async (tx) => {
      await lines(tx, 6, [{ proId: 10, emp: 8, price: 250, net: 0 }]);
      return applyCutPassOnNewSale(tx, { ...base, clientId: 777, invId: 6, items: [{ proId: 10, qty: 1 }], lineNets: [0], unitIds: [visit.UnitID] });
    })).rejects.toMatchObject({ code: 'CUT_PASS_UNIT_UNAVAILABLE' });
    expect((await units()).every((x) => x.Status === 'ACTIVE')).toBe(true);
  });

  it('two cashiers using the same visit at once: exactly one wins', async () => {
    await sell();
    const visit = (await units()).find((x) => !x.IsBonus)!;
    const attempt = (invId: number) => atomic(async (tx) => {
      await lines(tx, invId, [{ proId: 10, emp: 8, price: 250, net: 0 }]);
      return applyCutPassOnNewSale(tx, { ...base, clientId: 501, invId, items: [{ proId: 10, qty: 1 }], lineNets: [0], unitIds: [visit.UnitID] });
    });
    const results = await Promise.allSettled([attempt(10), attempt(11)]);
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect((await units()).filter((x) => x.Status === 'USED')).toHaveLength(1);
  });

  it('deleting the visit invoice gives the visit back; a card with a used visit can\'t be deleted; an unused one is cancelled', async () => {
    await sell();
    const visit = (await units()).find((x) => !x.IsBonus)!;
    await atomic(async (tx) => {
      await lines(tx, 7, [{ proId: 10, emp: 8, price: 250, net: 0 }]);
      return applyCutPassOnNewSale(tx, { ...base, clientId: 501, invId: 7, items: [{ proId: 10, qty: 1 }], lineNets: [0], unitIds: [visit.UnitID] });
    });
    await expect(atomic((tx) => assertCutPassInvoiceNotEdited(tx, T, 7))).rejects.toMatchObject({ code: 'CUT_PASS_INVOICE_LOCKED' });
    await expect(atomic((tx) => reverseCutPassBeforeSaleDeletion(tx, T, 1))).rejects.toMatchObject({ code: 'CUT_PASS_IN_USE' });
    await atomic((tx) => reverseCutPassBeforeSaleDeletion(tx, T, 7));
    expect((await units()).every((x) => x.Status === 'ACTIVE' && x.UsedDetailID === null)).toBe(true);
    await atomic((tx) => reverseCutPassBeforeSaleDeletion(tx, T, 1));
    expect((await units()).every((x) => x.Status === 'CANCELLED')).toBe(true);
    const p = await pool!.request().query(`SELECT Status FROM dbo.TblClientPass`);
    expect(p.recordset).toEqual([{ Status: 'CANCELLED' }]);
  });

  it('the last visit closes the card as used up', async () => {
    await sell();
    const main = (await units()).filter((x) => !x.IsBonus);
    const gifts = (await units()).filter((x) => x.IsBonus);
    await atomic(async (tx) => {
      await lines(tx, 8, [...main.map(() => ({ proId: 10, emp: 8, price: 250, net: 0 })), ...gifts.map(() => ({ proId: 30, emp: 8, price: 50, net: 0 }))]);
      return applyCutPassOnNewSale(tx, { ...base, clientId: 501, invId: 8, items: [], lineNets: [], unitIds: [...main, ...gifts].map((x) => x.UnitID) });
    });
    const p = await pool!.request().query(`SELECT Status FROM dbo.TblClientPass`);
    expect(p.recordset).toEqual([{ Status: 'USED_UP' }]);
  });

  it('a card asked for in CUT CLUB shows at the POS, closes on the sale, and opens again if that sale is deleted', async () => {
    await pool!.request().input('t', mssql.UniqueIdentifier, T).query(`
      INSERT dbo.TblClientPassRequest(TenantId,ClientID,PassProductID) SELECT @t,501,PassProductID FROM dbo.TblPassProduct`);
    const before = await readPosCutPassState(T, 1, 501);
    expect(before.requests).toEqual([expect.objectContaining({ nameAr: 'PASS شعر ودقن ×4', saleProId: 900, price: 1000 })]);
    expect((await readPosCutPassState(T, 1, 502)).requests).toEqual([]);
    await sell(1, 501);
    const r = await pool!.request().query(`SELECT Status, SaleInvID, ClientPassID FROM dbo.TblClientPassRequest`);
    expect(r.recordset).toEqual([expect.objectContaining({ Status: 'FULFILLED', SaleInvID: 1 })]);
    expect(r.recordset[0].ClientPassID).not.toBeNull();
    expect((await readPosCutPassState(T, 1, 501)).requests).toEqual([]);
    await atomic((tx) => reverseCutPassBeforeSaleDeletion(tx, T, 1));
    const back = await pool!.request().query(`SELECT Status, SaleInvID FROM dbo.TblClientPassRequest`);
    expect(back.recordset).toEqual([{ Status: 'REQUESTED', SaleInvID: null }]);
  });

  it('another customer buying the same card leaves the request open', async () => {
    await pool!.request().input('t', mssql.UniqueIdentifier, T).query(`
      INSERT dbo.TblClientPassRequest(TenantId,ClientID,PassProductID) SELECT @t,501,PassProductID FROM dbo.TblPassProduct`);
    await sell(1, 777);
    const r = await pool!.request().query(`SELECT Status FROM dbo.TblClientPassRequest`);
    expect(r.recordset).toEqual([{ Status: 'REQUESTED' }]);
  });
});
