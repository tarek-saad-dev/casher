import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mssql from 'mssql';
import { NextRequest } from 'next/server';

const scope = vi.hoisted(() => ({
  tenantId:'20000000-0000-4000-8000-000000000001', branchId:7, dayId:70,
  shiftId:700, userId:1, date:'2026-12-25', pool:null as import('mssql').ConnectionPool|null,
}));

vi.mock('@/lib/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/db')>();
  return {...actual, getPool: async()=> {
    if (!scope.pool) throw Error('Fixture marker not verified');
    return scope.pool;
  }};
});
vi.mock('@/lib/session', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/session')>(),
  getSession:async()=>({TenantId:scope.tenantId,UserID:scope.userId,ActiveBranchID:scope.branchId}),
}));
vi.mock('@/lib/bookingSchedulingComposition',async (importOriginal)=>({
  ...await importOriginal<typeof import('@/lib/bookingSchedulingComposition')>(),
  buildStaffActorContext:async()=>({tenantId:scope.tenantId, actorType:'staff',userId:scope.userId}),
}));
vi.mock('@/lib/branch/operationalGates',async (importOriginal)=>({
  ...await importOriginal<typeof import('@/lib/branch/operationalGates')>(),
  resolveBranchDayAndShiftForWrite:async()=>({
    ok:true,branch:{branchId:scope.branchId},day:{id:scope.dayId,branchId:scope.branchId,newDay:scope.date},
    shift:{id:scope.shiftId,branchId:scope.branchId,businessDayId:scope.dayId},
  }),
}));
vi.mock('@/lib/treasuryComposition',async ()=>{
  const {createLegacyMoneyMovementAdapter}=await import('@/apps/treasury/internal/legacyMoneyMovementAdapter');
  return { buildTreasuryWritePorts: async()=>({
    tenantId:scope.tenantId,actor:{tenantId:scope.tenantId,actorType:'staff',userId:scope.userId},
    calendar:{resolveFinancialWriteContext:async()=>({scope:'SHIFT',businessDayId:scope.dayId,businessDate:scope.date,shiftInstanceId:scope.shiftId})},
    moneyMovement:createLegacyMoneyMovementAdapter(),
  })};
});

const enabled = process.env.INCOME_RECEIPT_FIXTURE==='1';
const dbName = 'CasherIncomeReceiptSmoke';
const password = process.env.INCOME_RECEIPT_PASSWORD;
let pool:mssql.ConnectionPool;

