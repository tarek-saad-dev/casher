import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { dailySaleProductTypeSql, operationalSettlementSql } from '@/lib/treasury/dailyIncomeSql';

// Execute the same expressions locally with only syntax/function substitutions.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (path: string) => {
    exec(sql: string): void;
    prepare(sql: string): { all(): Array<Record<string, unknown>> };
    function(name: string, implementation: (input: unknown) => bigint | null): void;
    close(): void;
  };
};
const portable = (source: string) => source.replaceAll('dbo.', '')
  .replace(/\bN'/g, "'").replace(/\bISNULL\(/g, 'IFNULL(').replaceAll('TRY_CONVERT(int, ', 'tryInt(');

describe('daily treasury classification expressions', () => {
  it('gives historical detail types precedence and product-category fallback precedence over catalog service', () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(`
        CREATE TABLE detail(id int, ProType text);
        CREATE TABLE product(id int, ProType text);
        CREATE TABLE category(id int, CatType text);
        INSERT INTO detail VALUES(1,''),(2,' serv '),(3,''),(4,NULL);
        INSERT INTO product VALUES(1,'serv'),(2,'pro'),(3,'product'),(4,NULL);
        INSERT INTO category VALUES(1,'pro'),(2,'pro'),(3,'service'),(4,NULL);
      `);
      const result = db.prepare(`SELECT ${portable(dailySaleProductTypeSql())} kind
        FROM detail d JOIN product p ON p.id=d.id JOIN category cat ON cat.id=d.id ORDER BY d.id`).all();
      expect(result.map(row => row.kind)).toEqual(['pro', 'serv', 'product', null]);
    } finally { db.close(); }
  });

  it('accepts only the exact incoming split reversal, with configured category and clearing method', () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.function('tryInt', (input: unknown) => {
        const value = String(input ?? '');
        return /^\d+$/.test(value) && Number(value) <= 2147483647 ? BigInt(value) : null;
      });
      db.exec(`
        CREATE TABLE TblSettingValues(Name text, Value int);
        INSERT INTO TblSettingValues VALUES('SplitIncomeCatID',11),('SplitClearingMethodID',22);
        CREATE TABLE cash(id int, invType text,inOut text,ExpINID int,PaymentMethodID int,Notes text);
        INSERT INTO cash VALUES
          (1,'ايرادات','in',11,22,'إلغاء فاتورة 17 - عكس تسوية الدفع المختلط'),
          (2,'ايرادات','out',11,22,'إلغاء فاتورة 17 - عكس تسوية الدفع المختلط'),
          (3,'ايرادات','in',44,22,'إلغاء فاتورة 17 - عكس تسوية الدفع المختلط'),
          (4,'ايرادات','in',11,33,'إلغاء فاتورة 17 - عكس تسوية الدفع المختلط'),
          (5,'ايرادات','in',11,22,'إلغاء فاتورة 17 - عكس تسوية الدفع المختلط - تعليق'),
          (6,'ايرادات','in',11,22,'إلغاء فاتورة س17 - عكس تسوية الدفع المختلط'),
          (7,'ايرادات','in',11,22,'إلغاء فاتورة 017 - عكس تسوية الدفع المختلط');
      `);
      const result = db.prepare(`SELECT ${portable(operationalSettlementSql())} settlement
        FROM cash cm CROSS JOIN (SELECT 'تحويل' AS CatName) cat ORDER BY cm.id`).all();
      expect(result.map(row => row.settlement)).toEqual([1,0,0,0,0,0,0]);
    } finally { db.close(); }
  });
});
