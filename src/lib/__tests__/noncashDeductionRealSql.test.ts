import { describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import genuineSql from 'mssql';

const scope=vi.hoisted(()=>({tenant:'da1bbe10-94ab-42b3-88bf-76dd0905b201',branch:7,actor:1,
  allowed:true,hr:true,currentDate:'2026-12-21',pool:null as import('mssql').ConnectionPool|null}));
vi.mock('@/lib/db',()=>({getPool:async()=>{if(!scope.pool)throw Error('Fixture marker not verified');return scope.pool;},sql:genuineSql}));
vi.mock('@/lib/api-auth',()=>({
  requirePageAccess:async(page:string)=>scope.allowed&&(page!=='/admin/hr'||scope.hr)
    ?{ok:true,userId:scope.actor,tenantId:scope.tenant,activeBranchId:scope.branch}
    :NextResponse.json({error:'denied'},{status:403}),
  isAuthResult:(v:{ok?:boolean})=>v.ok===true,
}));
vi.mock('@/lib/branch/context',()=>({
  requireBranchOperationAccess:async()=>({branchId:scope.branch,userId:scope.actor}),
  isActiveBranchContext:()=>true,
}));
vi.mock('@/lib/branch/businessDay',()=>({getBranchBusinessDate:()=>scope.currentDate}));
vi.mock('@/lib/branch/operationalGates',()=>({branchErrorResponse:()=>null}));
vi.mock('@/lib/treasury/liveCashMoveSql',()=>({liveCashMovePredicate:()=> '1=1'}));

describe.runIf(process.env.NONCASH_DEDUCTION_FIXTURE==='1')('noncash deduction HTTP route against disposable SQL Server',()=>{
  it('creates once, supersedes 20→15 and voids with audit, rejects foreign/closed/legacy and rolls back on failure, never writes cash',async()=>{
    const port=Number(process.env.NONCASH_FIXTURE_PORT),password=process.env.NONCASH_FIXTURE_PASSWORD;
    if(!password||!Number.isInteger(port)||port<1024||port===1433||port===14330)throw Error('Not disposable SQL port');
    if(process.env.DRVO_STAGING_DB_PASSWORD||process.env.DB_PASSWORD||process.env.CLOUD_DB_PASSWORD)throw Error('Ambient database credentials refused');
    const pool=await new genuineSql.ConnectionPool({server:'127.0.0.1',port,user:'sa',password,database:'CasherNoncashDeductionSmoke',
      options:{encrypt:false,trustServerCertificate:true},requestTimeout:15000}).connect();
    try {
      const marker=await pool.request().query("SELECT CASE WHEN DB_NAME()=N'CasherNoncashDeductionSmoke' AND EXISTS(SELECT 1 FROM dbo.CasherRouteFixtureMarker WHERE ID=916) THEN 1 ELSE 0 END AS ok");
      if(marker.recordset[0]?.ok!==1)throw Error('Missing disposable marker');
      scope.pool=pool;vi.stubEnv('EMP_LEDGER_DUAL_WRITE_ENABLED','true');
      vi.stubEnv('TREASURY_DEDUCTION_OFFSET_CAPTURE_ENABLED','true');
      await pool.request().batch(`
        CREATE TABLE dbo.TblEmp(EmpID int primary key,TenantId uniqueidentifier,isActive bit,EmpName nvarchar(100));
        CREATE TABLE dbo.TblBranch(BranchID int primary key,IsActive bit);
        CREATE TABLE dbo.Location(TenantId uniqueidentifier,LegacyBranchId int);
        CREATE TABLE dbo.TblEmpBranchAssignment(ID int primary key,EmpID int,BranchID int,IsActive bit,EffectiveFrom date,EffectiveTo date null);
        CREATE TABLE dbo.TblEmpBranchWorkDayClose(BranchID int,WorkDate date,State nvarchar(20),PRIMARY KEY(BranchID,WorkDate));
        CREATE TABLE dbo.TblCashMove(ID int primary key,Amount decimal(12,2),Direction nvarchar(10),
          invID int null,invDate date null,invTime nvarchar(20) null,invType nvarchar(20) null,inOut nvarchar(10) null,
          ExpINID int null,GrandTolal decimal(12,2) null,Notes nvarchar(500) null,PaymentMethodID int null,ShiftMoveID int null,BranchID int null,EditHistory nvarchar(max) null);
        CREATE TABLE dbo.TblExpINCat(ExpINID int primary key,TenantId uniqueidentifier,CatName nvarchar(200),ExpINType nvarchar(20));
        CREATE TABLE dbo.TblExpCatEmpMap(ID int primary key,EmpID int,ExpINID int,TxnKind nvarchar(20),IsActive bit);
        CREATE TABLE dbo.TblPaymentMethods(PaymentID int primary key,TenantId uniqueidentifier,PaymentMethod nvarchar(20));
        CREATE TABLE dbo.TblShiftMove(ID int primary key,UserID int);
        CREATE TABLE dbo.TblUser(UserID int primary key,UserName nvarchar(100));
        CREATE TABLE dbo.TreasuryMovementRegistry(Id int primary key,TenantId uniqueidentifier,IdempotencyKey nvarchar(256),
          Fingerprint nvarchar(128),Kind nvarchar(32),CashMoveId int,TransferGroupKey nvarchar(256) null,
          OriginalIdempotencyKey nvarchar(256) null,SourceRef nvarchar(256) null);
        CREATE TABLE dbo.TblEmpLedgerEntry(ID int identity primary key,BranchID int,EmpID int,EntryDate date,
          EntryDirection nvarchar(10),EntryReason nvarchar(40),Amount decimal(12,2),PayrollMonth nvarchar(7),
          RefType nvarchar(80),RefID int null,CashMoveID int null,AttendanceID int null,Notes nvarchar(500),
          IsVoided bit,VoidReason nvarchar(500) null,CreatedByUserID int,CreatedAt datetime2,UpdatedAt datetime2 null);
        CREATE INDEX IX_FixtureDeductionRef ON dbo.TblEmpLedgerEntry(RefType,RefID);
        INSERT dbo.TblEmp VALUES(2,'${scope.tenant}',1,N'fixture employee'),(3,'da1bbe10-94ab-42b3-88bf-76dd0905b999',1,N'foreign fixture');
        INSERT dbo.TblBranch VALUES(7,1),(8,1);
        INSERT dbo.Location VALUES('${scope.tenant}',7),('da1bbe10-94ab-42b3-88bf-76dd0905b999',8);
        INSERT dbo.TblEmpBranchAssignment VALUES(1,2,7,1,'2026-01-01',NULL),(2,3,8,1,'2026-01-01',NULL);
        INSERT dbo.TblCashMove(ID,Amount,Direction) VALUES(47302,15,N'out'),(47303,15,N'in');
        INSERT dbo.TblExpINCat VALUES(4,'${scope.tenant}',N'سلف fixture',N'مصروفات'),(5,'${scope.tenant}',N'معادلة',N'ايرادات'),(6,'${scope.tenant}',N'تحويلات أخرى',N'ايرادات');
        INSERT dbo.TblPaymentMethods VALUES(1,'${scope.tenant}',N'كاش');
        INSERT dbo.TblExpCatEmpMap VALUES(1,2,4,N'advance',1);
        UPDATE dbo.TblCashMove SET invID=511546,invDate='2026-12-20',invType=N'مصروفات',inOut=N'out',ExpINID=4,GrandTolal=15,PaymentMethodID=1,BranchID=7 WHERE ID=47302;
        UPDATE dbo.TblCashMove SET invID=2708194,invDate='2026-12-20',invType=N'ايرادات',inOut=N'in',ExpINID=5,GrandTolal=15,PaymentMethodID=1,BranchID=7 WHERE ID=47303;
        INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,CashMoveID,Notes,IsVoided,CreatedByUserID,CreatedAt)
        VALUES(7,2,'2026-12-20',N'debit',N'deduction',20,N'2026-12',N'TblCashMove',47302,47302,N'legacy',0,1,SYSDATETIME()),
              (7,2,'2026-12-20',N'debit',N'advance',15,N'2026-12',N'TblCashMove',47302,47302,N'legacy duplicate',0,1,SYSDATETIME());
      `);
      const {POST,PUT,DELETE,GET}=await import('@/app/api/deductions/route');
      const key=(n:number)=>'da1bbe10-94ab-42b3-88bf-76dd0905b'+String(n).padStart(3,'0');
      const base={employeeId:2,entryDate:'2026-12-20',amount:20,notes:'fixture reason'};
      const req=(method:string,n:number,body:Record<string,unknown>)=>new NextRequest('http://localhost/api/deductions',{
        method,headers:{'content-type':'application/json','idempotency-key':key(n)},body:JSON.stringify(body),
      });
      async function counts() {
        return (await pool.request().query(`SELECT
          (SELECT COUNT(*) FROM dbo.TblCashMove) AS cash,
          (SELECT SUM(Amount) FROM dbo.TblCashMove) AS cashGross,
          (SELECT SUM(Amount) FROM dbo.TblEmpLedgerEntry WHERE CashMoveID=47302 AND IsVoided=0) AS legacyDebit,
          (SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry WHERE CashMoveID IS NULL) AS history,
          (SELECT ISNULL(SUM(Amount),0) FROM dbo.TblEmpLedgerEntry WHERE CashMoveID IS NULL AND IsVoided=0) AS currentDebit`)).recordset[0];
      }
      const empty={cash:2,cashGross:30,legacyDebit:35,history:0,currentDebit:0};
      scope.allowed=false;expect((await POST(req('POST',1,base))).status).toBe(403);scope.allowed=true;
      expect((await POST(req('POST',1,{...base,paymentMethodId:3}))).status).toBe(400);
      expect((await POST(req('POST',1,{...base,employeeId:3}))).status).toBe(403);
      expect((await POST(req('POST',1,{...base,entryDate:'2026-11-20'}))).status).toBe(409);
      await pool.request().query("INSERT dbo.TblEmpBranchWorkDayClose VALUES(7,'2026-12-19',N'CLOSED')");
      expect((await POST(req('POST',1,{...base,entryDate:'2026-12-19'}))).status).toBe(409);
      expect(await counts()).toEqual(empty);
      const pair=await Promise.all([POST(req('POST',2,base)),POST(req('POST',2,base))]);
      expect(pair.map(r=>r.status).sort()).toEqual([200,201]);
      const ids=await Promise.all(pair.map(r=>r.json()));
      expect(ids[0].ledgerEntryId).toBe(ids[1].ledgerEntryId);
      expect(ids[0].cashMoveId).toBeNull();
      const originalId=ids[0].ledgerEntryId;
      expect((await POST(req('POST',2,{...base,amount:21}))).status).toBe(409);
      expect(await counts()).toEqual({...empty,history:1,currentDebit:20});
      const list=await GET(new NextRequest('http://localhost/api/deductions?dateFrom=2026-12-20&dateTo=2026-12-20'));
      expect(list.status).toBe(200);
      const rows=await list.json();
      expect(rows).toEqual(expect.arrayContaining([
        expect.objectContaining({source:'noncash',ID:originalId,GrandTolal:20,PaymentMethod:null,EmpID:2}),
        expect.objectContaining({source:'legacy',ID:47302,invID:511546,GrandTolal:15,PaymentMethod:'كاش',EmpID:2}),
      ]));
      const edited={...base,amount:15,originalId,expectedAmount:20,notes:'corrected fixture reason'};
      scope.hr=false;expect((await PUT(req('PUT',3,edited))).status).toBe(403);scope.hr=true;
      expect((await PUT(req('PUT',3,{...edited,originalId:1}))).status).toBe(409);
      expect((await PUT(req('PUT',3,{...edited,expectedAmount:19}))).status).toBe(409);
      // Fail after voiding the old row but before commit; both actions must roll back.
      await pool.request().query("EXEC(N'CREATE TRIGGER dbo.NonCashFixtureFail ON dbo.TblEmpLedgerEntry AFTER INSERT AS THROW 51092, ''fixture failure'', 1;')");
      const log=vi.spyOn(console,'error').mockImplementation(()=>{});
      expect((await PUT(req('PUT',3,edited))).status).toBe(500);
      expect(log.mock.calls.flat().join(' ')).toContain('fixture failure');log.mockRestore();
      expect(await counts()).toEqual({...empty,history:1,currentDebit:20});
      await pool.request().query('DROP TRIGGER dbo.NonCashFixtureFail;');
      const correction=await PUT(req('PUT',3,edited));expect(correction.status).toBe(201);
      const replacement=(await correction.json()).ledgerEntryId;
      const replay=await PUT(req('PUT',3,edited));expect(replay.status).toBe(200);
      expect((await replay.json()).ledgerEntryId).toBe(replacement);
      expect((await PUT(req('PUT',3,{...edited,amount:16}))).status).toBe(409);
      expect((await PUT(req('PUT',4,edited))).status).toBe(409);
      expect(await counts()).toEqual({...empty,history:2,currentDebit:15});
      const history=(await pool.request().query("SELECT ID,RefID,Amount,EntryReason,IsVoided,CreatedByUserID,VoidReason,PayrollMonth FROM dbo.TblEmpLedgerEntry WHERE CashMoveID IS NULL ORDER BY ID")).recordset;
      expect(history[0]).toMatchObject({ID:originalId,Amount:20,IsVoided:true,CreatedByUserID:1,PayrollMonth:'2026-12'});
      expect(history[0].VoidReason).toContain('edit:actor=1:corrected fixture reason');
      expect(history[1]).toMatchObject({ID:replacement,RefID:originalId,Amount:15,EntryReason:'deduction',IsVoided:false,PayrollMonth:'2026-12'});
      const voidBody={...edited,originalId:replacement,expectedAmount:15,notes:'fixture void reason'};
      expect((await DELETE(req('DELETE',5,voidBody))).status).toBe(200);
      expect((await DELETE(req('DELETE',5,voidBody))).status).toBe(200);
      expect((await DELETE(req('DELETE',5,{...voidBody,notes:'changed'}))).status).toBe(409);
      expect((await DELETE(req('DELETE',6,voidBody))).status).toBe(409);
      expect(await counts()).toEqual({...empty,history:2,currentDebit:0});
      expect((await pool.request().query("SELECT VoidReason FROM dbo.TblEmpLedgerEntry WHERE ID="+replacement)).recordset[0].VoidReason).toContain('void:actor=1:fixture void reason');

      // Central write port used by both ordinary and past-date manual income routes.
      const {createIncomeThroughTreasury}=await import('@/apps/treasury/application/createIncome');
      const post=vi.fn(async()=>999);
      const ports={tenantId:scope.tenant,actor:{},calendar:{},moneyMovement:{post}} as unknown as Parameters<typeof createIncomeThroughTreasury>[1];
      const tx=new genuineSql.Transaction(pool);await tx.begin(genuineSql.ISOLATION_LEVEL.SERIALIZABLE);
      const income={locationId:7,amount:15,categoryId:5,paymentMethodId:1,idempotencyKey:'fixture-income',
        historical:{businessDayId:1,businessDate:'2026-12-20',shiftInstanceId:null}};
      try{
        await expect(createIncomeThroughTreasury(tx,ports,income)).rejects.toThrow('مخصص للمراجعة التاريخية');
        expect(post).not.toHaveBeenCalled();
        await expect(createIncomeThroughTreasury(tx,ports,{...income,categoryId:6})).resolves.toMatchObject({cashMoveId:999});
        expect(post).toHaveBeenCalledTimes(1);
      }finally{await tx.rollback();}
      expect(await counts()).toEqual({...empty,history:2,currentDebit:0});
    }finally{scope.pool=null;vi.unstubAllEnvs();await pool.close();}
  },60000);
});