describe.skipIf(!enabled)('income POST, actual treasury registry and isolated SQL',()=>{
  beforeAll(async()=>{
    if(!password?.startsWith('QaA!')||password.length!==52)throw Error('Missing isolated fixture password');
    pool=await new mssql.ConnectionPool({server:'127.0.0.1',port:1433,user:'sa',password,database:dbName,
      options:{encrypt:false,trustServerCertificate:true},requestTimeout:15000,connectionTimeout:10000}).connect();
    const marker=await pool.request().query('SELECT DB_NAME() AS db, ID FROM dbo.CasherFixtureMarker');
    if(marker.recordset.length!==1||marker.recordset[0].db!==dbName||marker.recordset[0].ID!==839)throw Error('Fixture verification failed');
    scope.pool=pool;
    const {setCashMoveReversalColumnsCacheForTests}=await import('@/lib/treasury/liveCashMoveSql');
    setCashMoveReversalColumnsCacheForTests(true);
    await pool.request().batch(`
      CREATE TABLE dbo.TblExpINCat(ExpINID int IDENTITY PRIMARY KEY,TenantId uniqueidentifier,CatName nvarchar(200),ExpINType nvarchar(50),IsActive bit DEFAULT 1);
      CREATE TABLE dbo.TblExpCatEmpMap(ID int IDENTITY PRIMARY KEY,ExpINID int,EmpID int,TxnKind nvarchar(20),IsActive bit);
      CREATE TABLE dbo.TblEmp(EmpID int PRIMARY KEY,TenantId uniqueidentifier);
      CREATE TABLE dbo.Location(TenantId uniqueidentifier,LegacyBranchId int);
      CREATE TABLE dbo.TblPaymentMethods(PaymentID int PRIMARY KEY,TenantId uniqueidentifier,PaymentMethod nvarchar(50));
      CREATE TABLE dbo.TblNewDay(ID int PRIMARY KEY,NewDay date);
      CREATE TABLE dbo.TblCashMove(ID int IDENTITY PRIMARY KEY,invID int,invType nvarchar(20),invDate date,invTime nvarchar(50),ClientID int NULL,EmpID int NULL,
        ExpINID int,GrandTolal decimal(10,2),inOut nvarchar(5),Notes nvarchar(max),ShiftMoveID int,PaymentMethodID int,BranchID int,BusinessDayID int,
        ReversalOfCashMoveId int NULL,IsReversed bit DEFAULT 0);
      CREATE TABLE dbo.TreasuryMovementRegistry(Id int IDENTITY PRIMARY KEY,TenantId uniqueidentifier,IdempotencyKey nvarchar(256),Fingerprint nvarchar(128),
        Kind nvarchar(32),CashMoveId int,TransferGroupKey nvarchar(256) NULL,OriginalIdempotencyKey nvarchar(256) NULL,SourceRef nvarchar(256) NULL,
        CONSTRAINT UQ_FixtureTreasuryKey UNIQUE(TenantId,IdempotencyKey));
      CREATE TABLE dbo.PlatformOutbox(Id int IDENTITY PRIMARY KEY,TenantId uniqueidentifier,AggregateType nvarchar(64),AggregateId nvarchar(128),
        EventType nvarchar(128),Payload nvarchar(max),IdempotencyKey nvarchar(256),CorrelationId nvarchar(128),OccurredAt datetime2,Status nvarchar(20),Attempts int);
      INSERT dbo.TblExpINCat(TenantId,CatName,ExpINType,IsActive) VALUES ('${scope.tenantId}',N'إيراد آخر للمحل',N'ايرادات',1);
      INSERT dbo.TblPaymentMethods VALUES(1,'${scope.tenantId}',N'Fixture cash');
      INSERT dbo.TblNewDay VALUES(${scope.dayId},'${scope.date}');
      INSERT dbo.Location VALUES('${scope.tenantId}',${scope.branchId});
    `);
  });
  beforeEach(async()=>{await pool.request().batch('DELETE dbo.PlatformOutbox; DELETE dbo.TreasuryMovementRegistry; DELETE dbo.TblCashMove;');});
  afterAll(async()=>{scope.pool=null;await pool?.close();});

  async function post(key?:string,extra:Record<string,unknown>={}){
    const {POST}=await import('@/app/api/incomes/route');
    const response=await POST(new NextRequest('http://local/api/incomes',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({
      amount:125.25,paymentMethodId:1,storeIncomeKind:'other_business_income',notes:'Synthetic receipt',...(key===undefined?{}:{idempotencyKey:key}),...extra,
    })}));
    return {status:response.status,body:await response.json()};
  }

  async function totals(){
    return (await pool.request().query(`SELECT
      (SELECT COUNT(*) FROM dbo.TblCashMove) AS rows,
      (SELECT COUNT(*) FROM dbo.TblCashMove WHERE IsReversed=0 AND ReversalOfCashMoveId IS NULL) AS live,
      (SELECT ISNULL(SUM(GrandTolal),0) FROM dbo.TblCashMove) AS signed,
      (SELECT COUNT(*) FROM dbo.TreasuryMovementRegistry) AS registry,
      (SELECT COUNT(*) FROM dbo.PlatformOutbox) AS outbox`)).recordset[0];
  }

  it('posts two genuine equal receipts independently; replays a single explicit request exactly',async()=>{
    const first=await post('fixture-income-1'); expect(first.status).toBe(201);
    const second=await post('fixture-income-2'); expect(second.status).toBe(201);
    expect(second.body.ID).not.toBe(first.body.ID);
    const repeat=await post('fixture-income-1');expect(repeat.status).toBe(200);
    expect(repeat.body.ID).toBe(first.body.ID);expect(repeat.body.idempotentReplay).toBe(true);
    expect(await totals()).toEqual({rows:2,live:2,signed:250.50,registry:2,outbox:2});
  });
  it('rejects reuse of the same request identity with a different amount or note',async()=>{
    expect((await post('fixture-income-3')).status).toBe(201);
    expect((await post('fixture-income-3',{amount:125.26})).status).toBe(409);
    expect((await post('fixture-income-3',{notes:'Different receipt'})).status).toBe(409);
    expect(await totals()).toEqual({rows:1,live:1,signed:125.25,registry:1,outbox:1});
  });
  it('accepts a new request after a documented reversal and never reposts the original request',async()=>{
    const original=await post('fixture-income-4');expect(original.status).toBe(201);
    const {reverseTreasuryOwnedMovement}=await import('@/apps/treasury/application/reverseTreasuryMovement');
    const {buildTreasuryWritePorts}=await import('@/lib/treasuryComposition');
    const ports=await buildTreasuryWritePorts({tenantId:scope.tenantId} as never);
    const tx=pool.transaction();await tx.begin();
    try{
      await reverseTreasuryOwnedMovement(tx,ports,{cashMoveId:original.body.ID,idempotencyKey:'fixture-reverse-income-4',reason:'delete',cleanupLedger:false});
      await tx.commit();
    }catch(e){await tx.rollback();throw e;}
    expect(await totals()).toEqual({rows:2,live:0,signed:0,registry:2,outbox:2});
    const fresh=await post('fixture-income-5');expect(fresh.status).toBe(201);expect(fresh.body.ID).not.toBe(original.body.ID);
    const retry=await post('fixture-income-4');expect([200,409]).toContain(retry.status);
    expect(await totals()).toEqual({rows:3,live:1,signed:125.25,registry:3,outbox:3});
  });
  it('does not silently report an ambiguous equal legacy receipt as a successful replay',async()=>{
    expect((await post()).status).toBe(201);
    expect((await post()).status).toBe(409);
    expect(await totals()).toEqual({rows:1,live:1,signed:125.25,registry:1,outbox:1});
  });
  it('rejects client-supplied shift identity rather than posting to client-controlled scope',async()=>{
    expect((await post('fixture-bad-scope',{shiftMoveId:scope.shiftId})).status).toBe(400);
    expect(await totals()).toEqual({rows:0,live:0,signed:0,registry:0,outbox:0});
  });
});
