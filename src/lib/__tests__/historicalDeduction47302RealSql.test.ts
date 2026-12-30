import { describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import { readFileSync } from 'node:fs';
import genuineSql from 'mssql';

const ctx=vi.hoisted(()=>({pool:null as import('mssql').ConnectionPool|null,tenant:'da1bbe10-94ab-42b3-88bf-76dd0905b201',
  branch:7,role:'manager',hr:true,grant:true,operate:true}));
vi.mock('@/lib/db',()=>({getPool:async()=>{if(!ctx.pool)throw Error('disposable marker missing');return ctx.pool;},sql:genuineSql}));
vi.mock('@/lib/api-auth',()=>({
  requirePageAccess:async(path:string)=>path==='/admin/hr'&&!ctx.hr?NextResponse.json({error:'denied'},{status:403}):
    {ok:true,userId:1,tenantId:ctx.tenant,activeBranchId:ctx.branch,roles:[ctx.role],isSuperAdmin:false},
  isAuthResult:(v:{ok?:boolean})=>v.ok===true,
}));
vi.mock('@/lib/branch/context',()=>({requireActiveBranchContext:async()=>({userId:1,branchId:ctx.branch,branchCode:ctx.branch===7?'GLEEM':'CAMP',
  canViewReports:ctx.grant,canOperate:ctx.operate}),isActiveBranchContext:()=>true}));
vi.mock('@/lib/branch/repository',()=>({listUserValidBranchAccess:async()=>ctx.grant?[{branchId:ctx.branch,canViewReports:true,canOperate:ctx.operate}]:[]}));
vi.mock('@/lib/services/employeeLedgerService',()=>({validateLedgerMonth:()=>null}));
vi.mock('@/lib/hr/hrTenantScope',()=>({requireHrTenantId:(tenant:string)=>tenant}));
vi.mock('@/lib/services/employeeLedgerDualWrite',()=>({
  EMP_LEDGER_REASON_ADVANCE:'advance',EMP_LEDGER_REASON_HOURLY_WAGE:'hourly_wage',
  EMP_LEDGER_REF_TYPE_CASH_MOVE:'TblCashMove',EMP_LEDGER_REF_TYPE_DAILY_PAYROLL:'TblEmpDailyPayroll',
  EmployeeLedgerDualWriteError:class extends Error{},isMissingLedgerTableError:()=>false,payrollMonthFromWorkDate:(date:string)=>date.slice(0,7),
}));

describe.runIf(process.env.HISTORICAL_CORRECTION_FIXTURE==='1')('exact historical correction HTTP and SQL',()=>{
  it('previews only, enforces scope and source evidence, atomically corrects on disposable SQL, preserves cash and prevents re-sync',async()=>{
    const port=Number(process.env.HISTORICAL_FIXTURE_PORT),password=process.env.HISTORICAL_FIXTURE_PASSWORD;
    if(!password||!Number.isInteger(port)||port<1024||port===1433||port===14330)throw Error('Not disposable SQL port');
    if(process.env.DRVO_STAGING_DB_PASSWORD||process.env.DB_PASSWORD||process.env.CLOUD_DB_PASSWORD)throw Error('Refusing ambient DB credentials');
    const pool=await new genuineSql.ConnectionPool({server:'127.0.0.1',port,user:'sa',password,database:'CasherHistoricalCorrectionSmoke',
      options:{encrypt:false,trustServerCertificate:true},requestTimeout:20000}).connect();
    try{
      const marker=await pool.request().query("SELECT CASE WHEN DB_NAME()=N'CasherHistoricalCorrectionSmoke' AND EXISTS(SELECT 1 FROM dbo.CasherRouteFixtureMarker WHERE ID=917) THEN 1 ELSE 0 END AS ok");
      if(marker.recordset[0]?.ok!==1)throw Error('fixture marker missing');
      ctx.pool=pool;
      await pool.request().batch('ALTER DATABASE CasherHistoricalCorrectionSmoke SET COMPATIBILITY_LEVEL = 120');
      const sourceHistory=JSON.stringify([{editedAt:'2026-12-20T20:25:00Z',editedBy:'PRIVATE_FIXTURE_NAME',userId:1,
        changes:{grandTotal:{old:20,new:15},expINID:{old:4,new:4},paymentMethodId:{old:1,new:1},notes:{old:'PRIVATE_FIXTURE_NOTES',new:'PRIVATE_FIXTURE_NOTES'}}}]);
      await pool.request().batch(`
        CREATE TABLE dbo.TblEmp(EmpID int primary key,TenantId uniqueidentifier,EmpName nvarchar(100));
        CREATE TABLE dbo.TblBranch(BranchID int primary key,BranchCode nvarchar(20));
        CREATE TABLE dbo.Location(TenantId uniqueidentifier,LegacyBranchId int);
        CREATE TABLE dbo.TblExpINCat(ExpINID int primary key,TenantId uniqueidentifier,CatName nvarchar(200),ExpINType nvarchar(20));
        CREATE TABLE dbo.TblPaymentMethods(PaymentID int primary key,TenantId uniqueidentifier);
        CREATE TABLE dbo.TblExpCatEmpMap(ID int primary key,EmpID int,ExpINID int,TxnKind nvarchar(20),IsActive bit);
        CREATE TABLE dbo.TblCashMove(ID int primary key,invID int,invDate date,invTime nvarchar(20),invType nvarchar(20),inOut nvarchar(10),
          BranchID int,BusinessDayID int,ShiftMoveID int,PaymentMethodID int,ExpINID int,GrandTolal decimal(10,2),EditHistory nvarchar(max),
          IsReversed bit,ReversalOfCashMoveId int null);
        CREATE TABLE dbo.TblEmpLedgerEntry(ID int identity primary key,BranchID int,EmpID int,EntryDate date,EntryDirection nvarchar(10),
          EntryReason nvarchar(40),Amount decimal(12,2),PayrollMonth nvarchar(7),RefType nvarchar(80),RefID int null,CashMoveID int null,
          AttendanceID int null,Notes nvarchar(500),IsVoided bit,VoidReason nvarchar(500) null,CreatedByUserID int,CreatedAt datetime2,UpdatedAt datetime2 null);
        INSERT dbo.TblEmp VALUES(2,'${ctx.tenant}',N'PRIVATE_FIXTURE_NAME'),(3,'${ctx.tenant}',N'other fixture');
        INSERT dbo.TblBranch VALUES(7,N'GLEEM'),(8,N'CAMP');
        INSERT dbo.Location VALUES('${ctx.tenant}',7),('${ctx.tenant}',8);
        INSERT dbo.TblExpINCat VALUES(4,'${ctx.tenant}',N'سلف PRIVATE_FIXTURE_NAME',N'مصروفات'),(5,'${ctx.tenant}',N'معادلة',N'ايرادات');
        INSERT dbo.TblPaymentMethods VALUES(1,'${ctx.tenant}');
        INSERT dbo.TblExpCatEmpMap VALUES(1,2,4,N'advance',1);
        INSERT dbo.TblCashMove VALUES
          (47302,511546,'2026-12-20',N'22.25',N'مصروفات',N'out',7,9,10,1,4,15,NULL,0,NULL),
          (47303,2708194,'2026-12-20',N'22.25',N'ايرادات',N'in',7,9,10,1,5,15,NULL,0,NULL),
          (50000,511999,'2026-12-21',N'10.00',N'مصروفات',N'out',7,10,11,1,4,5,NULL,0,NULL);
        INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,CashMoveID,Notes,IsVoided,CreatedByUserID,CreatedAt)
        VALUES(7,2,'2026-12-20',N'debit',N'deduction',20,N'2026-12',N'TblCashMove',47302,47302,N'PRIVATE_FIXTURE_NOTES',0,1,SYSDATETIME()),
          (7,2,'2026-12-20',N'debit',N'advance',15,N'2026-12',N'TblCashMove',47302,47302,N'PRIVATE_FIXTURE_NOTES',0,1,SYSDATETIME()),
          (7,2,'2026-12-01',N'credit',N'monthly_salary',1000,N'2026-12',N'fixture-salary',3,NULL,N'fixture',0,1,SYSDATETIME());
      `);
      await pool.request().input('history',genuineSql.NVarChar(genuineSql.MAX),sourceHistory).query('UPDATE dbo.TblCashMove SET EditHistory=@history WHERE ID=47302');
      async function migrate(file:string){
        for(const batch of readFileSync(file,'utf8').split(/^GO\s*$/im).filter(b=>b.trim()))await pool.request().batch(batch);
      }
      await migrate('db/migrations/add-emp-ledger-entry-active-ref-unique.sql');
      const {GET, POST}=await import('@/app/api/admin/hr/employee-ledger/correction-47302/route');
      const get=()=>new NextRequest('http://localhost/api/admin/hr/employee-ledger/correction-47302?expectedBranchId=7');
      const request=(body:Record<string,unknown>,key='da1bbe10-94ab-42b3-88bf-76dd0905b301')=>new NextRequest('http://localhost/api/admin/hr/employee-ledger/correction-47302',{
        method:'POST',headers:{'content-type':'application/json','idempotency-key':key},body:JSON.stringify(body),
      });
      async function cashRows(){return(await pool.request().query('SELECT * FROM dbo.TblCashMove ORDER BY ID')).recordset;}
      const originalCash=await cashRows();
      const getCounts=async()=> (await pool.request().query(`SELECT
          (SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry WHERE CashMoveID=47302) AS history,
          (SELECT SUM(Amount) FROM dbo.TblEmpLedgerEntry WHERE CashMoveID=47302 AND IsVoided=0) AS activeDebit,
          (SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry WHERE CashMoveID=47302 AND IsVoided=0) AS activeCount,
          (SELECT SUM(CASE WHEN EntryDirection=N'credit' THEN Amount ELSE -Amount END) FROM dbo.TblEmpLedgerEntry WHERE EmpID=2 AND BranchID=7 AND PayrollMonth=N'2026-12' AND IsVoided=0) AS balance`)).recordset[0];
      const original={history:2,activeDebit:35,activeCount:2,balance:965};
      vi.unstubAllEnvs();vi.stubEnv('HISTORICAL_DEDUCTION_47302_APPLY_ENABLED','false');
      ctx.role='cashier';expect((await GET(get())).status).toBe(403);ctx.role='manager';
      ctx.hr=false;expect((await GET(get())).status).toBe(403);ctx.hr=true;
      ctx.grant=false;expect((await GET(get())).status).toBe(403);ctx.grant=true;
      ctx.branch=8;expect((await GET(get())).status).toBe(403);ctx.branch=7;
      const initial=await GET(get());expect(initial.status).toBe(200);
      const preview=await initial.json();
      expect(preview).toMatchObject({status:'preview',employeeId:2,deductionLedgerId:1,advanceLedgerId:2,originalDebitsCents:[2000,1500],
        correctedDebitCents:1500,employeeBalanceIncreaseCents:2000,beforeBalanceCents:96500,afterBalanceCents:98500,requiresPartnerReview:true,applyEnabled:false});
      expect(JSON.stringify(preview)).not.toContain('PRIVATE_FIXTURE');
      expect(await getCounts()).toEqual(original);
      const {runEmployeeLedgerHistoricalSync}=await import('@/lib/services/employeeLedgerSyncService');
      // A linked deduction whose amount disagrees with its cash source is unresolved;
      // both preview and APPLY sync must stop, not import or silently hide an advance.
      await expect(runEmployeeLedgerHistoricalSync({tenantId:ctx.tenant,month:'2026-12',dryRun:true,syncPayrollCredits:false,createdByUserId:1})).rejects.toThrow('typed deduction link is ambiguous');
      await expect(runEmployeeLedgerHistoricalSync({tenantId:ctx.tenant,month:'2026-12',dryRun:false,syncPayrollCredits:false,createdByUserId:1})).rejects.toThrow('typed deduction link is ambiguous');
      expect(await getCounts()).toEqual(original);
      const approval={expectedBranchId:7,expectedFingerprint:preview.expectedFingerprint,partnerReviewFingerprint:'b'.repeat(64),employeeId:preview.employeeId,
        deductionLedgerId:preview.deductionLedgerId,advanceLedgerId:preview.advanceLedgerId,reason:'fixture approved reason',confirmation:'APPLY_47302_DEBIT_35_TO_15'};
      expect((await POST(request(approval))).status).toBe(403);
      vi.stubEnv('HISTORICAL_DEDUCTION_47302_APPLY_ENABLED','true');
      vi.stubEnv('HISTORICAL_DEDUCTION_47302_PARTNER_REVIEW_SHA256','');
      expect((await POST(request(approval))).status).toBe(403);
      vi.stubEnv('HISTORICAL_DEDUCTION_47302_PARTNER_REVIEW_SHA256','b'.repeat(64));
      vi.stubEnv('HISTORICAL_DEDUCTION_47302_APPROVED_PREVIEW_SHA256',preview.expectedFingerprint);
      vi.stubEnv('HISTORICAL_DEDUCTION_47302_APPROVAL_EXPIRES_AT',new Date(Date.now()-1000).toISOString());
      expect((await POST(request(approval))).status).toBe(403);
      vi.stubEnv('HISTORICAL_DEDUCTION_47302_APPROVAL_EXPIRES_AT',new Date(Date.now()+3600000).toISOString());
      expect((await POST(request({...approval,partnerReviewFingerprint:'a'.repeat(64)}))).status).toBe(403);
      expect((await POST(request(approval))).status).toBe(503);
      await migrate('db/drvo-migrations/067-historical-deduction-47302-event/schema.sql');
      await migrate('db/drvo-migrations/067-historical-deduction-47302-event/schema.sql');
      const {historicalDeduction47302EventMigration}=await import('../../../scripts/drvo/migrations/067-historical-deduction-47302-event');
      expect(await historicalDeduction47302EventMigration.verify({pool,database:'CasherHistoricalCorrectionSmoke',appCommitSha:null})).toEqual({ok:true,failures:[]});
      expect((await pool.request().query('SELECT COUNT(*) AS n FROM dbo.HistoricalDeduction47302CorrectionEvent')).recordset[0].n).toBe(0);

      ctx.operate=false;expect((await POST(request(approval))).status).toBe(403);ctx.operate=true;
      expect((await POST(request({...approval,expectedFingerprint:'a'.repeat(64)}))).status).toBe(403);
      expect((await POST(request({...approval,employeeId:3}))).status).toBe(409);
      // Equal-net changes to unrelated employee/month ledger components must also
      // invalidate the approved partner review instead of accepting a stale preview.
      await pool.request().query("INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,IsVoided,CreatedByUserID,CreatedAt) VALUES(7,2,'2026-12-20',N'credit',N'monthly_salary',10,N'2026-12',N'fixture-net-neutral',4,0,1,SYSDATETIME()),(7,2,'2026-12-20',N'debit',N'advance',10,N'2026-12',N'fixture-net-neutral',5,0,1,SYSDATETIME())");
      const neutral=await (await GET(get())).json();
      expect(neutral.beforeBalanceCents).toBe(preview.beforeBalanceCents);
      expect(neutral.expectedFingerprint).not.toBe(preview.expectedFingerprint);
      expect(neutral.applyEnabled).toBe(false);
      expect((await POST(request(approval))).status).toBe(409);
      await pool.request().query("DELETE dbo.TblEmpLedgerEntry WHERE RefType=N'fixture-net-neutral'");
      await pool.request().query('UPDATE dbo.TblCashMove SET GrandTolal=16 WHERE ID=47303');
      expect((await GET(get())).status).toBe(409);
      expect((await POST(request(approval))).status).toBe(409);
      await pool.request().query('UPDATE dbo.TblCashMove SET GrandTolal=15 WHERE ID=47303');
      await pool.request().input('h',genuineSql.NVarChar(genuineSql.MAX),'[broken').query('UPDATE dbo.TblCashMove SET EditHistory=@h WHERE ID=47302');
      expect((await GET(get())).status).toBe(409);
      expect((await POST(request(approval))).status).toBe(409);
      await pool.request().input('h',genuineSql.NVarChar(genuineSql.MAX),sourceHistory.replace('"old":20','"old":19')).query('UPDATE dbo.TblCashMove SET EditHistory=@h WHERE ID=47302');
      expect((await GET(get())).status).toBe(409);
      await pool.request().input('h',genuineSql.NVarChar(genuineSql.MAX),sourceHistory).query('UPDATE dbo.TblCashMove SET EditHistory=@h WHERE ID=47302');
      expect(await getCounts()).toEqual(original);
      const rePreview=await GET(get());expect(rePreview.status).toBe(200);
      expect(await rePreview.json()).toMatchObject({expectedFingerprint:preview.expectedFingerprint,applyEnabled:true});
      await pool.request().query("EXEC(N'CREATE TRIGGER dbo.FixtureEventFailure ON dbo.HistoricalDeduction47302CorrectionEvent AFTER INSERT AS THROW 51092, ''fixture event write failed'', 1;')");
      const log=vi.spyOn(console,'error').mockImplementation(()=>{});
      expect((await POST(request(approval))).status).toBe(500);
      expect(log.mock.calls.flat().join(' ')).toContain('fixture event write failed');log.mockRestore();
      expect(await getCounts()).toEqual(original);
      expect(await cashRows()).toEqual(originalCash);
      await pool.request().query('DROP TRIGGER dbo.FixtureEventFailure;');
      const replies=await Promise.all([POST(request(approval)),POST(request(approval))]);
      expect(replies.map(r=>r.status).sort()).toEqual([200,201]);
      const results=await Promise.all(replies.map(r=>r.json()));
      expect(results[0].eventId).toBe(results[1].eventId);
      expect(results[0]).toMatchObject({status:'corrected',employeeBalanceIncreaseCents:2000,beforeBalanceCents:96500,afterBalanceCents:98500,treasuryOutgoingCents:1500,treasuryIncomingCents:1500});
      expect(await getCounts()).toEqual({history:3,activeDebit:15,activeCount:1,balance:985});
      expect(await cashRows()).toEqual(originalCash);
      expect((await POST(request({...approval,reason:'different reason'}))).status).toBe(409);
      expect((await POST(request(approval,'da1bbe10-94ab-42b3-88bf-76dd0905b302'))).status).toBe(409);
      expect((await (await GET(get())).json()).status).toBe('corrected');
      const audit=(await pool.request().query('SELECT * FROM dbo.HistoricalDeduction47302CorrectionEvent')).recordset;
      expect(audit).toHaveLength(1);expect(audit[0]).toMatchObject({EmployeeID:2,DeductionLedgerID:1,AdvanceLedgerID:2,SourceCashMoveID:47302,OffsetCashMoveID:47303,ActorID:1,PartnerReviewFingerprint:'b'.repeat(64)});
      await expect(pool.request().query("UPDATE dbo.HistoricalDeduction47302CorrectionEvent SET Reason=N'change'")).rejects.toThrow('immutable');
      await expect(pool.request().query('DELETE dbo.HistoricalDeduction47302CorrectionEvent')).rejects.toThrow('immutable');
      const sync=await runEmployeeLedgerHistoricalSync({tenantId:ctx.tenant,month:'2026-12',dryRun:false,syncPayrollCredits:false,createdByUserId:1});
      expect(sync.counts.advanceDebitsToInsert).toBe(1);
      expect(sync.previewRows.map(r=>r.refId)).toEqual([50000]);
      expect(await getCounts()).toEqual({history:3,activeDebit:15,activeCount:1,balance:980});
      expect(await cashRows()).toEqual(originalCash);
      // An ambiguous linked deduction must fail closed instead of hiding an unrelated advance.
      await pool.request().query("INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,CashMoveID,IsVoided,CreatedByUserID,CreatedAt) VALUES(8,3,'2026-12-21',N'debit',N'deduction',5,N'2026-12',N'TblCashMove',50000,50000,0,1,SYSDATETIME())");
      await expect(runEmployeeLedgerHistoricalSync({tenantId:ctx.tenant,month:'2026-12',dryRun:false,syncPayrollCredits:false,createdByUserId:1})).rejects.toThrow('typed deduction link is ambiguous');
      expect(await getCounts()).toEqual({history:3,activeDebit:15,activeCount:1,balance:980});
      expect(await cashRows()).toEqual(originalCash);
    }finally{ctx.pool=null;vi.unstubAllEnvs();await pool.close();}
  },90000);
});
