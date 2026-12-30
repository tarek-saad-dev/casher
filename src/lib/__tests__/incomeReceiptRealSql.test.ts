import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mssql from 'mssql';
import { NextRequest } from 'next/server';

const scope = vi.hoisted(() => ({
  tenantId:'20000000-0000-4000-8000-000000000001', branchId:7, dayId:70,
  shiftId:700, userId:1, date:'2026-12-25', notifications:0, gateArgs:[] as unknown[], pool:null as import('mssql').ConnectionPool|null,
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
  resolveBranchDayAndShiftForWrite:async(...args:unknown[])=>{
    scope.gateArgs=args;
    return {
      ok:true,branch:{branchId:scope.branchId,tenantId:scope.tenantId},day:{id:scope.dayId,branchId:scope.branchId,newDay:scope.date},
      shift:{id:scope.shiftId,branchId:scope.branchId,businessDayId:scope.dayId},
    };
  },
}));
// External delivery is mocked/recorded, never sent from the SQL fixture.
vi.mock('@/lib/services/employeeAdvanceWhatsAppNotify',()=>({
  maybeScheduleFundingWhatsAppFromIncomeCategory: async()=>{scope.notifications++;return {scheduled:true};},
}));
vi.mock('@/lib/treasuryComposition',async ()=>{
  const {createLegacyMoneyMovementAdapter}=await import('@/apps/treasury/internal/legacyMoneyMovementAdapter');
  return { buildTreasuryWritePorts: async()=>({
    tenantId:scope.tenantId,actor:{tenantId:scope.tenantId,actorType:'staff',userId:scope.userId},
    calendar:{resolveFinancialWriteContext:async()=>({tenantId:scope.tenantId,locationId:scope.branchId,scope:'SHIFT',businessDayId:scope.dayId,businessDate:scope.date,shiftInstanceId:scope.shiftId})},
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
      CREATE TABLE dbo.TblEmp(EmpID int PRIMARY KEY,TenantId uniqueidentifier,EmpName nvarchar(100),isActive bit);
      CREATE TABLE dbo.Location(TenantId uniqueidentifier,LegacyBranchId int);
      CREATE TABLE dbo.TblPaymentMethods(PaymentID int PRIMARY KEY,TenantId uniqueidentifier,PaymentMethod nvarchar(50));
      CREATE TABLE dbo.TblSettingValues(Name nvarchar(50),Value decimal(10,2));
      CREATE TABLE dbo.TblNewDay(ID int PRIMARY KEY,NewDay date);
      CREATE TABLE dbo.TblCashMove(ID int IDENTITY PRIMARY KEY,invID int,invType nvarchar(20),invDate date,invTime nvarchar(50),ClientID int NULL,EmpID int NULL,
        ExpINID int,GrandTolal decimal(10,2),inOut nvarchar(5),Notes nvarchar(max),ShiftMoveID int,PaymentMethodID int,BranchID int,BusinessDayID int,
        ReversalOfCashMoveId int NULL,IsReversed bit DEFAULT 0,IsEmployeePayrollIncome bit DEFAULT 0);
      CREATE TABLE dbo.TblEmpLedgerEntry(ID int IDENTITY PRIMARY KEY, BranchID int, EmpID int, EntryDate date, EntryDirection nvarchar(20),EntryReason nvarchar(40),Amount decimal(12,2),PayrollMonth nvarchar(7),RefType nvarchar(80),RefID int,CashMoveID int,AttendanceID int NULL,Notes nvarchar(500),IsVoided bit,VoidReason nvarchar(500),CreatedByUserID int,CreatedAt datetime2,UpdatedAt datetime2 NULL);
      CREATE TABLE dbo.TreasuryMovementRegistry(Id int IDENTITY PRIMARY KEY,TenantId uniqueidentifier,IdempotencyKey nvarchar(256),Fingerprint nvarchar(128),
        Kind nvarchar(32),CashMoveId int,TransferGroupKey nvarchar(256) NULL,OriginalIdempotencyKey nvarchar(256) NULL,SourceRef nvarchar(256) NULL,
        CONSTRAINT UQ_FixtureTreasuryKey UNIQUE(TenantId,IdempotencyKey));
      CREATE TABLE dbo.PlatformOutbox(Id int IDENTITY PRIMARY KEY,TenantId uniqueidentifier,AggregateType nvarchar(64),AggregateId nvarchar(128),
        EventType nvarchar(128),Payload nvarchar(max),IdempotencyKey nvarchar(256),CorrelationId nvarchar(128),OccurredAt datetime2,Status nvarchar(20),Attempts int);
      INSERT dbo.TblExpINCat(TenantId,CatName,ExpINType,IsActive) VALUES ('${scope.tenantId}',N'إيراد آخر للمحل',N'ايرادات',1);
      INSERT dbo.TblExpINCat(TenantId,CatName,ExpINType,IsActive) VALUES ('${scope.tenantId}',N'تمويل موظف fixture',N'ايرادات',1),('${scope.tenantId}',N'Fixture expense',N'مصروفات',1);
      INSERT dbo.TblEmp VALUES(1,'${scope.tenantId}',N'Fixture one',1),(2,'${scope.tenantId}',N'Fixture two',1);
      INSERT dbo.TblExpCatEmpMap(ExpINID,EmpID,TxnKind,IsActive) VALUES(2,1,N'revenue',1);
      INSERT dbo.TblPaymentMethods VALUES(1,'${scope.tenantId}',N'Fixture cash'),(2,'${scope.tenantId}',N'دفع متعدد - حساب تسوية'),(3,'20000000-0000-4000-8000-000000000002',N'Foreign method');
      INSERT dbo.TblSettingValues VALUES (N'SplitClearingMethodID',2),(N'SplitExpenseCatID',3),(N'SplitIncomeCatID',4);
      INSERT dbo.TblNewDay VALUES(${scope.dayId},'${scope.date}');
      INSERT dbo.Location VALUES('${scope.tenantId}',${scope.branchId});
    `);
  });
  beforeEach(async()=>{scope.notifications=0;vi.stubEnv('EMP_LEDGER_DUAL_WRITE_ENABLED','true');await pool.request().batch('DELETE dbo.TblEmpLedgerEntry; DELETE dbo.PlatformOutbox; DELETE dbo.TreasuryMovementRegistry; DELETE dbo.TblCashMove; UPDATE dbo.TblExpCatEmpMap SET EmpID=1 WHERE ExpINID=2; DELETE dbo.TblExpCatEmpMap WHERE ExpINID=1; UPDATE dbo.TblExpINCat SET IsActive=1; DELETE dbo.TblSettingValues; INSERT dbo.TblSettingValues VALUES (N\'SplitClearingMethodID\',2),(N\'SplitExpenseCatID\',3),(N\'SplitIncomeCatID\',4);');});
  afterAll(async()=>{vi.unstubAllEnvs();scope.pool=null;await pool?.close();});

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
    expect(scope.gateArgs).toEqual([scope.userId,{requireSignedTenantAdmission:true}]);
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
  it.each([
    ['fractional method',{paymentMethodId:1.5}],
    ['fractional category',{storeIncomeKind:undefined,expInId:2.5}],
    ['fractional cents',{amount:125.251}],
    ['expense instead of income category',{storeIncomeKind:undefined,expInId:3}],
    ['configured clearing pseudo method',{paymentMethodId:2}],
    ['foreign payment method',{paymentMethodId:3}],
  ])('rejects %s without recording cash or registry', async(_label,extra)=>{
    expect((await post('fixture-invalid',extra)).status).toBe(400);
    expect(await totals()).toEqual({rows:0,live:0,signed:0,registry:0,outbox:0});
  });

  it.each([
    ['missing clearing setting',"DELETE dbo.TblSettingValues WHERE Name=N'SplitClearingMethodID'"],
    ['ambiguous clearing setting',"INSERT dbo.TblSettingValues VALUES (N'SplitClearingMethodID',1)"],
    ['noninteger clearing setting',"UPDATE dbo.TblSettingValues SET Value=2.5 WHERE Name=N'SplitClearingMethodID'"],
    ['incomplete shared split config',"DELETE dbo.TblSettingValues WHERE Name=N'SplitIncomeCatID'"],
  ])('fails closed on %s with actionable configuration error and no mutation',async(_label,change)=>{
    await pool.request().query(change);
    const res=await post('fixture-config-invalid');
    expect(res.status).toBe(409);
    expect(res.body.error).toContain('الإعدادات');
    expect(await totals()).toEqual({rows:0,live:0,signed:0,registry:0,outbox:0});
  });

  it('rejects stale expected scope while letting the server own the posting',async()=>{
    expect((await post('fixture-stale-branch',{expectedBranchId:scope.branchId+1})).status).toBe(409);
    expect((await post('fixture-stale-shift',{expectedShiftMoveId:scope.shiftId+1})).status).toBe(409);
    expect(await totals()).toEqual({rows:0,live:0,signed:0,registry:0,outbox:0});
    expect((await post('fixture-exact-scope',{expectedBranchId:scope.branchId,expectedShiftMoveId:scope.shiftId})).status).toBe(201);
  });

  it('rejects a stale supplied date instead of silently posting on the current open day',async()=>{
    expect((await post('fixture-stale-date',{invDate:'2026-12-24'})).status).toBe(409);
    expect(await totals()).toEqual({rows:0,live:0,signed:0,registry:0,outbox:0});
    expect((await post('fixture-current-date',{invDate:scope.date})).status).toBe(201);
  });

  async function fundingState(id:number){
    const r=await pool.request().input('id',mssql.Int,id).query(`
      SELECT c.EmpID AS cashEmployee,l.EmpID AS ledgerEmployee,l.Amount AS ledgerAmount,
         l.UpdatedAt AS updatedAt,l.ID AS ledgerId
      FROM dbo.TblCashMove c JOIN dbo.TblEmpLedgerEntry l ON l.CashMoveID=c.ID WHERE c.ID=@id;
    `);
    return r.recordset[0];
  }

  it('regular funding replay preserves exact original employee link even after category remapping, and notifies once',async()=>{
    const extra={storeIncomeKind:undefined,expInId:2};
    const first=await post('fixture-regular-funding',extra);expect(first.status).toBe(201);
    const original=await fundingState(first.body.ID);
    expect(original).toMatchObject({cashEmployee:1,ledgerEmployee:1,ledgerAmount:125.25,updatedAt:null});
    expect(scope.notifications).toBe(1);
    await pool.request().query('UPDATE dbo.TblExpCatEmpMap SET EmpID=2 WHERE ExpINID=2');
    const retry=await post('fixture-regular-funding',extra);expect(retry.status).toBe(200);
    expect(retry.body.advanceWhatsApp).toBe(false);
    expect(scope.notifications).toBe(1);
    expect(await fundingState(first.body.ID)).toEqual(original);
    expect(await totals()).toEqual({rows:1,live:1,signed:125.25,registry:1,outbox:1});
  });

  it('does not repair a mismatched prior funding credit implicitly during a replay',async()=>{
    const extra={storeIncomeKind:undefined,expInId:2};
    const first=await post('fixture-mismatched-funding',extra);expect(first.status).toBe(201);
    await pool.request().input('id',mssql.Int,first.body.ID).query('UPDATE dbo.TblEmpLedgerEntry SET Amount=125.24 WHERE CashMoveID=@id');
    expect((await post('fixture-mismatched-funding',extra)).status).toBe(409);
    expect(await fundingState(first.body.ID)).toMatchObject({cashEmployee:1,ledgerEmployee:1,ledgerAmount:125.24});
    expect(scope.notifications).toBe(1);
    expect(await totals()).toEqual({rows:1,live:1,signed:125.25,registry:1,outbox:1});
  });

  it('exact store receipt replay does not reactivate or clear a later category mapping',async()=>{
    const first=await post('fixture-store-replay');expect(first.status).toBe(201);
    await pool.request().batch("UPDATE dbo.TblExpINCat SET IsActive=0 WHERE ExpINID=1; INSERT dbo.TblExpCatEmpMap(ExpINID,EmpID,TxnKind,IsActive) VALUES(1,2,N'revenue',1);");
    expect((await post('fixture-store-replay')).status).toBe(200);
    const row=(await pool.request().query("SELECT c.IsActive AS catActive,m.IsActive AS mapActive FROM dbo.TblExpINCat c JOIN dbo.TblExpCatEmpMap m ON m.ExpINID=c.ExpINID WHERE c.ExpINID=1")).recordset[0];
    expect(row).toEqual({catActive:false,mapActive:true});
    expect(await totals()).toEqual({rows:1,live:1,signed:125.25,registry:1,outbox:1});
  });

  it('rejects client-supplied shift identity rather than posting to client-controlled scope',async()=>{
    expect((await post('fixture-bad-scope',{shiftMoveId:scope.shiftId})).status).toBe(400);
    expect(await totals()).toEqual({rows:0,live:0,signed:0,registry:0,outbox:0});
  });
});
