import { createRequire } from 'node:module';
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (path: string) => {
    exec(sql: string): void;
    prepare(sql: string): { get(params?: Record<string, string | number>): Record<string, unknown> | undefined };
    close(): void;
  };
};
import { afterEach, describe, expect, it } from 'vitest';
import { verifiedEmployeeTipSql } from '@/lib/accounting/verifiedEmployeeTipsSql';
import { setCashMoveReversalColumnsCacheForTests } from '@/lib/treasury/liveCashMoveSql';

afterEach(() => setCashMoveReversalColumnsCacheForTests(null));

describe('verified employee tips SQL predicate', () => {
  it('requires positive live credit + exact same employee, amount, date, tenant, and one active link', () => {
    setCashMoveReversalColumnsCacheForTests(true);
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(`
        CREATE TABLE cash (ID INTEGER, invType TEXT, inOut TEXT, GrandTolal INTEGER, EmpID INTEGER,
          BranchID INTEGER, invDate TEXT, IsReversed INTEGER, ReversalOfCashMoveId INTEGER);
        CREATE TABLE category (CatName TEXT, ExpINType TEXT, TenantId TEXT);
        CREATE TABLE TblEmp (EmpID INTEGER, TenantId TEXT);
        CREATE TABLE Location (LegacyBranchId INTEGER, TenantId TEXT);
        CREATE TABLE TblEmpLedgerEntry (CashMoveID INTEGER, EntryReason TEXT, IsVoided INTEGER,
          RefType TEXT, RefID INTEGER, EntryDirection TEXT, EmpID INTEGER, BranchID INTEGER, Amount INTEGER, EntryDate TEXT);
        INSERT INTO category VALUES ('تبس','ايرادات','cut');
        INSERT INTO TblEmp VALUES (2,'cut'),(3,'elsewhere');
        INSERT INTO Location VALUES (1,'cut'),(10,'elsewhere');
        INSERT INTO cash VALUES (9,'ايرادات','in',50,2,1,'2026-12-21',0,NULL);
        INSERT INTO TblEmpLedgerEntry VALUES (9,'tip',0,'TblCashMove',9,'credit',2,1,50,'2026-12-21');
      `);
      // Translate only the SQL Server type/function syntax, then exercise the exact predicates.
      const predicate = verifiedEmployeeTipSql('cm', 'cat')
        .replaceAll('dbo.', '').replaceAll("N'", "'").replaceAll('ISNULL(', 'COALESCE(')
        .replace('CONVERT(date, cm.invDate)', 'date(cm.invDate)');
      const query = db.prepare('SELECT CASE WHEN ' + predicate + ' THEN 1 ELSE 0 END kind FROM cash cm CROSS JOIN category cat');
      const kind = () => Number(query.get()?.kind);
      expect(kind()).toBe(1);
      for (const change of [
        "UPDATE TblEmpLedgerEntry SET RefID = 123",
        "UPDATE TblEmpLedgerEntry SET BranchID = 10",
        "UPDATE TblEmpLedgerEntry SET Amount = 49",
        "UPDATE TblEmpLedgerEntry SET EntryDate = '2026-12-20'",
        "UPDATE TblEmpLedgerEntry SET EntryDirection = 'debit'",
        "UPDATE TblEmpLedgerEntry SET IsVoided = 1",
        "UPDATE TblEmpLedgerEntry SET EmpID = 3",
        "INSERT INTO TblEmpLedgerEntry SELECT * FROM TblEmpLedgerEntry",
        "UPDATE cash SET BranchID = 10",
        "UPDATE cash SET IsReversed = 1",
        "UPDATE cash SET ReversalOfCashMoveId = 8",
        "UPDATE category SET CatName = 'إيراد آخر للمحل'",
        "DELETE FROM TblEmpLedgerEntry",
      ]) {
        db.exec('SAVEPOINT check_fixture;');
        db.exec(change);
        expect(kind()).toBe(0);
        db.exec('ROLLBACK TO check_fixture; RELEASE check_fixture;');
      }
      expect(kind()).toBe(1);
    } finally { db.close(); }
  });
});
