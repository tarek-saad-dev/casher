import sql from 'mssql';
import assert from 'node:assert/strict';
import { beforeAll, afterAll, describe, it, vi } from 'vitest';
vi.mock('server-only',()=>({}));
import { executeUnifiedEmployeeExpenseSqlDraft, UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE } from '../unifiedEmployeeExpenseSqlDraft';
import type { UnifiedExpenseIntent } from '../unifiedEmployeeExpenseAllocation';

const enabled=process.env.CASHER_UNIFIED_EXPENSE_DRAFT_FIXTURE==='1';
const tenant='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',other='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
let db:sql.ConnectionPool;
const req=(n:number,employeeId=21,amountMinor=1500):UnifiedExpenseIntent=>({
 scope:{tenantId:tenant,branchId:3,employeeId,payrollMonth:'2026-12'},
 requestId:'00000000-0000-4000-8000-'+String(n).padStart(12,'0'),amountMinor,
 categoryId:5,paymentMethodId:1,businessDayId:81,shiftMoveId:6,notes:'fixture expense'
});
const query=async(s:string)=>db.request().query(s);
async function canonicalPost(tx:sql.Transaction,intent:UnifiedExpenseIntent,wrong=false){
 const r=await new sql.Request(tx).input('emp',sql.Int,intent.scope.employeeId).input('amount',sql.Decimal(12,2),intent.amountMinor/100)
   .input('dayId',sql.Int,intent.businessDayId).input('shift',sql.Int,wrong?99:intent.shiftMoveId).query(`
   INSERT dbo.TblCashMove(BranchID,ExpINID,PaymentMethodID,BusinessDayID,ShiftMoveID,GrandTolal,invDate,invType,inOut,invID)
   VALUES(3,5,1,@dayId,@shift,@amount,'2026-12-30',N'مصروفات',N'out',300);
   DECLARE @cash int=CONVERT(int,SCOPE_IDENTITY());
   INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,CashMoveID,IsVoided)
   VALUES(3,@emp,'2026-12-30',N'debit',N'advance',@amount,'2026-12',N'TblCashMove',@cash,@cash,0);
   SELECT @cash AS cashMoveId,300 AS invID;
 `);
 return {cashMoveId:Number(r.recordset[0].cashMoveId),invID:Number(r.recordset[0].invID),idempotentReplay:false};
}
async function run(intent:UnifiedExpenseIntent,wrong=false,signedTenantId=tenant){
 return executeUnifiedEmployeeExpenseSqlDraft({
   db,intent,actorUserId:7,signedTenantId,signedActiveBranchId:3,
   authorizeSignedScope:async()=>{},
   verifyOperationalContext:async(tx)=>{
     const r=await new sql.Request(tx).input('dayId',sql.Int,intent.businessDayId).input('shiftId',sql.Int,intent.shiftMoveId)
       .query('SELECT ID FROM dbo.FixtureDayShift WITH(UPDLOCK,HOLDLOCK) WHERE ID=@dayId AND ShiftID=@shiftId AND IsOpen=1');
     assert.equal(r.recordset.length,1);
   },
   postCanonicalExpense:tx=>canonicalPost(tx,intent,wrong),
   replayResult:proof=>({cashMoveId:proof.cashMoveId,invID:proof.invID,idempotentReplay:true}),
 });
}
async function totals(){const r=await query(`SELECT (SELECT COUNT(*) FROM dbo.TblCashMove) cash,
 (SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry WHERE EntryDirection=N'debit') debits,
 (SELECT COUNT(*) FROM dbo.EmployeeExpenseAllocationEvent) events`);
 return r.recordset[0];
}
describe.skipIf(!enabled)('unified employee expense SQL draft, disposable fixture only',()=>{
 beforeAll(async()=>{
  const password=process.env.CASHER_UNIFIED_EXPENSE_DRAFT_PASSWORD;
  if(!password||process.env.CASHER_UNIFIED_EXPENSE_NETWORK_NONE!=='1')throw Error('Disposable network-none fixture required');
  db=await new sql.ConnectionPool({server:'127.0.0.1',port:1433,database:'CasherUnifiedExpenseDraftSmoke',user:'sa',password,options:{encrypt:false,trustServerCertificate:true}}).connect();
  const marker=await query("SELECT DB_NAME() AS Name,ID FROM dbo.CasherFixtureMarker");
  assert.equal(marker.recordset[0]?.Name,'CasherUnifiedExpenseDraftSmoke');assert.equal(marker.recordset[0]?.ID,972);
  await query(`
    CREATE TABLE dbo.Location(LegacyBranchId int,TenantId uniqueidentifier);
    CREATE TABLE dbo.TblBranch(BranchID int PRIMARY KEY,IsActive bit);
    CREATE TABLE dbo.TblEmp(EmpID int PRIMARY KEY,TenantId uniqueidentifier);
    CREATE TABLE dbo.FixtureDayShift(ID int,ShiftID int,IsOpen bit);
    CREATE TABLE dbo.TblExpINCat(ExpINID int PRIMARY KEY,TenantId uniqueidentifier,ExpINType nvarchar(30));
    CREATE TABLE dbo.TblPaymentMethods(PaymentID int PRIMARY KEY,TenantId uniqueidentifier);
    CREATE TABLE dbo.TblCashMove(ID int IDENTITY PRIMARY KEY,BranchID int,ExpINID int,PaymentMethodID int,BusinessDayID int,ShiftMoveID int,
      GrandTolal decimal(12,2),invDate date,invType nvarchar(30),inOut nvarchar(10),invID int,IsReversed bit DEFAULT 0,ReversalOfCashMoveId int NULL);
    CREATE TABLE dbo.TblEmpLedgerEntry(ID int IDENTITY PRIMARY KEY,BranchID int,EmpID int,EntryDate date,EntryDirection nvarchar(10),EntryReason nvarchar(30),
      Amount decimal(12,2),PayrollMonth nvarchar(7),RefType nvarchar(80),RefID bigint NULL,CashMoveID int NULL,IsVoided bit DEFAULT 0);
    INSERT dbo.Location VALUES(3,'${tenant}'),(1,'${other}');
    INSERT dbo.TblBranch VALUES(3,1),(1,1);
    INSERT dbo.TblEmp VALUES(21,'${tenant}'),(22,'${other}'),(23,'${tenant}'),(24,'${tenant}'),(25,'${tenant}');
    INSERT dbo.FixtureDayShift VALUES(81,6,1);
    INSERT dbo.TblExpINCat VALUES(5,'${tenant}',N'مصروفات');INSERT dbo.TblPaymentMethods VALUES(1,'${tenant}');
    INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID)
     VALUES (3,21,'2026-12-01',N'credit',N'employee_funding',5,'2026-12',N'Funding',1),
       (3,21,'2026-12-02',N'credit',N'tip',5,'2026-12',N'Tip',2),
       (3,21,'2026-12-03',N'credit',N'monthly_salary',20,'2026-12',N'Pay',3),
       (3,23,'2026-12-03',N'credit',N'product_target',10,'2026-12',N'ProductTargetLedgerPosting',4),
       (3,24,'2026-12-01',N'credit',N'settlement',10,'2026-12',N'MonthCarryover:legacy',5),
       (3,25,'2026-12-03',N'credit',N'monthly_salary',10,'2026-12',N'Pay',6);
    INSERT dbo.EmployeeExpenseAllocationSource(TenantID,BranchID,EmpID,PayrollMonth,CreditLedgerEntryID,CreditMinor,Ordinal,OriginalSliceMinor,SourceKind,CostCenter,
      OriginCreditEntryID,OriginBranchID,OriginPayrollMonth,ActorUserID)
    SELECT '${tenant}',3,21,'2026-12',l.ID,CONVERT(bigint,l.Amount*100),1,CONVERT(bigint,l.Amount*100),l.EntryReason,
      CASE l.EntryReason WHEN N'employee_funding' THEN N'employee-funding' WHEN N'tip' THEN N'tip' ELSE N'ordinary-payroll' END,
      l.ID,3,'2026-12',7 FROM dbo.TblEmpLedgerEntry l WHERE EmpID=21;
    INSERT dbo.EmployeeExpenseAllocationSource(TenantID,BranchID,EmpID,PayrollMonth,CreditLedgerEntryID,CreditMinor,Ordinal,OriginalSliceMinor,SourceKind,CostCenter,ActorUserID)
    SELECT '${tenant}',3,24,'2026-12',ID,1000,1,1000,N'carryover',N'unknown',7 FROM dbo.TblEmpLedgerEntry WHERE EmpID=24;
  `);
 });
 afterAll(async()=>{if(db)await db.close();});
 it('OFF guard, real SQL one expense/debit/evidence with exact allocation, exact replay and conflict',async()=>{
  assert.equal(UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE,false);
  const intent=req(1);const first=await run(intent);
  assert.equal(first.idempotentReplay,false);
  const r=await query(`SELECT e.BalanceAfterMinor,s.SourceKind,l.AmountMinor
    FROM dbo.EmployeeExpenseAllocationLine l JOIN dbo.EmployeeExpenseAllocationEvent e ON e.EventID=l.EventID
    JOIN dbo.EmployeeExpenseAllocationSource s ON s.SourceSliceID=l.SourceSliceID ORDER BY l.Ordinal`);
  assert.deepEqual(r.recordset.map(x=>[x.SourceKind,Number(x.AmountMinor),Number(x.BalanceAfterMinor)]),
    [['employee_funding',500,1500],['tip',500,1500],['monthly_salary',500,1500]]);
  const replay=await run(intent);assert.equal(replay.cashMoveId,first.cashMoveId);assert.equal(replay.idempotentReplay,true);
  await assert.rejects(()=>run({...intent,amountMinor:intent.amountMinor+1}));
  assert.deepEqual(await totals(),{cash:1,debits:1,events:1});
 });
 it('concurrent requests cannot double spend salary; excess debt remains with exact balance',async()=>{
  await Promise.all([run(req(2,21,1000)),run(req(3,21,1000))]);
  assert.deepEqual(await totals(),{cash:3,debits:3,events:3});
  const r=await query(`SELECT SUM(CASE WHEN EntryDirection=N'credit' THEN Amount ELSE -Amount END) Balance FROM dbo.TblEmpLedgerEntry WHERE EmpID=21`);
  assert.equal(Number(r.recordset[0].Balance),-5);
  const debt=await query("SELECT SUM(AmountMinor) Debt FROM dbo.EmployeeExpenseAllocationLine WHERE LineKind=N'uncovered-debt'");
  assert.equal(Number(debt.recordset[0].Debt),500);
  const src=await query("SELECT SUM(AmountMinor) Total FROM dbo.EmployeeExpenseAllocationLine WHERE SourceSliceID IS NOT NULL");
  assert.equal(Number(src.recordset[0].Total),3000);
 });
 it('wrong linked day/shift, cross tenant and retail lifecycle roll back/deny; no duplicate writes',async()=>{
  const before=await totals();
  await assert.rejects(()=>run(req(4,21,100),true));
  await assert.rejects(()=>run(req(5,21,100),false,other));
  await assert.rejects(()=>run(req(6,22,100)));
  await assert.rejects(()=>run(req(7,23,100)));
  assert.deepEqual(await totals(),before);
 });
 it('proved legacy positive transfer is unknown cost center; missing source proof does not invent a named slice',async()=>{
  await run(req(8,24,500));await run(req(9,25,500));
  const r=await query(`SELECT e.EmpID,e.SourceStatus,l.LineKind,s.CostCenter FROM dbo.EmployeeExpenseAllocationEvent e
    JOIN dbo.EmployeeExpenseAllocationLine l ON l.EventID=e.EventID LEFT JOIN dbo.EmployeeExpenseAllocationSource s ON s.SourceSliceID=l.SourceSliceID
    WHERE e.EmpID IN(24,25) ORDER BY e.EmpID`);
  assert.deepEqual(r.recordset.map(x=>[x.EmpID,x.SourceStatus,x.LineKind,x.CostCenter]),
   [[24,'cost-center-review','consume','unknown'],[25,'balance-reconciliation-required','unverified-balance',null]]);
 });
 it('database immutability and exact source/tenant foreign key prevent direct event rewriting',async()=>{
  await assert.rejects(()=>query("UPDATE dbo.EmployeeExpenseAllocationEvent SET AmountMinor=AmountMinor"));
  await assert.rejects(()=>query("DELETE dbo.EmployeeExpenseAllocationLine WHERE AllocationLineID=1"));
  await assert.rejects(()=>query("UPDATE dbo.EmployeeExpenseAllocationSource SET CreditMinor=CreditMinor"));
  const r=await query("SELECT COUNT(*) n FROM dbo.EmployeeExpenseAllocationEvent");
  assert.equal(r.recordset[0].n,5);
 });
});
