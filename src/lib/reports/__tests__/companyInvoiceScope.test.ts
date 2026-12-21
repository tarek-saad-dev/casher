import { createRequire } from 'node:module';
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (path: string) => {
    exec(sql: string): void;
    prepare(sql: string): { all(): Array<Record<string, unknown>>; get(): Record<string, unknown> | undefined };
    close(): void;
  };
};
import { describe, expect, it } from 'vitest';
import { companyCashMovePredicate, companyInvoicePredicate, productOnlyInvoiceSql, separatedProductInvoiceSql } from '../companyInvoiceScope';

// Execute the actual predicate with the minimal SQL Server -> SQLite syntax substitutions.
// Live SQL Server syntax/real schema are separately verified by staging.
function sqlite(sql: string) {
  return sql.replace(/dbo\./g, '').replace(/\bN'/g, "'")
    .replace(/\bISNULL\(/g, 'IFNULL(').replace(/CONVERT\(date, '20261201', 112\)/g, "'2026-12-01'")
    .replace(/CAST\((cm|productHead)\.invDate AS date\)/g, '$1.invDate');
}

describe('company-only invoice partition', () => {
  it('keeps mixed, empty, unknown and November invoices; excludes only proven December product invoices', () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(`
        CREATE TABLE TblinvServHead (invID int, invType text, BranchID int, invDate text, GrandTotal int);
        CREATE TABLE TblinvServDetail (invID int, invType text, ProID int, ProType text, EmpID int);
        CREATE TABLE TblPro (ProID int, ProType text, CatID int, TenantId int);
        CREATE TABLE TblCat (CatID int, CatType text, TenantId int);
        CREATE TABLE Location (LegacyBranchId int, TenantId int);
        CREATE TABLE TblCashMove (invID int, invType text, BranchID int, amount int, ExpINID int, inOut text, Notes text, invDate text);
        CREATE TABLE TblSettingValues (Name text, Value int);
        CREATE TABLE TreasuryMovementRegistry (Id int, TenantId int, CashMoveId int, TransferGroupKey text,
          IdempotencyKey text, Kind text, SourceRef text);
        INSERT INTO TblSettingValues VALUES ('SplitIncomeCatID',11),('SplitExpenseCatID',12);
        INSERT INTO Location VALUES (1,1),(2,2);
        INSERT INTO TblCat VALUES (1,'serv',1),(2,'pro',1),(2,'serv',2);
        INSERT INTO TblPro VALUES (1,'serv',1,1),(2,'product',2,1),(3,NULL,2,1),(4,'pro',2,2);
        INSERT INTO TblinvServHead VALUES
          (1,'مبيعات',1,'2026-12-01',100),(2,'مبيعات',1,'2026-12-01',200),
          (3,'مبيعات',1,'2026-12-02',300),(4,'مبيعات',1,'2026-11-30',400),
          (5,'مبيعات',1,'2026-12-02',500),(6,'مبيعات',1,'2026-12-02',600),
          (7,'مبيعات',1,'2026-12-02',700),(8,'مبيعات',1,'2026-12-02',800),
          (9,'مبيعات',1,'2026-12-02',900),(10,'مبيعات',2,'2026-12-02',1000);
        INSERT INTO TblinvServDetail VALUES
          (1,'مبيعات',1,NULL,1),
          (2,'مبيعات',2,NULL,NULL),(2,'مبيعات',3,' ',2),
          (3,'مبيعات',1,NULL,1),(3,'مبيعات',2,NULL,NULL),
          (4,'مبيعات',2,NULL,NULL),
          (6,'مبيعات',2,NULL,NULL),(6,'مبيعات',999,NULL,NULL),
          (7,'مبيعات',4,NULL,NULL),
          (8,'مبيعات',1,' PRO ',NULL),
          (9,'مبيعات',2,'serv',1),
          (10,'مبيعات',4,NULL,NULL);
        INSERT INTO TblCashMove (invID,invType,BranchID,amount) VALUES
          (2,'مبيعات',1,80),(2,'مبيعات',1,120),(3,'مبيعات',1,300),
          (2,'ايرادات',1,10),(2,'مبيعات',2,20),(4,'مبيعات',1,400);
        INSERT INTO TblCashMove VALUES
          (21,'ايرادات',1,100,11,'in','تسوية فاتورة 2 - حساب التسوية إلى نقدي','2026-12-01'),
          (22,'مصروفات',1,-100,12,'out','تسوية فاتورة 2 - حساب التسوية إلى نقدي','2026-12-03'),
          (23,'ايرادات',1,7,11,'in','تسوية فاتورة 3 - حساب التسوية إلى نقدي','2026-12-02'),
          (24,'ايرادات',1,9,99,'in','تسوية فاتورة 2 - حساب التسوية إلى نقدي','2026-12-01');
        ALTER TABLE TblCashMove ADD COLUMN ID int;
        ALTER TABLE TblCashMove ADD COLUMN BusinessDayID int;
        ALTER TABLE TblCashMove ADD COLUMN ShiftMoveID int;
        ALTER TABLE TblCashMove ADD COLUMN PaymentMethodID int;
        ALTER TABLE TblCashMove ADD COLUMN GrandTolal int;
      `);
      const ids = (predicate: string) => db.prepare(sqlite(
        `SELECT invID FROM TblinvServHead h WHERE ${predicate} ORDER BY invID`
      )).all().map(r => r.invID);
      expect(ids(productOnlyInvoiceSql())).toEqual([2,4,8,10]);
      expect(ids(companyInvoicePredicate())).toEqual([1,3,4,5,6,7,9]);
      const branchProductTotals = db.prepare(sqlite(`
        SELECT COUNT(*) AS invoiceCount, SUM(h.GrandTotal) AS total
        FROM TblinvServHead h WHERE h.BranchID = 1 AND ${separatedProductInvoiceSql()}
      `)).get();
      expect(branchProductTotals).toEqual({ invoiceCount: 2, total: 1000 });
      expect(ids(separatedProductInvoiceSql())).toEqual([2,8,10]);
      expect(db.prepare(sqlite(`SELECT SUM(amount) total FROM TblCashMove cm WHERE ${companyCashMovePredicate()}`)).get()?.total).toBe(746);
      expect(db.prepare(sqlite(`SELECT invID FROM TblCashMove cm WHERE ${companyCashMovePredicate()} AND invID >= 21 ORDER BY invID`)).all().map(r => r.invID)).toEqual([23,24]);
      expect(db.prepare('SELECT SUM(amount) total FROM TblCashMove').get()?.total).toBe(946);
      expect(db.prepare('SELECT COUNT(*) count FROM TblinvServHead').get()?.count).toBe(10);
    } finally { db.close(); }
  });
});
