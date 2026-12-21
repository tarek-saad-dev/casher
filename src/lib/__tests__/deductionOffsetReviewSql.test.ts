import { createRequire } from 'node:module';
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (path: string) => {
    exec(sql: string): void;
    prepare(sql: string): { get(params?: Record<string, string | number>): Record<string, unknown> | undefined };
    close(): void;
  };
};
import { afterEach, describe, expect, it } from 'vitest';
import { deductionOffsetReviewSql } from '@/lib/treasury/deductionOffsetReviewSql';
import { setCashMoveReversalColumnsCacheForTests } from '@/lib/treasury/liveCashMoveSql';

afterEach(() => setCashMoveReversalColumnsCacheForTests(null));

describe('deduction offset review counts', () => {
  it('keeps even one-to-one candidates in review and exposes collisions without guessing links', () => {
    setCashMoveReversalColumnsCacheForTests(true);
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(`
        CREATE TABLE TblCashMove (ID INTEGER, BranchID INTEGER, invDate TEXT, invTime TEXT, BusinessDayID INTEGER,
          ShiftMoveID INTEGER, PaymentMethodID INTEGER, GrandTolal INTEGER, invType TEXT, inOut TEXT, ExpINID INTEGER,
          IsReversed INTEGER DEFAULT 0, ReversalOfCashMoveId INTEGER);
        CREATE TABLE TblShiftMove (ID INTEGER);
        CREATE TABLE TblExpINCat (ExpINID INTEGER, TenantId TEXT, CatName TEXT, ExpINType TEXT);
        CREATE TABLE TblExpCatEmpMap (ExpINID INTEGER, EmpID INTEGER, IsActive INTEGER, TxnKind TEXT);
        CREATE TABLE TblEmp (EmpID INTEGER, TenantId TEXT);
        CREATE TABLE TblEmpLedgerEntry (EmpID INTEGER, CashMoveID INTEGER, BranchID INTEGER, EntryDate TEXT,
          EntryReason TEXT, EntryDirection TEXT, IsVoided INTEGER, RefType TEXT, RefID INTEGER, Amount INTEGER);
        INSERT INTO TblExpINCat VALUES (1,'cut','معادلة','ايرادات'), (2,'cut','سلف','مصروفات'),
          (3,'cut','إيراد آخر للمحل','ايرادات'),(4,'elsewhere','معادلة','ايرادات');
        INSERT INTO TblExpCatEmpMap VALUES (2,1,1,'advance');
        INSERT INTO TblEmp VALUES (1,'cut');
        INSERT INTO TblCashMove (ID,BranchID,invDate,invTime,BusinessDayID,ShiftMoveID,PaymentMethodID,GrandTolal,invType,inOut,ExpINID) VALUES
          (1,1,'2026-12-21','08:10',1,1,1,50,'مصروفات','out',2),
          (2,1,'2026-12-21','08:10',1,1,1,50,'ايرادات','in',1),
          (3,1,'2026-12-21','08:30',1,1,1,100,'مصروفات','out',2),
          (4,1,'2026-12-21','08:30',1,1,1,100,'ايرادات','in',1),
          (5,1,'2026-12-21','08:30',1,1,1,100,'ايرادات','in',1),
          (6,1,'2026-12-21','08:10',1,1,2,50,'ايرادات','in',1),
          (7,2,'2026-12-21','08:10',1,1,1,50,'ايرادات','in',1),
          (8,1,'2026-12-21','08:10',1,1,1,50,'ايرادات','in',3),
          (9,1,'2026-12-21','08:10',1,1,1,50,'ايرادات','in',4);
        INSERT INTO TblEmpLedgerEntry VALUES
          (1,1,1,'2026-12-21','advance','debit',0,'TblCashMove',1,50),
          (1,3,1,'2026-12-21','advance','debit',0,'TblCashMove',3,100);
      `);
      const query = deductionOffsetReviewSql('cm.BranchID = @branchId')
        .replaceAll('dbo.', '').replaceAll("N'", "'").replaceAll('ISNULL(', 'COALESCE(')
        .replace('CONVERT(date, outgoing.invDate)', 'date(outgoing.invDate)');
      expect(db.prepare(query).get({ branchId: 1, tenantId: 'cut' })).toMatchObject({
        reviewCount: 4, reviewAmount: 300, uniqueCandidateCount: 1, ambiguousCount: 2, withoutCandidateCount: 1,
      });
    } finally { db.close(); }
  });
});
