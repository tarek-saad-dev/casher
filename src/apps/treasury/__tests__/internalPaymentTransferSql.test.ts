import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import { isInternalPaymentTransferSql, unverifiedInternalTransferCandidateSql } from '@/lib/treasury/internalPaymentTransferSql';
import { companyCashMovePredicate } from '@/lib/reports/companyInvoiceScope';
import { aggregateClassifiedCashMoves, buildCashMoveReportClassification } from '@/lib/accounting/financialReportClassification';
import { buildDailyTreasuryIncomeSources, type TreasuryIncomeGroup } from '@/lib/treasury/incomeBreakdown';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (path: string) => {
    exec(sql:string):void; prepare(sql:string):{all():Array<Record<string,unknown>>;get():Record<string,unknown>|undefined}; close():void;
  };
};
const portable = (sql: string) => sql.replaceAll('dbo.', '').replace(/\bN'/g, "'")
  .replace(/\bISNULL\(/g, 'IFNULL(').replace(/CONVERT\(date, '20261201', 112\)/g, "'2026-12-01'")
  .replace(/CAST\((cm|productHead)\.invDate AS date\)/g, '$1.invDate');

it('removes only the confirmed December pair; keeps fees, income, earlier, cross-tenant and ambiguous evidence', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE TblCashMove (ID int, invDate text, BranchID int, BusinessDayID int, ShiftMoveID int,
        PaymentMethodID int, inOut text, invType text, GrandTolal int, invID int, ExpINID int, Notes text);
      CREATE TABLE TreasuryMovementRegistry (Id int, TenantId int, CashMoveId int, TransferGroupKey text,
        SourceRef text, Kind text, IdempotencyKey text);
      CREATE TABLE Location (LegacyBranchId int, TenantId int);
      CREATE TABLE TblExpINCat (ExpINID int, TenantId int, ExpINType text, CatName text);
      CREATE TABLE TblinvServHead (invID int, invType text, invDate text, BranchID int);
      CREATE TABLE TblinvServDetail (invID int, invType text, ProType text, ProID int);
      CREATE TABLE TblPro (ProID int, ProType text, CatID int, TenantId int);
      CREATE TABLE TblCat (CatID int, CatType text, TenantId int);
      CREATE TABLE TblSettingValues (Name text, Value int);
      INSERT INTO Location VALUES(4,1),(9,2);
      INSERT INTO TblExpINCat VALUES
        (1,1,'مصروفات','تحويل بين طرق الدفع'),(2,1,'ايرادات','تحويل بين طرق الدفع'),
        (3,1,'مصروفات','رسوم تحويل بنكي'),(4,1,'ايرادات','إيراد آخر للمحل');
      INSERT INTO TblCashMove VALUES
        (1,'2026-12-01',4,1,5,20,'out','مصروفات',100,5001,1,'confirmed'),
        (2,'2026-12-01',4,1,5,10,'in','ايرادات',100,5002,2,'confirmed'),
        (3,'2026-12-01',4,1,5,20,'out','مصروفات',5,5003,3,'fee'),
        (4,'2026-12-01',4,1,5,10,'in','ايرادات',200,5004,4,'ordinary'),
        (5,'2026-11-30',4,2,5,20,'out','مصروفات',30,5005,1,'earlier'),
        (6,'2026-11-30',4,2,5,10,'in','ايرادات',30,5006,2,'earlier'),
        (7,'2026-12-01',4,1,5,20,'out','مصروفات',17,5007,1,'orphan'),
        (8,'2026-12-01',4,1,5,20,'out','مصروفات',23,5008,1,'different shift'),
        (9,'2026-12-01',4,1,6,10,'in','ايرادات',23,5009,2,'different shift'),
        (10,'2026-12-01',4,1,5,20,'out','مصروفات',80,5010,1,'duplicate group'),
        (11,'2026-12-01',4,1,5,10,'in','ايرادات',80,5011,2,'duplicate group'),
        (12,'2026-12-01',4,1,5,30,'in','ايرادات',80,5012,2,'duplicate group'),
        (13,'2026-12-01',4,1,5,20,'out','مصروفات',60,5013,3,'foreign tenant register'),
        (14,'2026-12-01',4,1,5,10,'in','ايرادات',60,5014,4,'foreign tenant register');
      INSERT INTO TreasuryMovementRegistry
        SELECT ID, CASE WHEN ID IN (13,14) THEN 2 ELSE 1 END, ID,key,key,'transfer_'||inOut,key||':'||inOut
        FROM (SELECT *, CASE WHEN ID IN (1,2) THEN 'treasury.transfer:4:ok'
          WHEN ID IN (5,6) THEN 'treasury.transfer:4:earlier' WHEN ID = 7 THEN 'treasury.transfer:4:orphan'
          WHEN ID IN (8,9) THEN 'treasury.transfer:4:broken-shift'
          WHEN ID IN (10,11,12) THEN 'treasury.transfer:4:duplicate'
          WHEN ID IN (13,14) THEN 'treasury.transfer:4:foreign' END AS key FROM TblCashMove) WHERE key IS NOT NULL;
    `);
    const ids = (where: string) => db.prepare(portable(`SELECT cm.ID AS id FROM TblCashMove cm WHERE ${where} ORDER BY cm.ID`)).all().map(row => row.id);
    expect(ids(isInternalPaymentTransferSql())).toEqual([1,2]);
    expect(ids(companyCashMovePredicate())).toEqual([3,4,5,6,7,8,9,10,11,12,13,14]);
    expect(ids(`NOT ${isInternalPaymentTransferSql()} AND ${unverifiedInternalTransferCandidateSql()}`)).toEqual([7,8,9,10,11,12]);
    expect(db.prepare(portable(`SELECT
      SUM(CASE WHEN PaymentMethodID = 20 THEN -GrandTolal ELSE 0 END) AS source,
      SUM(CASE WHEN PaymentMethodID = 10 THEN GrandTolal ELSE 0 END) AS destination,
      SUM(CASE WHEN inOut = 'in' THEN GrandTolal ELSE -GrandTolal END) AS net
      FROM TblCashMove cm WHERE ${isInternalPaymentTransferSql()}`)).get()).toEqual({ source:-100,destination:100,net:0 });
  } finally { db.close(); }
});

it('keeps gross cash, counts confirmed amount once, and retains an actual categorized fee', () => {
  const bare = { isPayrollDeduction:false, isEmployeePayrollIncome:false, txnKind:null, empIdFromMap:null, empId:null };
  const transfer = { ...bare, categoryName:'بطاقة', amount:100, internalPaymentTransfer:true };
  const fee = { ...bare, categoryName:'رسوم تحويل بنكي', invType:'مصروفات', amount:5, inOut:'out', paymentTransferPolicyActive:true };
  expect(buildCashMoveReportClassification(fee).isProfitExpense).toBe(true);
  expect(buildCashMoveReportClassification({...fee,paymentTransferPolicyActive:false}).isProfitExpense).toBe(false);
  const report = aggregateClassifiedCashMoves([
    {...transfer,invType:'ايرادات',inOut:'in'}, {...transfer,invType:'مصروفات',inOut:'out'},
    fee, {...bare,categoryName:'إيراد آخر للمحل',invType:'ايرادات',inOut:'in',amount:200},
  ]);
  expect(report.classifiedTotals).toMatchObject({internalTransfers:100,cashInTotal:300,cashOutTotal:105,operatingExpense:5,otherBusinessIncome:200,cleanNetProfit:195});
});

it('keeps confirmed incoming transfers in the gross daily card but separate from other settlements', () => {
  const base = { Inflow:100,InvoiceType:'ايرادات',InvoiceId:null,CategoryId:null,CategoryName:null,
    EmployeeId:null,EmployeeName:null,PayrollIncome:null,EmployeeTxnKind:null,UnnamedMoveId:null };
  const rows: TreasuryIncomeGroup[] = [
    {...base,InternalPaymentTransfer:true}, {...base,Inflow:20,OperationalSettlement:true},
  ];
  expect(buildDailyTreasuryIncomeSources(rows, [], 120)?.map(row=>[row.key,row.amount])).toEqual([
    ['internal-payment-transfers',100],['treasury-settlements',20],
  ]);
});
