import { afterEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import sql from 'mssql';
import { resetCashMoveReversalColumnsCache, setCashMoveReversalColumnsCacheForTests } from '../liveCashMoveSql';

const fixtures = vi.hoisted(() => ({ getPool: vi.fn() }));
vi.mock('@/lib/db', async () => ({ getPool: fixtures.getPool, sql: (await import('mssql')).default }));
vi.mock('@/lib/branch', () => ({
  requireActiveBranchContext: async () => ({ branchId: 1, tenantId:'abc00000-0000-4000-8000-000000000001' }),
  isActiveBranchContext: (ctx: { branchId: number }) => ctx.branchId === 1,
}));
import { GET } from '@/app/api/treasury/period-summary/route';

const password = process.env.TREASURY_PERIOD_DISPOSABLE_PASSWORD;
const call = async (dateFrom:string, dateTo:string, extra='') => {
  const response = await GET(new NextRequest(`https://example.test/api/treasury/period-summary?dateFrom=${dateFrom}&dateTo=${dateTo}${extra}`));
  expect(response.status).toBe(200);
  return await response.json();
};
afterEach(resetCashMoveReversalColumnsCache);

it.skipIf(!password)('executes exact report SQL: preserves old history; excludes reversed and reversal rows in daily, details and month-to-date; keeps signed branch and method scope', async () => {
  const pool = await new sql.ConnectionPool({
    server:'127.0.0.1', database:'CasherTreasuryPeriodSmoke',user:'sa',password,
    options:{encrypt:false,trustServerCertificate:true},
  }).connect();
  const tenant='abc00000-0000-4000-8000-000000000001';
  try {
    await pool.request().batch(`
      CREATE TABLE dbo.TblCashMove(ID int PRIMARY KEY, BranchID int, invDate date, PaymentMethodID int,
        inOut nvarchar(3), GrandTolal decimal(18,2), invType nvarchar(20), invID int,
        ExpINID int NULL, IsEmployeePayrollIncome bit NULL, EmpID int NULL, ShiftMoveID int NULL,
        IsReversed bit NULL, ReversalOfCashMoveId int NULL);
      CREATE TABLE dbo.TblShiftMove(ID int PRIMARY KEY, BranchID int, UserID int NULL);
      CREATE TABLE dbo.TblPaymentMethods(PaymentID int PRIMARY KEY, PaymentMethod nvarchar(100));
      CREATE TABLE dbo.TblExpINCat(ExpINID int PRIMARY KEY, CatName nvarchar(100), TenantId uniqueidentifier);
      CREATE TABLE dbo.TblExpCatEmpMap(ID int PRIMARY KEY, TxnKind nvarchar(100), EmpID int, ExpINID int, IsActive bit);
      CREATE TABLE dbo.TblEmp(EmpID int PRIMARY KEY, EmpName nvarchar(100), TenantId uniqueidentifier);
      CREATE TABLE dbo.TblinvServHead(invID int, invType nvarchar(20), BranchID int);
      CREATE TABLE dbo.TblinvServDetail(ID int, invID int, invType nvarchar(20), ProID int, ProType nvarchar(20), EmpID int,
        SValue decimal(18,2), DisVal decimal(18,2), Qty decimal(18,2), SPrice decimal(18,2));
      CREATE TABLE dbo.TblPro(ProID int PRIMARY KEY, ProName nvarchar(100), ProType nvarchar(20), TenantId uniqueidentifier);
      CREATE TABLE dbo.TblNewDay(NewDay date, Status bit, BranchID int);
      CREATE TABLE dbo.TblUser(UserID int PRIMARY KEY, UserName nvarchar(100));
      CREATE TABLE dbo.TenantMembership(LegacyUserId int, TenantId uniqueidentifier);
      CREATE TABLE dbo.Tenant(TenantId uniqueidentifier PRIMARY KEY, Status nvarchar(20));
      CREATE TABLE dbo.Location(LocationId uniqueidentifier, TenantId uniqueidentifier, LegacyBranchId int, BranchCode nvarchar(30), Timezone nvarchar(30), Status nvarchar(20));
      INSERT dbo.Tenant VALUES('${tenant}',N'active'),('abc00000-0000-4000-8000-000000000002',N'active');
      INSERT dbo.Location VALUES(NEWID(),'${tenant}',1,N'FixtureOne',N'Africa/Cairo',N'active'),(NEWID(),'abc00000-0000-4000-8000-000000000002',3,N'FixtureOther',N'Africa/Cairo',N'active');
      INSERT dbo.TblShiftMove VALUES(1,1,7),(3,3,7);
      INSERT dbo.TblPaymentMethods VALUES(1,N'Cash'),(2,N'Card');
      INSERT dbo.TblExpINCat VALUES(1,N'Synthetic credit','${tenant}'),(2,N'Synthetic expense','${tenant}'),(3,N'تحويل بين طرق الدفع','${tenant}');
      INSERT dbo.TblUser VALUES(7,N'Synthetic operator');
      INSERT dbo.TenantMembership VALUES(7,'${tenant}');
      INSERT dbo.TblNewDay VALUES('20261130',0,1),('20261201',0,1),('20261202',0,1);
      INSERT dbo.TblPro VALUES(11,N'Voided fixture service',N'serv','${tenant}'),(12,N'Disposable replacement service',N'serv','${tenant}'),(13,N'Disposable product',N'pro','${tenant}');
      INSERT dbo.TblinvServHead VALUES(100,N'مبيعات',1),(101,N'مبيعات',1),(102,N'مبيعات',1);
      INSERT dbo.TblinvServDetail VALUES
        (1,100,N'مبيعات',11,N'serv',NULL,200,0,1,200),
        (2,101,N'مبيعات',12,N'serv',NULL,150,0,1,150),
        (3,102,N'مبيعات',13,N'pro',NULL,60,0,1,60);
      INSERT dbo.TblCashMove VALUES
       (1,1,'20261130',1,N'in',100,N'ايرادات',NULL,1,0,NULL,1,1,NULL),
       (2,1,'20261130',2,N'in',40,N'ايرادات',NULL,1,0,NULL,1,0,NULL),
       (3,1,'20261201',1,N'in',200,N'مبيعات',100,NULL,0,NULL,1,1,NULL),
       (4,1,'20261201',1,N'in',-200,N'مبيعات',100,NULL,0,NULL,1,0,3),
       (5,1,'20261201',2,N'in',150,N'مبيعات',101,NULL,0,NULL,1,0,NULL),
       (6,1,'20261201',1,N'in',60,N'مبيعات',102,NULL,0,NULL,1,0,NULL),
       (7,1,'20261201',1,N'out',35,N'مصروفات',NULL,2,0,NULL,1,0,NULL),
       (8,1,'20261201',1,N'out',20,N'مصروفات',NULL,3,0,NULL,1,0,NULL),
       (9,1,'20261201',2,N'in',20,N'ايرادات',NULL,3,0,NULL,1,0,NULL),
       (10,1,'20261201',1,N'in',-5,N'ايرادات',NULL,1,0,NULL,1,0,NULL),
       (11,1,'20261201',1,N'in',10,N'ايرادات',NULL,1,0,NULL,NULL,0,NULL),
       (12,3,'20261201',1,N'in',1000,N'ايرادات',NULL,1,0,NULL,3,0,NULL),
       (13,1,'20261201',1,N'in',999,N'ايرادات',NULL,1,0,NULL,3,0,NULL),
       (14,1,'20261202',1,N'in',-100,N'ايرادات',NULL,1,0,NULL,1,0,1),
       (15,1,'20261202',2,N'out',12.34,N'مصروفات',NULL,2,0,NULL,1,0,NULL);
    `);
    const seen: string[] = [];
    fixtures.getPool.mockResolvedValue({request: () => {
      const req = pool.request();
      return { input(name:string,type:any,value:any) { req.input(name,type,value); return this; }, query(query:string) { seen.push(query); return req.query(query); } };
    }});
    setCashMoveReversalColumnsCacheForTests(true);
    const tz=process.env.TZ;
    const lastHistoricLocalKey=new Date('2026-11-30T00:00:00').toISOString().slice(0,10);
    if(tz==='Africa/Cairo')expect(lastHistoricLocalKey).toBe('2026-11-29');
    if(tz==='UTC')expect(lastHistoricLocalKey).toBe('2026-11-30');
    const historicMtd=lastHistoricLocalKey==='2026-11-30'?140:0;
    const mixed = await call('2026-11-30','2026-12-02');
    expect(mixed.days).toMatchObject([
      {date:'2026-11-30',totalIncome:140,totalExpense:0,transactionsCount:2,paymentTotals:{'1':100,'2':40},monthToDateIncome:historicMtd},
      {date:'2026-12-01',totalIncome:235,totalExpense:55,transactionsCount:7,paymentTotals:{'1':10,'2':170},monthToDateIncome:235},
      {date:'2026-12-02',totalIncome:0,totalExpense:12.34,transactionsCount:1,paymentTotals:{'1':0,'2':-12.34},monthToDateIncome:235},
    ]);
    expect(mixed.summary.totalIncome).toBe(375);
    expect(mixed.summary.totalExpense).toBeCloseTo(67.34,2);
    expect(mixed.summary.netTotal).toBeCloseTo(307.66,2);
    expect(mixed.summary.transactionsCount).toBe(10);
    expect(mixed.days[2].monthToDateNetTotal).toBeCloseTo(167.66,2);
    const details=JSON.stringify(mixed.summary.incomeBreakdown);
    expect(details).toContain('Disposable replacement service');
    expect(details).toContain('Disposable product');
    expect(details).not.toContain('Voided fixture service');
    const selected=await call('2026-12-02','2026-12-02');
    expect(selected.summary.totalIncome).toBe(0);
    expect(selected.days[0].monthToDateNetTotal).toBeCloseTo(167.66,2);
    const byUser=await call('2026-12-01','2026-12-01','&userId=7');
    expect(byUser.summary.transactionsCount).toBe(6);
    expect(byUser.summary.totalIncome).toBe(225);
    expect(seen.filter(q=>q.includes('COUNT(cm.ID) AS TxCount')).every(q=>q.split('cm.invDate < @livePeriodFrom').length===3)).toBe(true);
    expect(seen.filter(q=>q.includes('AS Outflow') && !q.includes('AS TxCount')).every(q=>q.includes('cm.invDate < @livePeriodFrom'))).toBe(true);
    const historic=await call('2026-11-30','2026-11-30');
    expect(historic.summary.totalIncome).toBe(140);
    expect(historic.summary.transactionsCount).toBe(2);
    expect(historic.days[0].monthToDateIncome).toBe(historicMtd);
    expect(mixed.days[2].monthToDateIncome).toBeCloseTo(235,2);
    expect(mixed.days[2].monthToDateExpense).toBeCloseTo(67.34,2);
    const bad=await GET(new NextRequest('https://example.test/api/treasury/period-summary?dateFrom=2026-02-30&dateTo=2026-12-02'));
    expect(bad.status).toBe(400);
    await pool.request().batch("INSERT dbo.Location VALUES(NEWID(),'abc00000-0000-4000-8000-000000000002',1,N'FixtureDuplicate',N'Africa/Cairo',N'active');");
    const beforeDuplicate=seen.length;
    const ambiguous=await GET(new NextRequest('https://example.test/api/treasury/period-summary?dateFrom=2026-12-01&dateTo=2026-12-02'));
    expect(ambiguous.status).toBe(403);
    expect(await ambiguous.json()).not.toHaveProperty('summary');
    expect(seen.slice(beforeDuplicate).some(q=>q.includes('dbo.TblCashMove'))).toBe(false);
    await pool.request().batch("DELETE dbo.Location WHERE BranchCode=N'FixtureDuplicate';");
    setCashMoveReversalColumnsCacheForTests(false);
    await pool.request().batch('ALTER TABLE dbo.TblCashMove DROP COLUMN IsReversed, ReversalOfCashMoveId;');
    const legacy = await call('2026-12-01','2026-12-02');
    expect(legacy.summary.transactionsCount).toBe(11);
    expect(legacy.summary.totalIncome).toBe(135);
    expect(legacy.summary.totalExpense).toBeCloseTo(67.34,2);
  } finally { await pool.close(); }
}, 30000);
