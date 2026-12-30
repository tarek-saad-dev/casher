import sql from 'mssql';
import assert from 'node:assert/strict';
import { beforeAll, afterAll, describe, it, vi } from 'vitest';
vi.mock('server-only',()=>({}));
vi.mock('@/lib/db',async()=>({sql:(await import('mssql')).default,getPool:async()=>db,allocateInvID:async()=>990001}));
import { executeUnifiedEmployeeExpenseSqlDraft, UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE } from '../unifiedEmployeeExpenseSqlDraft';
import { executeUnifiedOrdinaryCreditRevisionDraft } from '../unifiedEmployeeOrdinaryCreditSqlDraft';
import { readVersionedOrdinaryCreditEvidence } from '../unifiedEmployeeOrdinaryCreditEvidenceDraft';
import { syncEmployeeDailyTargetLedgerEntry } from '@/lib/payroll/employee-target/employee-daily-target-ledger-sync.service';
import { upsertHourlyWageLedgerEntry } from '@/lib/services/employeeLedgerDualWrite';
import { assertNoDirectUnifiedExpenseMutationDraft } from '../unifiedEmployeeExpenseMutationGuardDraft';
import { prepareMappedEmployeeIncomeDraft,completeMappedEmployeeIncomeDraft } from '../unifiedEmployeeMappedIncomeDraft';
import { syncEmployeeFundingFromCashMove } from '@/lib/services/employeeLedgerFundingSyncService';
import { executeUnifiedExpenseReversalDraft } from '../unifiedEmployeeExpenseReversalSqlDraft';
import { executeUnifiedCarryoverDraft, executeUnifiedCarryoverReversalDraft } from '../unifiedEmployeeCarryoverSqlDraft';
import { executeTypedAttendanceDeductionDraft } from '../unifiedEmployeePayrollDeductionSqlDraft';
import {upsertLateDeductionLedgerEntry,voidLateDeductionLedgerEntry} from '@/lib/hr/late-deduction/ledger';
import {postAdditionalTargetSourceDraft} from '../unifiedAdditionalTargetSourceDraft';
import {prepareUnifiedLateCaseScopeDraft,runUnifiedLateCaseDraft} from '../unifiedLateCaseTransactionDraft';
import {dispatchUnifiedAttendanceNoticeDraft} from '../unifiedAttendanceNoticeDraft';
import {postLegacyCapturedIncomeReturnDraft} from '@/apps/treasury/internal/reverseLegacyCapturedIncomeDraft';
import {executeUnifiedCashCreditReversalDraft} from '../unifiedEmployeeCashCreditReversalDraft';
import {readUnifiedPartnerProjectionProofDraft} from '../unifiedPartnerReportProofDraft';
import {projectUnifiedPartnerBucketsDraft} from '../unifiedPartnerProjectionMapperDraft';
import { readUnifiedEmployeePartnerCostCenterDraft } from '../unifiedEmployeePartnerCostCenterSqlDraft';
import { captureNewProductExpenseSource } from '../unifiedEmployeeProductBridgeDraft';
import { reverseProductTargetPayoutAllocation } from '@/lib/services/productTargetPayoutAllocationService';
import { readProductClaimBalances } from '@/lib/services/productTargetClaimRolloverService';
import { prepareUnifiedProductCreditReversalDraft,captureUnifiedProductCreditReversalDraft } from '../unifiedEmployeeProductCreditReversalDraft';
import { postProductTargetCredit,postProductTargetReversal } from '@/lib/services/productTargetLedgerService';
import { captureNewCashCreditSource, captureNewMonthlySalarySource, lockUnifiedExpenseCreditScope } from '../unifiedEmployeeExpenseCreditDraft';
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
   .input('dayId',sql.Int,intent.businessDayId).input('shift',sql.Int,wrong?99:intent.shiftMoveId).input('cat',sql.Int,intent.categoryId)
   .input('date',sql.Date,intent.scope.payrollMonth==='2026-12'?'2026-12-30':intent.scope.payrollMonth+'-02').input('month',sql.Char(7),intent.scope.payrollMonth).query(`
   INSERT dbo.TblCashMove(BranchID,ExpINID,PaymentMethodID,BusinessDayID,ShiftMoveID,GrandTolal,invDate,invType,inOut,invID)
   VALUES(3,@cat,1,@dayId,@shift,@amount,@date,N'مصروفات',N'out',300);
   DECLARE @cash int=CONVERT(int,SCOPE_IDENTITY());
   INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,CashMoveID,IsVoided)
   VALUES(3,@emp,@date,N'debit',N'advance',@amount,@month,N'TblCashMove',@cash,@cash,0);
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
    CREATE TABLE dbo.TblEmp(EmpID int PRIMARY KEY,TenantId uniqueidentifier,isActive bit DEFAULT 1);
    CREATE TABLE dbo.FixtureDayShift(ID int,ShiftID int,IsOpen bit);
    CREATE TABLE dbo.TblExpINCat(ExpINID int PRIMARY KEY,TenantId uniqueidentifier,ExpINType nvarchar(30));
    CREATE TABLE dbo.TblPaymentMethods(PaymentID int PRIMARY KEY,TenantId uniqueidentifier);
    CREATE TABLE dbo.TblCashMove(ID int IDENTITY PRIMARY KEY,BranchID int,ExpINID int,PaymentMethodID int,BusinessDayID int,ShiftMoveID int,EmpID int NULL,
      GrandTolal decimal(12,2),invDate date,invType nvarchar(30),inOut nvarchar(10),invID int,IsReversed bit DEFAULT 0,ReversalOfCashMoveId int NULL);
    CREATE TABLE dbo.TblEmpLedgerEntry(ID int IDENTITY PRIMARY KEY,BranchID int,EmpID int,EntryDate date,EntryDirection nvarchar(10),EntryReason nvarchar(30),
      Amount decimal(12,2),PayrollMonth nvarchar(7),RefType nvarchar(80),RefID bigint NULL,CashMoveID int NULL,IsVoided bit DEFAULT 0,CreatedByUserID int NULL,AttendanceID int NULL,Notes nvarchar(500),CreatedAt datetime2 NULL,UpdatedAt datetime2 NULL,VoidReason nvarchar(500) NULL);
    INSERT dbo.Location VALUES(3,'${tenant}'),(1,'${other}');
    INSERT dbo.TblBranch VALUES(3,1),(1,1);
    INSERT dbo.TblEmp(EmpID,TenantId) VALUES(21,'${tenant}'),(22,'${other}'),(23,'${tenant}'),(24,'${tenant}'),(25,'${tenant}'),(26,'${tenant}'),(27,'${tenant}'),(28,'${tenant}'),(29,'${tenant}'),(30,'${tenant}'),(31,'${tenant}'),(32,'${tenant}'),(33,'${tenant}'),(34,'${tenant}'),(35,'${tenant}'),(36,'${tenant}'),(37,'${tenant}'),(38,'${tenant}'),(39,'${tenant}'),(40,'${tenant}'),(41,'${tenant}'),(42,'${tenant}'),(43,'${tenant}');
    INSERT dbo.FixtureDayShift VALUES(81,6,1);
    INSERT dbo.TblExpINCat VALUES(5,'${tenant}',N'مصروفات'),(6,'${tenant}',N'ايرادات');INSERT dbo.TblPaymentMethods VALUES(1,'${tenant}');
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
 it('new typed funding captures exact immutable source in same SQL transaction; wrong cash proof rolls back',async()=>{
  const intent=req(10,26,400),s=intent.scope;
  const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
    await lockUnifiedExpenseCreditScope(tx,s);
    const q=await new sql.Request(tx).query(`
      INSERT dbo.TblCashMove(BranchID,ExpINID,PaymentMethodID,BusinessDayID,ShiftMoveID,EmpID,GrandTolal,invDate,invType,inOut,invID)
      VALUES(3,6,1,81,6,26,10,'2026-12-30',N'ايرادات',N'in',301);
      DECLARE @cash int=CONVERT(int,SCOPE_IDENTITY());
      INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,CashMoveID,IsVoided,CreatedByUserID)
      VALUES(3,26,'2026-12-30',N'credit',N'employee_funding',10,'2026-12',N'TblCashMove',@cash,@cash,0,7);
      SELECT @cash CashMoveID,CONVERT(int,SCOPE_IDENTITY()) LedgerID;
    `);
    const e=q.recordset[0];
    await assert.rejects(()=>captureNewCashCreditSource(tx,s,{ledgerEntryId:e.LedgerID,cashMoveId:e.CashMoveID,kind:'employee_funding',amount:9,actorUserId:7}));
    await captureNewCashCreditSource(tx,s,{ledgerEntryId:e.LedgerID,cashMoveId:e.CashMoveID,kind:'employee_funding',amount:10,actorUserId:7});
    await tx.commit();
  }catch(err){try{await tx.rollback()}catch{}throw err;}
  await run(intent);
  const r=await query(`SELECT e.BalanceAfterMinor,s.SourceKind,l.AmountMinor FROM dbo.EmployeeExpenseAllocationEvent e
   JOIN dbo.EmployeeExpenseAllocationLine l ON l.EventID=e.EventID JOIN dbo.EmployeeExpenseAllocationSource s ON s.SourceSliceID=l.SourceSliceID WHERE e.EmpID=26;`);
  assert.deepEqual(r.recordset.map(x=>[Number(x.BalanceAfterMinor),x.SourceKind,Number(x.AmountMinor)]),[[600,'employee_funding',400]]);
 });
 it('direct new retail credit uses existing verified product claim and same generic cash expense; no second cash debit',async()=>{
  // Only disposable local SQL. Populate minimal tables matching the existing
  // product services' columns; this is not an installed production schema.
  await query(`
   CREATE TABLE dbo.TblEmpBranchAssignment(EmpID int,BranchID int,IsActive bit,EffectiveFrom date,EffectiveTo date NULL);
   CREATE TABLE dbo.TblinvServHead(invID int,invType nvarchar(20),BranchID int,UserID int,GrandTotal decimal(10,2),invDate date);
   CREATE TABLE dbo.TblinvServDetail(invID int,invType nvarchar(20),ProType nvarchar(20));
   CREATE TABLE dbo.TblExpCatEmpMap(ExpINID int,EmpID int,TxnKind nvarchar(20),IsActive bit);
   CREATE TABLE dbo.ProductTargetEarning(TenantID uniqueidentifier,BranchID int,InvType nvarchar(20),InvID int,SellerEmpID int,OperatorUserID int,BusinessDate date,NetMinor bigint,EarnedMinor bigint,RequestID uniqueidentifier);
   CREATE SEQUENCE dbo.ProductTargetLedgerPostingSeq AS int START WITH 1 INCREMENT BY 1;
   CREATE TABLE dbo.ProductTargetLedgerPosting(PostingID int PRIMARY KEY,TenantID uniqueidentifier,BranchID int,InvType nvarchar(20),InvID int,SourceRequestID uniqueidentifier,SourceVersion int,
    SellerEmpID int,OperatorUserID int,BusinessDate date,PostingDate date,PayrollMonth nvarchar(7),NetMinor bigint,EarnedMinor bigint,Kind nvarchar(10),
    OriginalPostingID int NULL,ReversalProofID int NULL,LedgerEntryID int,OperationRequestID uniqueidentifier,ActorUserID int);
   CREATE TABLE dbo.ProductTargetEarningReversalProof(ProofID int,OriginalPostingID int,TenantID uniqueidentifier,BranchID int,InvType nvarchar(20),InvID int,
    SourceRequestID uniqueidentifier,SourceVersion int,ReversalRequestID uniqueidentifier,ActorUserID int,ReversalBusinessDate date,EarnedMinor bigint);
   CREATE TABLE dbo.ProductTargetPayoutAllocation(AllocationID int IDENTITY PRIMARY KEY,TenantID uniqueidentifier,BranchID int,SellerEmpID int,PayrollMonth nvarchar(7),
    CreditPostingID int,PayoutLedgerEntryID int,AmountMinor bigint,Kind nvarchar(10),OriginalAllocationID int NULL,OperationRequestID uniqueidentifier,ActorUserID int,Reason nvarchar(300));
   CREATE TABLE dbo.ProductTargetClaimRollover(MoveID int,TenantID uniqueidentifier,BranchID int,SellerEmpID int,CreditPostingID int,SourceMonth nvarchar(7),DestinationMonth nvarchar(7),
    AmountMinor bigint,Kind nvarchar(10),OriginalMoveID int,RequestID uniqueidentifier,ActorUserID int,Reason nvarchar(300),SourceEntryID int,DestinationEntryID int);
   INSERT dbo.TblEmpBranchAssignment VALUES(27,3,1,'2026-01-01',NULL);
   INSERT dbo.TblExpCatEmpMap VALUES(5,27,N'advance',1);
   INSERT dbo.TblinvServHead VALUES(401,N'مبيعات',3,7,50,'2026-12-30');
   INSERT dbo.TblinvServDetail VALUES(401,N'مبيعات',N'pro');
   INSERT dbo.ProductTargetEarning VALUES('${tenant}',3,N'مبيعات',401,27,7,'2026-12-30',5000,1000,'11111111-1111-4111-8111-111111111111');
  `);
  vi.stubEnv('PRODUCT_TARGET_LEDGER_ENABLED','true');vi.stubEnv('PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED','true');
  try{
    const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    const scope={tenantId:tenant,branchId:3,actorUserId:7};
    try{
      const created=await postProductTargetCredit(tx,scope,{invType:'مبيعات',invId:401,sourceRequestId:'11111111-1111-4111-8111-111111111111',sourceVersion:1},27);
      if(created.kind!=='credit'||created.replayed)throw Error('Expected new product credit');
      await captureNewProductExpenseSource(tx,scope,created.posting);
      await tx.commit();
    }catch(error){try{await tx.rollback()}catch{}throw error;}
    const before=await totals();
    const intent=req(11,27,400);
    const first=await run(intent);const replay=await run(intent);
    assert.equal(replay.cashMoveId,first.cashMoveId);
    const r=await query(`SELECT e.BalanceAfterMinor,s.SourceKind,l.AmountMinor,a.AmountMinor PaidMinor,a.PayoutLedgerEntryID,e.LedgerEntryID
      FROM dbo.EmployeeExpenseAllocationEvent e JOIN dbo.EmployeeExpenseAllocationLine l ON l.EventID=e.EventID
      JOIN dbo.EmployeeExpenseAllocationSource s ON s.SourceSliceID=l.SourceSliceID JOIN dbo.ProductTargetPayoutAllocation a ON a.PayoutLedgerEntryID=e.LedgerEntryID WHERE e.EmpID=27;`);
    assert.deepEqual(r.recordset.map(x=>[Number(x.BalanceAfterMinor),x.SourceKind,Number(x.AmountMinor),Number(x.PaidMinor),x.PayoutLedgerEntryID===x.LedgerEntryID]),[[600,'product_target',400,400,true]]);
    const after=await totals();
    assert.equal(Number(after.cash),Number(before.cash)+1);
    const reportTx=new sql.Transaction(db);await reportTx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try{
      const report=await readUnifiedEmployeePartnerCostCenterDraft(reportTx,scope,'2026-12',27);
      if(report.state!=='proof-only')throw Error('Expected current period proof');
      assert.deepEqual(report.accrual,{state:'proved',ordinaryAccruedMinor:0,productNetMinor:1000});
      assert.deepEqual(report.expenses,[{cashMoveId:first.cashMoveId,cashMinor:400,retailProductMinor:400,ordinaryPayrollMinor:0,employeeFundingMinor:0,tipsMinor:0,debtMinor:0,unattributedMinor:0}]);
      assert.deepEqual(await readUnifiedEmployeePartnerCostCenterDraft(reportTx,scope,'2026-11',27),{state:'historical-preserved'});
      await reportTx.commit();
    }catch(error){try{await reportTx.rollback()}catch{}throw error;}
    await run(req(12,27,500));
    const allocation=(await query("SELECT TOP(1) AllocationID FROM dbo.ProductTargetPayoutAllocation ORDER BY AllocationID")).recordset[0];
    const correction=new sql.Transaction(db);await correction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try{await reverseProductTargetPayoutAllocation(correction,scope,{allocationId:allocation.AllocationID,requestId:'11111111-1111-4111-8111-111111111112',reason:'isolated fixture legacy allocation correction'});await correction.commit();}
    catch(error){try{await correction.rollback()}catch{}throw error;}
    const beforeReplay=await totals();await assert.rejects(()=>run(intent));await assert.rejects(()=>run(req(14,27,20)));
    const staleReport=new sql.Transaction(db);await staleReport.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try{await assert.rejects(()=>readUnifiedEmployeePartnerCostCenterDraft(staleReport,scope,'2026-12',27));}finally{await staleReport.rollback();}
    assert.deepEqual(await totals(),beforeReplay);
    await assert.rejects(()=>run(req(13,23,100))); // older unmapped product history remains blocked
   }finally{vi.unstubAllEnvs();}
 });
 it('new monthly salary exact noncash source has one salary credit and one later generic expense; no extra cash',async()=>{
  const intent=req(15,28,700),s=intent.scope,before=await totals();
  const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
    await lockUnifiedExpenseCreditScope(tx,s);
    await new sql.Request(tx).query(`INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,CashMoveID,IsVoided,CreatedByUserID)
     VALUES(3,28,'2026-12-30',N'credit',N'monthly_salary',20,'2026-12',N'MonthlySalary:2026-12',28,NULL,0,7)`);
    await captureNewMonthlySalarySource(tx,s,{amount:20,postingDate:'2026-12-30',actorUserId:7});
    await tx.commit();
  }catch(e){try{await tx.rollback()}catch{}throw e;}
  assert.deepEqual(await totals(),before);
  await run(intent);
  const r=await query(`SELECT e.BalanceAfterMinor,s.SourceKind,l.AmountMinor FROM dbo.EmployeeExpenseAllocationEvent e
    JOIN dbo.EmployeeExpenseAllocationLine l ON l.EventID=e.EventID JOIN dbo.EmployeeExpenseAllocationSource s ON s.SourceSliceID=l.SourceSliceID WHERE e.EmpID=28;`);
  assert.deepEqual(r.recordset.map(x=>[Number(x.BalanceAfterMinor),x.SourceKind,Number(x.AmountMinor)]),[[1300,'monthly_salary',700]]);
  const after=await totals();assert.equal(Number(after.cash),Number(before.cash)+1);
 });
 it('typed attendance penalty versions actual same debit, restores only payroll on edit/void, no cash and no retroactive capture',async()=>{
  await query(`
    CREATE TABLE dbo.TblEmpAttendance(ID int PRIMARY KEY,EmpID int,BranchID int);
    CREATE TABLE dbo.TblEmpLateDeductionCase(CaseID int PRIMARY KEY,EmpID int,BranchID int,WorkDate date,AttendanceID int,Amount decimal(12,2),LedgerEntryID int NULL);
    INSERT dbo.TblEmpAttendance VALUES(91,29,3),(92,30,3);
    INSERT dbo.TblEmpLateDeductionCase VALUES(191,29,3,'2026-12-30',91,0,NULL),(192,30,3,'2026-12-30',92,2,NULL);
    INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID)
    VALUES(3,29,'2026-12-01',N'credit',N'employee_funding',5,'2026-12',N'Funding',29),
      (3,29,'2026-12-01',N'credit',N'tip',5,'2026-12',N'Tip',29),
      (3,29,'2026-12-01',N'credit',N'monthly_salary',10,'2026-12',N'MonthlySalary:2026-12',29);
    INSERT dbo.EmployeeExpenseAllocationSource(TenantID,BranchID,EmpID,PayrollMonth,CreditLedgerEntryID,CreditMinor,Ordinal,OriginalSliceMinor,SourceKind,CostCenter,
      OriginCreditEntryID,OriginBranchID,OriginPayrollMonth,ActorUserID)
    SELECT '${tenant}',3,29,'2026-12',ID,CONVERT(bigint,Amount*100),1,CONVERT(bigint,Amount*100),EntryReason,
      CASE EntryReason WHEN N'employee_funding' THEN N'employee-funding' WHEN N'tip' THEN N'tip' ELSE N'ordinary-payroll' END,ID,3,'2026-12',7
    FROM dbo.TblEmpLedgerEntry WHERE EmpID=29;
    INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,AttendanceID)
     VALUES(3,30,'2026-12-30',N'debit',N'deduction',2,'2026-12',N'LateDeductionAttendance',92,92);
    UPDATE dbo.TblEmpLateDeductionCase SET LedgerEntryID=CONVERT(int,SCOPE_IDENTITY()) WHERE CaseID=192;
  `);
  let calls=0,ledgerId=0;
  async function deduction(amount:number,emp=29,system=true){
   const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
   try{
    const result=await executeTypedAttendanceDeductionDraft(tx,{scope:req(19,emp).scope,attendanceId:emp===29?91:92,workDate:'2026-12-30',afterMinor:amount,
     actor:system?{kind:'attendance-system',userId:null}:{kind:'user',userId:7},authorizeScopedCase:async()=>{},
     postCanonicalDeduction:async(t)=>{
       calls++;const scoped={request:()=>new sql.Request(t)};
       if(amount>0){
        const posted=await upsertLateDeductionLedgerEntry(scoped,{empId:emp,branchId:3,workDate:'2026-12-30',attendanceId:emp===29?91:92,amount:amount/100,lateMinutes:20,kind:'quarter_day',createdByUserId:system?null:7});
        ledgerId=posted.ledgerEntryId;
       }else{
        assert.equal(await voidLateDeductionLedgerEntry(scoped,{attendanceId:91,branchId:3,voidReason:'fixture correction'}),1);
       }
       await new sql.Request(t).input('amount',sql.Decimal(12,2),amount/100).input('ledger',sql.Int,amount?ledgerId:null).input('emp',sql.Int,emp)
        .query('UPDATE dbo.TblEmpLateDeductionCase SET Amount=@amount,LedgerEntryID=@ledger WHERE EmpID=@emp;');
       return{ledgerEntryId:ledgerId};
     }});
    await tx.commit();return result;
   }catch(error){try{await tx.rollback()}catch{}throw error;}
  }
  const initial=await totals(),first=await deduction(400),firstLedger=ledgerId;
  assert.equal(first.state,'posted');
  const repeat=await deduction(400);assert.equal(repeat.state,'replayed');assert.equal(calls,1);
  await deduction(150,29,false);assert.equal(ledgerId,firstLedger);assert.equal(calls,2);
  const prior=await query(`SELECT r.RevisionNumber,r.BeforeMinor,r.AfterMinor,r.ActorKind,r.ActorUserID,l.LineKind,l.AmountMinor,s.SourceKind
   FROM dbo.EmployeeExpensePayrollDeductionRevision r JOIN dbo.EmployeeExpensePayrollDeductionLine l ON l.RevisionID=r.RevisionID
   LEFT JOIN dbo.EmployeeExpenseAllocationSource s ON s.SourceSliceID=l.SourceSliceID WHERE r.EmpID=29 ORDER BY r.RevisionNumber,l.Ordinal;`);
  assert.deepEqual(prior.recordset.map(x=>[x.RevisionNumber,Number(x.BeforeMinor),Number(x.AfterMinor),x.ActorKind,x.ActorUserID,x.LineKind,Number(x.AmountMinor),x.SourceKind]),
   [[1,0,400,'attendance-system',null,'reduce',400,'monthly_salary'],[2,400,150,'user',7,'restore-reduction',400,'monthly_salary'],[2,400,150,'user',7,'reduce',150,'monthly_salary']]);
  assert.equal(Number((await totals()).cash),Number(initial.cash));
  await run(req(20,29,1200));
  await deduction(0,29,false);
  const afterVoid=await query("SELECT IsVoided,Amount FROM dbo.TblEmpLedgerEntry WHERE ID="+String(firstLedger));
  assert.equal(afterVoid.recordset[0].IsVoided,true);assert.equal(Number(afterVoid.recordset[0].Amount),1.5);
  const expense=await run(req(21,29,200));
  const final=await query(`SELECT e.BalanceAfterMinor,s.SourceKind,l.AmountMinor FROM dbo.EmployeeExpenseAllocationEvent e
    JOIN dbo.EmployeeExpenseAllocationLine l ON l.EventID=e.EventID JOIN dbo.EmployeeExpenseAllocationSource s ON s.SourceSliceID=l.SourceSliceID
    WHERE e.CashMoveID=${expense.cashMoveId};`);
  assert.deepEqual(final.recordset.map(x=>[Number(x.BalanceAfterMinor),x.SourceKind,Number(x.AmountMinor)]),[[600,'monthly_salary',200]]);
  assert.equal((await deduction(200,30)).state,'legacy-or-nochange');await assert.rejects(()=>deduction(300,30));
  const old=await query('SELECT COUNT(*) n FROM dbo.EmployeeExpensePayrollDeductionRevision WHERE EmpID=30');assert.equal(old.recordset[0].n,0);
  await assert.rejects(()=>query("UPDATE dbo.EmployeeExpensePayrollDeductionRevision SET AfterMinor=AfterMinor"));
 });
 it('canonical ordinary carryover pair exactly once, origin slices survive, negative destination absorbs debt and failures roll back',async()=>{
  await query(`
   INSERT dbo.FixtureDayShift VALUES(82,6,1);
   INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID)
   VALUES(3,31,'2026-12-01',N'credit',N'employee_funding',4,'2026-12',N'Funding',31),
     (3,31,'2026-12-01',N'credit',N'monthly_salary',10,'2026-12',N'MonthlySalary:2026-12',31),
     (3,31,'2027-01-01',N'debit',N'advance',2.50,'2027-01',N'LegacyDebt',31),
     (3,32,'2026-12-01',N'credit',N'monthly_salary',10,'2026-12',N'MonthlySalary:2026-12',32),
     (3,33,'2026-12-01',N'debit',N'advance',5,'2026-12',N'LegacyDebt',33);
   INSERT dbo.EmployeeExpenseAllocationSource(TenantID,BranchID,EmpID,PayrollMonth,CreditLedgerEntryID,CreditMinor,Ordinal,OriginalSliceMinor,SourceKind,CostCenter,
     OriginCreditEntryID,OriginBranchID,OriginPayrollMonth,ActorUserID)
   SELECT '${tenant}',3,31,'2026-12',ID,CONVERT(bigint,Amount*100),1,CONVERT(bigint,Amount*100),EntryReason,
      CASE EntryReason WHEN N'employee_funding' THEN N'employee-funding' ELSE N'ordinary-payroll' END,ID,3,'2026-12',7
   FROM dbo.TblEmpLedgerEntry WHERE EmpID=31 AND EntryDirection=N'credit';
  `);
  vi.stubEnv('EMP_LEDGER_DUAL_WRITE_ENABLED','true');
  const command=(n:number,empId=31,amount=6,expectedSourceBalance=14,expectedDestinationBalance=-2.50)=>({tenantId:tenant,userId:7,empId,branchId:3,
    sourceMonth:'2026-12',destinationMonth:'2027-01',amount,expectedSourceBalance,expectedDestinationBalance,
    requestKey:'dddddddd-dddd-4ddd-8ddd-'+String(n).padStart(12,'0')});
  async function carry(p:ReturnType<typeof command>){
    const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try{const result=await executeUnifiedCarryoverDraft(tx,p,async()=>{});await tx.commit();return result;}
    catch(e){try{await tx.rollback()}catch{}throw e;}
  }
  try{
   const before=await totals(),p=command(1),first=await carry(p),again=await carry(p);
   assert.equal(again.idempotentReplay,true);assert.equal(again.destinationEntryId,first.destinationEntryId);
   let r=await query("SELECT s.CostCenter,s.OriginPayrollMonth,s.OriginalSliceMinor,COALESCE(SUM(CASE WHEN l.LineKind=N'reduce' THEN l.AmountMinor ELSE 0 END),0) Reduced FROM dbo.EmployeeExpenseAllocationSource s LEFT JOIN dbo.EmployeeExpenseAllocationLine l ON l.SourceSliceID=s.SourceSliceID WHERE s.EmpID=31 AND s.PayrollMonth='2027-01' GROUP BY s.SourceSliceID,s.CostCenter,s.OriginPayrollMonth,s.OriginalSliceMinor ORDER BY s.SourceSliceID");
   assert.deepEqual(r.recordset.map(x=>[x.CostCenter,x.OriginPayrollMonth,Number(x.OriginalSliceMinor),Number(x.Reduced)]),[['employee-funding','2026-12',400,250],['ordinary-payroll','2026-12',200,0]]);
   await carry(command(2,31,3,8,3.5));
   const after=await totals();assert.equal(Number(after.cash),Number(before.cash));
   const pairs=await query("SELECT COUNT(*) n FROM dbo.TblEmpLedgerEntry WHERE EmpID=31 AND RefType LIKE N'MonthCarryover:%'");assert.equal(pairs.recordset[0].n,4);
   const jan={...req(22,31,200),scope:{...req(22,31,200).scope,payrollMonth:'2027-01'},businessDayId:82};
   const taken=await run(jan);
   r=await query(`SELECT s.CostCenter,s.OriginPayrollMonth,l.AmountMinor FROM dbo.EmployeeExpenseAllocationEvent e JOIN dbo.EmployeeExpenseAllocationLine l ON l.EventID=e.EventID
    JOIN dbo.EmployeeExpenseAllocationSource s ON s.SourceSliceID=l.SourceSliceID WHERE e.CashMoveID=${taken.cashMoveId} ORDER BY l.Ordinal;`);
   assert.deepEqual(r.recordset.map(x=>[x.CostCenter,x.OriginPayrollMonth,Number(x.AmountMinor)]),[['employee-funding','2026-12',150],['ordinary-payroll','2026-12',50]]);
   await assert.rejects(()=>carry(command(3,32,1,10,0)));await assert.rejects(()=>carry(command(4,33,1,-5,0)));
   const noChange=await totals();await query("EXEC(N'CREATE TRIGGER dbo.FixtureTransferFail ON dbo.EmployeeExpenseAllocationEvent AFTER INSERT AS THROW 51999, ''fixture transfer rollback'', 1;')");
   try{await assert.rejects(()=>carry(command(5,31,1,5,4.5)));}finally{await query('DROP TRIGGER dbo.FixtureTransferFail');}
   assert.deepEqual(await totals(),noChange);
   const unknown=await carry(command(6,24,1,5,0));const u=await query(`SELECT CostCenter,OriginCreditEntryID FROM dbo.EmployeeExpenseAllocationSource WHERE CreditLedgerEntryID=${unknown.destinationEntryId};`);
   assert.deepEqual(u.recordset.map(x=>[x.CostCenter,x.OriginCreditEntryID]),[['unknown',null]]);
  }finally{vi.unstubAllEnvs();}
 });
 it('mixed source carryover moves product claim once through generic pair and pays original root in destination month',async()=>{
  await query(`
    INSERT dbo.TblEmpBranchAssignment VALUES(34,3,1,'2026-01-01',NULL);
    INSERT dbo.TblExpINCat VALUES(7,'${tenant}',N'مصروفات');INSERT dbo.TblExpCatEmpMap VALUES(7,34,N'advance',1);
    INSERT dbo.TblinvServHead VALUES(402,N'مبيعات',3,7,50,'2026-12-30');
    INSERT dbo.TblinvServDetail VALUES(402,N'مبيعات',N'pro');
    INSERT dbo.ProductTargetEarning VALUES('${tenant}',3,N'مبيعات',402,34,7,'2026-12-30',5000,1000,'11111111-1111-4111-8111-111111111134');
    INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID)
     VALUES(3,34,'2026-12-30',N'credit',N'employee_funding',4,'2026-12',N'Funding',34);
    DECLARE @funding int=CONVERT(int,SCOPE_IDENTITY());
    INSERT dbo.EmployeeExpenseAllocationSource(TenantID,BranchID,EmpID,PayrollMonth,CreditLedgerEntryID,CreditMinor,Ordinal,OriginalSliceMinor,SourceKind,CostCenter,
      OriginCreditEntryID,OriginBranchID,OriginPayrollMonth,ActorUserID)
     VALUES('${tenant}',3,34,'2026-12',@funding,400,1,400,N'employee_funding',N'employee-funding',@funding,3,'2026-12',7);
  `);
  vi.stubEnv('EMP_LEDGER_DUAL_WRITE_ENABLED','true');vi.stubEnv('PRODUCT_TARGET_LEDGER_ENABLED','true');vi.stubEnv('PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED','true');
  const productScope={tenantId:tenant,branchId:3,actorUserId:7};
  try{
   let tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
   try{
    const credit=await postProductTargetCredit(tx,productScope,{invType:'مبيعات',invId:402,sourceRequestId:'11111111-1111-4111-8111-111111111134',sourceVersion:1},34);
    if(credit.kind!=='credit'||credit.replayed)throw Error('Expected new mixed fixture retail posting');
    await captureNewProductExpenseSource(tx,productScope,credit.posting);await tx.commit();
   }catch(e){try{await tx.rollback()}catch{}throw e;}
   const p={tenantId:tenant,userId:7,empId:34,branchId:3,sourceMonth:'2026-12',destinationMonth:'2027-01',amount:2,expectedSourceBalance:14,expectedDestinationBalance:0,requestKey:'dddddddd-dddd-4ddd-8ddd-000000000034'};
   tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
   try{const r=await executeUnifiedCarryoverDraft(tx,p,async()=>{});assert.equal(r.idempotentReplay,false);await tx.commit();}catch(e){try{await tx.rollback()}catch{}throw e;}
   const before=await totals();
   tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
   try{await executeUnifiedCarryoverDraft(tx,{...p,requestKey:'dddddddd-dddd-4ddd-8ddd-000000000035',amount:5,expectedSourceBalance:12,expectedDestinationBalance:2},async()=>{});await tx.commit();}
   catch(e){try{await tx.rollback()}catch{}throw e;}
   const after=await totals();assert.equal(Number(after.cash),Number(before.cash));
   const result=await query("SELECT COUNT(*) n FROM dbo.TblEmpLedgerEntry WHERE EmpID=34 AND RefType LIKE N'MonthCarryover:%'");assert.equal(result.recordset[0].n,4);
   const oldPair=await query("SELECT COUNT(*) n FROM dbo.TblEmpLedgerEntry WHERE EmpID=34 AND RefType LIKE N'ProductTargetClaimRollover:%'");assert.equal(oldPair.recordset[0].n,0);
   const source=await query("SELECT CostCenter,OriginalSliceMinor FROM dbo.EmployeeExpenseAllocationSource WHERE EmpID=34 AND PayrollMonth='2027-01' ORDER BY SourceSliceID");assert.deepEqual(source.recordset.map(x=>[x.CostCenter,Number(x.OriginalSliceMinor)]),[['employee-funding',200],['employee-funding',200],['retail-product',300]]);
   const jan={...req(23,34,600),scope:{...req(23,34,600).scope,payrollMonth:'2027-01'},businessDayId:82,categoryId:7};
   const taken=await run(jan);assert.equal((await run(jan)).cashMoveId,taken.cashMoveId);
   const proof=await query(`SELECT a.AmountMinor,p.SellerEmpID,p.PayrollMonth OriginalMonth,a.PayrollMonth PaidMonth FROM dbo.ProductTargetPayoutAllocation a JOIN dbo.ProductTargetLedgerPosting p ON p.PostingID=a.CreditPostingID
    JOIN dbo.TblEmpLedgerEntry l ON l.ID=a.PayoutLedgerEntryID WHERE l.CashMoveID=${taken.cashMoveId};`);
   assert.deepEqual(proof.recordset.map(x=>[Number(x.AmountMinor),x.SellerEmpID,x.OriginalMonth,x.PaidMonth]),[[200,34,'2026-12','2027-01']]);
   const root=(await query("SELECT PostingID FROM dbo.ProductTargetLedgerPosting WHERE SellerEmpID=34")).recordset[0];
   tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
   try{
    const {readProductPostingById}=await import('@/lib/services/productTargetLedgerService');
    const credit=await readProductPostingById(tx,productScope,root.PostingID);
    const claim=await readProductClaimBalances(tx,productScope,credit,true);
    assert.equal(claim.remaining.get('2026-12'),700);assert.equal(claim.remaining.get('2027-01'),100);assert.equal(claim.paid.get('2027-01'),200);
    const report=await readUnifiedEmployeePartnerCostCenterDraft(tx,productScope,'2027-01',34);
    if(report.state!=='proof-only')throw Error('Expected current product carryover report proof');
    assert.deepEqual(report.accrual,{state:'proved',ordinaryAccruedMinor:0,productNetMinor:0});
    assert.equal(report.expenses[0].retailProductMinor,200);assert.equal(report.expenses[0].employeeFundingMinor,400);
    await tx.commit();
   }catch(e){try{await tx.rollback()}catch{}throw e;}
  }finally{vi.unstubAllEnvs();}
 });
 it('retail transfer into employee debt offsets only claim availability, never records cash paid',async()=>{
  await query(`
    INSERT dbo.TblEmpBranchAssignment VALUES(35,3,1,'2026-01-01',NULL);
    INSERT dbo.TblExpINCat VALUES(8,'${tenant}',N'مصروفات');INSERT dbo.TblExpCatEmpMap VALUES(8,35,N'advance',1);
    INSERT dbo.TblinvServHead VALUES(403,N'مبيعات',3,7,50,'2026-12-30');
    INSERT dbo.TblinvServDetail VALUES(403,N'مبيعات',N'pro');
    INSERT dbo.ProductTargetEarning VALUES('${tenant}',3,N'مبيعات',403,35,7,'2026-12-30',5000,1000,'11111111-1111-4111-8111-111111111135');
    INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID)
     VALUES(3,35,'2027-01-01',N'debit',N'advance',4,'2027-01',N'LegacyDebt',35);
  `);
  vi.stubEnv('EMP_LEDGER_DUAL_WRITE_ENABLED','true');vi.stubEnv('PRODUCT_TARGET_LEDGER_ENABLED','true');vi.stubEnv('PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED','true');
  const productScope={tenantId:tenant,branchId:3,actorUserId:7};
  try{
   let tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
   let postingId:number;
   try{
    const credit=await postProductTargetCredit(tx,productScope,{invType:'مبيعات',invId:403,sourceRequestId:'11111111-1111-4111-8111-111111111135',sourceVersion:1},35);
    if(credit.kind!=='credit'||credit.replayed)throw Error('Expected new debt fixture retail posting');
    postingId=credit.posting.PostingID;await captureNewProductExpenseSource(tx,productScope,credit.posting);await tx.commit();
   }catch(e){try{await tx.rollback()}catch{}throw e;}
   const p={tenantId:tenant,userId:7,empId:35,branchId:3,sourceMonth:'2026-12',destinationMonth:'2027-01',amount:6,expectedSourceBalance:10,expectedDestinationBalance:-4,requestKey:'dddddddd-dddd-4ddd-8ddd-000000000036'};
   const before=await totals();
   tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
   try{await executeUnifiedCarryoverDraft(tx,p,async()=>{});await tx.commit();}catch(e){try{await tx.rollback()}catch{}throw e;}
   const after=await totals();assert.equal(Number(after.cash),Number(before.cash));
   const jan={...req(24,35,200),scope:{...req(24,35,200).scope,payrollMonth:'2027-01'},businessDayId:82,categoryId:8};
   await run(jan);
   tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
   try{
    const {readProductPostingById}=await import('@/lib/services/productTargetLedgerService');
    const credit=await readProductPostingById(tx,productScope,postingId!);
    const claim=await readProductClaimBalances(tx,productScope,credit,true);
    assert.equal(claim.remaining.get('2026-12'),400);assert.equal(claim.funded.get('2027-01'),600);
    assert.equal(claim.noncashDebtOffsets.get('2027-01'),400);assert.equal(claim.paid.get('2027-01'),200);assert.equal(claim.remaining.get('2027-01'),0);
    await tx.commit();
   }catch(e){try{await tx.rollback()}catch{}throw e;}
  }finally{vi.unstubAllEnvs();}
 });
 it('expense reversal same original debit ID, negative linked cash row, exact product/ordinary restores, retry and rollback',async()=>{
  const target=await query("SELECT TOP(1) CashMoveID FROM dbo.EmployeeExpenseAllocationEvent WHERE EmpID=34 AND Kind=N'expense' AND PayrollMonth='2027-01'");
  const originalCash=target.recordset[0].CashMoveID;
  const originalReceipt=(await query("SELECT LedgerEntryID,EventID FROM dbo.EmployeeExpenseAllocationEvent WHERE CashMoveID="+String(originalCash))).recordset[0];
  const scope={...req(25,34).scope,payrollMonth:'2027-01'};
  vi.stubEnv('PRODUCT_TARGET_LEDGER_ENABLED','true');vi.stubEnv('PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED','true');
  let callbacks=0;
  async function undo(cashId:number,s:typeof scope,request:string,wrong=false){
   const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
   try{
     const result=await executeUnifiedExpenseReversalDraft(tx,{scope:s,actorUserId:7,originalCashMoveId:cashId,requestId:request,reason:'fixture actual receipt correction',
       authorize:async()=>{},verifyOperationalContext:async()=>{},postCanonicalReverse:async(t)=>{
        callbacks++;
        const r=await new sql.Request(t).input('cash',sql.Int,cashId).input('delta',sql.Decimal(12,2),wrong?0.01:0).query(`
          INSERT dbo.TblCashMove(BranchID,ExpINID,PaymentMethodID,BusinessDayID,ShiftMoveID,EmpID,GrandTolal,invDate,invType,inOut,invID,ReversalOfCashMoveId)
          SELECT BranchID,ExpINID,PaymentMethodID,BusinessDayID,ShiftMoveID,EmpID,-GrandTolal+@delta,invDate,invType,inOut,invID+10000,ID FROM dbo.TblCashMove WHERE ID=@cash;
          DECLARE @reverse int=CONVERT(int,SCOPE_IDENTITY());
          UPDATE dbo.TblCashMove SET IsReversed=1 WHERE ID=@cash;
          UPDATE dbo.TblEmpLedgerEntry SET IsVoided=1,VoidReason=N'treasury.movement.reversed' WHERE CashMoveID=@cash AND IsVoided=0;
          SELECT @reverse ReverseID,@@ROWCOUNT VoidCount;
        `);
        return{reversalCashMoveId:Number(r.recordset[0].ReverseID),ledgerVoidedCount:Number(r.recordset[0].VoidCount)};
       }});
     await tx.commit();return result;
   }catch(e){try{await tx.rollback()}catch{}throw e;}
  }
  const request='eeeeeeee-eeee-4eee-8eee-000000000001';
  try{
   const before=await totals();
   await assert.rejects(()=>undo(originalCash,scope,request,true));assert.deepEqual(await totals(),before);
   const first=await undo(originalCash,scope,request),again=await undo(originalCash,scope,request);
   assert.equal(first.reversalCashMoveId,again.reversalCashMoveId);assert.equal(again.replayed,true);assert.equal(callbacks,2); // failed + actual, retry no callback
   const e=await query("SELECT LedgerEntryID,OriginalEventID,BalanceAfterMinor FROM dbo.EmployeeExpenseAllocationEvent WHERE Kind=N'expense-reversal' AND CashMoveID="+String(first.reversalCashMoveId));
   assert.deepEqual(e.recordset.map(x=>[x.LedgerEntryID,Number(x.OriginalEventID),Number(x.BalanceAfterMinor)]),[[originalReceipt.LedgerEntryID,Number(originalReceipt.EventID),700]]);
   const restored=await query("SELECT COUNT(*) n, SUM(l.AmountMinor) total FROM dbo.EmployeeExpenseAllocationLine l JOIN dbo.EmployeeExpenseAllocationEvent e ON e.EventID=l.EventID WHERE e.CashMoveID="+String(first.reversalCashMoveId)+" AND l.LineKind=N'restore'");
   assert.equal(Number(restored.recordset[0].total),600);assert.equal(restored.recordset[0].n,3);
   const product=await query("SELECT a.Kind,a.AmountMinor FROM dbo.ProductTargetPayoutAllocation a WHERE PayoutLedgerEntryID="+String(originalReceipt.LedgerEntryID)+" ORDER BY AllocationID");
   assert.deepEqual(product.recordset.map(x=>[x.Kind,Number(x.AmountMinor)]),[['allocate',200],['reverse',200]]);
   await assert.rejects(()=>undo(originalCash,scope,'eeeeeeee-eeee-4eee-8eee-000000000002'));
   const oldJan={...req(23,34,600),scope,businessDayId:82,categoryId:7};await assert.rejects(()=>run(oldJan));
   const newJan={...req(25,34,700),scope,businessDayId:82,categoryId:7};const newPaid=await run(newJan);
   const proof=await query(`SELECT a.AmountMinor FROM dbo.ProductTargetPayoutAllocation a JOIN dbo.TblEmpLedgerEntry l ON l.ID=a.PayoutLedgerEntryID WHERE l.CashMoveID=${newPaid.cashMoveId} AND a.Kind=N'allocate';`);
   assert.deepEqual(proof.recordset.map(x=>Number(x.AmountMinor)),[300]);
   const salary=(await query("SELECT TOP(1) CashMoveID FROM dbo.EmployeeExpenseAllocationEvent WHERE EmpID=28 AND Kind=N'expense'")).recordset[0];
   const ordinary=await undo(salary.CashMoveID,req(26,28).scope,'eeeeeeee-eeee-4eee-8eee-000000000003');
   const ledger=await query("SELECT BalanceAfterMinor FROM dbo.EmployeeExpenseAllocationEvent WHERE CashMoveID="+String(ordinary.reversalCashMoveId));assert.equal(Number(ledger.recordset[0].BalanceAfterMinor),2000);
  }finally{vi.unstubAllEnvs();}
 });
 it('same generic carryover compensation restores original ordinary and product sources only if destination slice unspent',async()=>{
  await query(`
    INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID)
     VALUES(3,36,'2026-12-01',N'credit',N'monthly_salary',10,'2026-12',N'MonthlySalary:2026-12',36);
    DECLARE @salary int=CONVERT(int,SCOPE_IDENTITY());
    INSERT dbo.EmployeeExpenseAllocationSource(TenantID,BranchID,EmpID,PayrollMonth,CreditLedgerEntryID,CreditMinor,Ordinal,OriginalSliceMinor,SourceKind,CostCenter,
     OriginCreditEntryID,OriginBranchID,OriginPayrollMonth,ActorUserID)
    VALUES('${tenant}',3,36,'2026-12',@salary,1000,1,1000,N'monthly_salary',N'ordinary-payroll',@salary,3,'2026-12',7);
    INSERT dbo.TblEmpBranchAssignment VALUES(37,3,1,'2026-01-01',NULL);
    INSERT dbo.TblinvServHead VALUES(404,N'مبيعات',3,7,50,'2026-12-30');
    INSERT dbo.TblinvServDetail VALUES(404,N'مبيعات',N'pro');
    INSERT dbo.ProductTargetEarning VALUES('${tenant}',3,N'مبيعات',404,37,7,'2026-12-30',5000,1000,'11111111-1111-4111-8111-111111111137');
  `);
  vi.stubEnv('EMP_LEDGER_DUAL_WRITE_ENABLED','true');vi.stubEnv('PRODUCT_TARGET_LEDGER_ENABLED','true');vi.stubEnv('PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED','true');
  const productScope={tenantId:tenant,branchId:3,actorUserId:7};
  async function inTx<T>(fn:(tx:sql.Transaction)=>Promise<T>){
    const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try{const r=await fn(tx);await tx.commit();return r;}catch(e){try{await tx.rollback()}catch{}throw e;}
  }
  const p=(empId:number,requestKey:string)=>({tenantId:tenant,userId:7,empId,branchId:3,sourceMonth:'2026-12',destinationMonth:'2027-01',amount:2,expectedSourceBalance:10,expectedDestinationBalance:0,requestKey});
  const reversal=(empId:number,groupId:string,requestId:string)=>({tenantId:tenant,userId:7,empId,branchId:3,sourceMonth:'2026-12',destinationMonth:'2027-01',groupId,requestId,reason:'fixture exact carryover correction'});
  try{
    const before=await totals();
    const g='dddddddd-dddd-4ddd-8ddd-000000000037',c=p(36,g);await inTx(tx=>executeUnifiedCarryoverDraft(tx,c,async()=>{}));
    const u=reversal(36,g,'ffffffff-ffff-4fff-8fff-000000000036');
    const reverse=await inTx(tx=>executeUnifiedCarryoverReversalDraft(tx,u,async()=>{})),again=await inTx(tx=>executeUnifiedCarryoverReversalDraft(tx,u,async()=>{}));
    assert.equal(again.idempotentReplay,true);assert.equal(reverse.destinationEntryId,again.destinationEntryId);
    await assert.rejects(()=>inTx(tx=>executeUnifiedCarryoverDraft(tx,c,async()=>{})));
    const root=await inTx(async tx=>{
      const created=await postProductTargetCredit(tx,productScope,{invType:'مبيعات',invId:404,sourceRequestId:'11111111-1111-4111-8111-111111111137',sourceVersion:1},37);
      if(created.kind!=='credit'||created.replayed)throw Error('Expected new reversible product posting');
      await captureNewProductExpenseSource(tx,productScope,created.posting);return created.posting;
    });
    const productGroup='dddddddd-dddd-4ddd-8ddd-000000000038';await inTx(tx=>executeUnifiedCarryoverDraft(tx,p(37,productGroup),async()=>{}));
    await inTx(tx=>executeUnifiedCarryoverReversalDraft(tx,reversal(37,productGroup,'ffffffff-ffff-4fff-8fff-000000000037'),async()=>{}));
    const claim=await inTx(tx=>readProductClaimBalances(tx,productScope,root,true));
    assert.equal(claim.remaining.get('2026-12'),1000);assert.equal(claim.remaining.get('2027-01')??0,0);assert.equal(claim.paid.get('2027-01')??0,0);
    const counts=await query("SELECT EmpID,COUNT(*) n FROM dbo.TblEmpLedgerEntry WHERE EmpID IN(36,37) AND RefType LIKE N'MonthCarryover:%' GROUP BY EmpID ORDER BY EmpID;");
    assert.deepEqual(counts.recordset.map(x=>[x.EmpID,x.n]),[[36,4],[37,4]]);
    const noCash=await totals();assert.equal(Number(noCash.cash),Number(before.cash));
    // Unrelated later legitimate funding makes total balance sufficient, but
    // neither the consumed nor debt-absorbed original slices can be returned.
    await query(`
      INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID)
      VALUES(3,31,'2027-01-02',N'credit',N'employee_funding',10,'2027-01',N'LaterFixtureFunding',31),
            (3,34,'2027-01-02',N'credit',N'employee_funding',10,'2027-01',N'LaterFixtureFunding',34),
            (3,35,'2027-01-02',N'credit',N'employee_funding',10,'2027-01',N'LaterFixtureFunding',35);
      INSERT dbo.EmployeeExpenseAllocationSource(TenantID,BranchID,EmpID,PayrollMonth,CreditLedgerEntryID,CreditMinor,Ordinal,OriginalSliceMinor,SourceKind,CostCenter,
       OriginCreditEntryID,OriginBranchID,OriginPayrollMonth,ActorUserID)
       SELECT '${tenant}',3,EmpID,'2027-01',ID,1000,1,1000,N'employee_funding',N'employee-funding',ID,3,'2027-01',7
       FROM dbo.TblEmpLedgerEntry WHERE RefType=N'LaterFixtureFunding';
    `);
    await assert.rejects(()=>inTx(tx=>executeUnifiedCarryoverReversalDraft(tx,reversal(31,'dddddddd-dddd-4ddd-8ddd-000000000001','ffffffff-ffff-4fff-8fff-000000000031'),async()=>{})),/already spent or absorbed debt/);
    await assert.rejects(()=>inTx(tx=>executeUnifiedCarryoverReversalDraft(tx,reversal(34,'dddddddd-dddd-4ddd-8ddd-000000000035','ffffffff-ffff-4fff-8fff-000000000034'),async()=>{})),/already spent or absorbed debt/);
    await assert.rejects(()=>inTx(tx=>executeUnifiedCarryoverReversalDraft(tx,reversal(35,'dddddddd-dddd-4ddd-8ddd-000000000036','ffffffff-ffff-4fff-8fff-000000000035'),async()=>{})),/already spent or absorbed debt/);
    assert.deepEqual(await totals(),noCash);
  }finally{vi.unstubAllEnvs();}
 });
 it('canonical daily target/hourly wage mutable source credits produce append-only versions, exact debt after reduction and no extra cash',async()=>{
  await query(`
    CREATE TABLE dbo.TblEmpDailyTarget(ID int PRIMARY KEY,EmpID int,BranchID int,WorkDate date,TargetAmount decimal(12,2));
    CREATE TABLE dbo.TblEmpDailyPayroll(ID int PRIMARY KEY,EmpID int,BranchID int,WorkDate date,DailyWage decimal(12,2),AttendanceID int NULL,Status nvarchar(20),SupersededByPayrollRevisionID int NULL);
    INSERT dbo.TblEmpDailyTarget VALUES(501,38,3,'2026-12-30',0),(502,39,3,'2026-12-30',2);
    INSERT dbo.TblEmpDailyPayroll VALUES(601,38,3,'2026-12-30',0,NULL,N'Generated',NULL);
    INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID)
     VALUES(3,39,'2026-12-30',N'credit',N'target',2,'2026-12',N'TblEmpDailyTarget',502);
  `);
  const scope=req(28,38).scope;
  async function post(kind:'target'|'hourly_wage',amountMinor:number,emp=38){
    const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try{
     const sourceId=kind==='target'?(emp===38?501:502):601;
     const p=new sql.Request(tx).input('id',sql.Int,sourceId).input('amount',sql.Decimal(12,2),amountMinor/100);
     await p.query(kind==='target'?'UPDATE dbo.TblEmpDailyTarget SET TargetAmount=@amount WHERE ID=@id':'UPDATE dbo.TblEmpDailyPayroll SET DailyWage=@amount WHERE ID=@id');
     const outcome=await executeUnifiedOrdinaryCreditRevisionDraft(tx,{scope:{...scope,employeeId:emp},kind,refId:sourceId,workDate:'2026-12-30',desiredMinor:amountMinor,actor:{kind:'payroll-system',userId:null},
       postCanonicalCredit:async(t)=>kind==='target'?syncEmployeeDailyTargetLedgerEntry({dailyTarget:{id:sourceId,empId:emp,branchId:3,workDate:'2026-12-30',targetAmount:amountMinor/100},actorUserId:null,transaction:t}):
        upsertHourlyWageLedgerEntry(db,{payrollId:sourceId,empId:emp,branchId:3,workDate:'2026-12-30',attendanceId:null,dailyWage:amountMinor/100},t)});
     await tx.commit();return outcome;
    }catch(e){try{await tx.rollback()}catch{}throw e;}
  }
  const before=await totals(),target=await post('target',1000),wage=await post('hourly_wage',500);
  assert.equal(target.outcome,'posted');assert.equal(wage.outcome,'posted');
  assert.equal((await post('target',1000)).outcome,'unchanged');
  assert.deepEqual(await totals(),before);
  const initial=(await query("SELECT ID,EntryReason FROM dbo.TblEmpLedgerEntry WHERE EmpID=38 ORDER BY ID")).recordset;
  const targetId=initial.find(x=>x.EntryReason==='target').ID,wageId=initial.find(x=>x.EntryReason==='hourly_wage').ID;
  await run(req(28,38,1200));
  await post('target',400);
  const decreased=(await query("SELECT ID,Amount FROM dbo.TblEmpLedgerEntry WHERE ID="+String(targetId))).recordset[0];
  assert.equal(decreased.ID,targetId);assert.equal(Number(decreased.Amount),4);
  const debt=await run(req(29,38,100));
  const debtR=await query(`SELECT e.SourceStatus,e.BalanceAfterMinor,e.UnreconciledCreditDebtMinor,l.LineKind,l.AmountMinor FROM dbo.EmployeeExpenseAllocationEvent e JOIN dbo.EmployeeExpenseAllocationLine l ON l.EventID=e.EventID WHERE e.CashMoveID=${debt.cashMoveId};`);
  assert.deepEqual(debtR.recordset.map(x=>[x.SourceStatus,Number(x.BalanceAfterMinor),Number(x.UnreconciledCreditDebtMinor),x.LineKind,Number(x.AmountMinor)]),[['balance-reconciliation-required',-400,600,'uncovered-debt',100]]);
  await post('target',900);await post('target',0);
  await post('hourly_wage',800);await post('hourly_wage',0);
  const oldTarget=await query("SELECT COUNT(*) n FROM dbo.TblEmpLedgerEntry WHERE ID="+String(targetId));assert.equal(oldTarget.recordset[0].n,0);
  const oldWage=await query("SELECT ID,IsVoided,Amount FROM dbo.TblEmpLedgerEntry WHERE ID="+String(wageId));assert.deepEqual(oldWage.recordset.map(x=>[x.ID,x.IsVoided,Number(x.Amount)]),[[wageId,true,8]]);
  const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
   const t=await readVersionedOrdinaryCreditEvidence(tx,scope,targetId),w=await readVersionedOrdinaryCreditEvidence(tx,scope,wageId);
   assert.deepEqual([t?.issuedMinor,t?.activeMinor,t?.lastVersion,w?.issuedMinor,w?.activeMinor,w?.lastVersion],[1500,0,4,800,0,3]);
   await tx.commit();
  }catch(e){try{await tx.rollback()}catch{}throw e;}
  const rev=await query("SELECT COUNT(*) n FROM dbo.EmployeeExpenseOrdinaryCreditRevision WHERE EmpID=38 AND ActorKind=N'payroll-system' AND ActorUserID IS NULL");assert.equal(rev.recordset[0].n,7);
  await assert.rejects(()=>post('target',300,39),/unversioned/);
  const historical=await query("SELECT Amount FROM dbo.TblEmpLedgerEntry WHERE EmpID=39");assert.equal(Number(historical.recordset[0].Amount),2);
  const after=await totals();assert.equal(Number(after.cash),Number(before.cash)+2);
  await assert.rejects(()=>query("UPDATE dbo.EmployeeExpenseOrdinaryCreditRevision SET AfterMinor=AfterMinor"));
 });
 it('new direct credits first absorb exact existing debt; negative, zero and later positive availability without extra ledger',async()=>{
  await query(`
    INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID)
     VALUES(3,40,'2026-12-30',N'debit',N'advance',10,'2026-12',N'LegacyDebt',40),
           (3,42,'2026-12-30',N'debit',N'advance',4,'2026-12',N'LegacyDebt',42),
           (3,43,'2026-12-30',N'debit',N'advance',3,'2026-12',N'LegacyDebt',43);
    INSERT dbo.TblEmpDailyTarget VALUES(503,43,3,'2026-12-30',0);
  `);
  async function cashCredit(emp:number,kind:'employee_funding'|'tip',amount:number){
    const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    const s=req(40,emp).scope;
    try{
      await lockUnifiedExpenseCreditScope(tx,s);
      const r=await new sql.Request(tx).input('emp',sql.Int,emp).input('kind',sql.NVarChar(40),kind).input('amount',sql.Decimal(12,2),amount).query(`
        INSERT dbo.TblCashMove(BranchID,ExpINID,PaymentMethodID,BusinessDayID,ShiftMoveID,EmpID,GrandTolal,invDate,invType,inOut,invID)
        VALUES(3,6,1,81,6,@emp,@amount,'2026-12-30',N'ايرادات',N'in',1000);
        DECLARE @cash int=CONVERT(int,SCOPE_IDENTITY());
        INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,CashMoveID,IsVoided,CreatedByUserID)
        VALUES(3,@emp,'2026-12-30',N'credit',@kind,@amount,'2026-12',N'TblCashMove',@cash,@cash,0,7);
        SELECT @cash CashID,CONVERT(int,SCOPE_IDENTITY()) LedgerID;`);
      await captureNewCashCreditSource(tx,s,{ledgerEntryId:r.recordset[0].LedgerID,cashMoveId:r.recordset[0].CashID,kind,amount,actorUserId:7});await tx.commit();
    }catch(e){try{await tx.rollback()}catch{}throw e;}
  }
  await cashCredit(40,'employee_funding',3);await cashCredit(40,'tip',7);
  const creditProof=await query("SELECT SourceKind,InitialBalanceBeforeMinor,InitialBalanceAfterMinor,InitialDebtAbsorbedMinor FROM dbo.EmployeeExpenseAllocationSource WHERE EmpID=40 ORDER BY SourceSliceID");
  assert.deepEqual(creditProof.recordset.map(x=>[x.SourceKind,Number(x.InitialBalanceBeforeMinor),Number(x.InitialBalanceAfterMinor),Number(x.InitialDebtAbsorbedMinor)]),
    [['employee_funding',-1000,-700,300],['tip',-700,0,700]]);
  await cashCredit(40,'employee_funding',5);
  const taken=await run(req(40,40,500));
  const takenProof=await query(`SELECT s.SourceKind,s.InitialDebtAbsorbedMinor,l.AmountMinor,e.BalanceAfterMinor FROM dbo.EmployeeExpenseAllocationEvent e JOIN dbo.EmployeeExpenseAllocationLine l ON l.EventID=e.EventID
    JOIN dbo.EmployeeExpenseAllocationSource s ON s.SourceSliceID=l.SourceSliceID WHERE e.CashMoveID=${taken.cashMoveId};`);
  assert.deepEqual(takenProof.recordset.map(x=>[x.SourceKind,Number(x.InitialDebtAbsorbedMinor),Number(x.AmountMinor),Number(x.BalanceAfterMinor)]),[['employee_funding',0,500,0]]);
  let tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
   const s=req(41,42).scope;await lockUnifiedExpenseCreditScope(tx,s);await new sql.Request(tx).query("INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,CreatedByUserID) VALUES(3,42,'2026-12-30',N'credit',N'monthly_salary',10,'2026-12',N'MonthlySalary:2026-12',42,7)");
   await captureNewMonthlySalarySource(tx,s,{amount:10,postingDate:'2026-12-30',actorUserId:7});await tx.commit();
  }catch(e){try{await tx.rollback()}catch{}throw e;}
  const salary=await run(req(41,42,600));const salaryProof=await query(`SELECT s.InitialDebtAbsorbedMinor,l.AmountMinor FROM dbo.EmployeeExpenseAllocationEvent e JOIN dbo.EmployeeExpenseAllocationLine l ON l.EventID=e.EventID
   JOIN dbo.EmployeeExpenseAllocationSource s ON s.SourceSliceID=l.SourceSliceID WHERE e.CashMoveID=${salary.cashMoveId};`);
  assert.deepEqual(salaryProof.recordset.map(x=>[Number(x.InitialDebtAbsorbedMinor),Number(x.AmountMinor)]),[[400,600]]);
  async function target(amount:number){
   const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);const s=req(42,43).scope;
   try{
    await new sql.Request(tx).input('amount',sql.Decimal(12,2),amount/100).query('UPDATE dbo.TblEmpDailyTarget SET TargetAmount=@amount WHERE ID=503');
    const res=await executeUnifiedOrdinaryCreditRevisionDraft(tx,{scope:s,kind:'target',refId:503,workDate:'2026-12-30',desiredMinor:amount,actor:{kind:'payroll-system',userId:null},
      postCanonicalCredit:t=>syncEmployeeDailyTargetLedgerEntry({dailyTarget:{id:503,empId:43,branchId:3,workDate:'2026-12-30',targetAmount:amount/100},actorUserId:null,transaction:t})});
    await tx.commit();return res;
   }catch(e){try{await tx.rollback()}catch{}throw e;}
  }
  await target(500);await run(req(42,43,200));await target(200);
  await cashCredit(43,'employee_funding',4); // pays exact reopened debt 3, leaves funding 1
  const recovered=await run(req(43,43,100));
  const recoveredProof=await query(`SELECT e.SourceStatus,e.UnreconciledCreditDebtMinor,s.InitialDebtAbsorbedMinor,s.SourceKind,l.AmountMinor
   FROM dbo.EmployeeExpenseAllocationEvent e JOIN dbo.EmployeeExpenseAllocationLine l ON l.EventID=e.EventID JOIN dbo.EmployeeExpenseAllocationSource s ON s.SourceSliceID=l.SourceSliceID
   WHERE e.CashMoveID=${recovered.cashMoveId};`);
  assert.deepEqual(recoveredProof.recordset.map(x=>[x.SourceStatus,Number(x.UnreconciledCreditDebtMinor),Number(x.InitialDebtAbsorbedMinor),x.SourceKind,Number(x.AmountMinor)]),[['allocated',0,300,'employee_funding',100]]);
 });
 it('fresh retail credit into old debt keeps only net amount payable; expense reversal restores paid claim but not noncash initial debt offset',async()=>{
  await query(`
   INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID)
    VALUES(3,41,'2026-12-30',N'debit',N'advance',6,'2026-12',N'LegacyDebt',41);
   INSERT dbo.TblEmpBranchAssignment VALUES(41,3,1,'2026-01-01',NULL);
   INSERT dbo.TblExpINCat VALUES(9,'${tenant}',N'مصروفات');INSERT dbo.TblExpCatEmpMap VALUES(9,41,N'advance',1);
   INSERT dbo.TblinvServHead VALUES(405,N'مبيعات',3,7,50,'2026-12-30');
   INSERT dbo.TblinvServDetail VALUES(405,N'مبيعات',N'pro');
   INSERT dbo.ProductTargetEarning VALUES('${tenant}',3,N'مبيعات',405,41,7,'2026-12-30',5000,1000,'11111111-1111-4111-8111-111111111141');
  `);
  vi.stubEnv('PRODUCT_TARGET_LEDGER_ENABLED','true');vi.stubEnv('PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED','true');
  const productScope={tenantId:tenant,branchId:3,actorUserId:7};
  async function inTx<T>(fn:(tx:sql.Transaction)=>Promise<T>){const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);try{const r=await fn(tx);await tx.commit();return r;}catch(e){try{await tx.rollback()}catch{}throw e;}}
  try{
   const root=await inTx(async tx=>{
    const created=await postProductTargetCredit(tx,productScope,{invType:'مبيعات',invId:405,sourceRequestId:'11111111-1111-4111-8111-111111111141',sourceVersion:1},41);
    if(created.kind!=='credit'||created.replayed)throw Error('Expected product root');
    await captureNewProductExpenseSource(tx,productScope,created.posting);return created.posting;
   });
   let claim=await inTx(tx=>readProductClaimBalances(tx,productScope,root,true));
   assert.equal(claim.remaining.get('2026-12'),400);assert.equal(claim.noncashDebtOffsets.get('2026-12'),600);assert.equal(claim.paid.get('2026-12')??0,0);
   const receipt=await run({...req(44,41,400),categoryId:9});
   claim=await inTx(tx=>readProductClaimBalances(tx,productScope,root,true));assert.equal(claim.remaining.get('2026-12'),0);assert.equal(claim.paid.get('2026-12'),400);
   const reversed=await inTx(tx=>executeUnifiedExpenseReversalDraft(tx,{scope:req(44,41).scope,actorUserId:7,originalCashMoveId:receipt.cashMoveId,requestId:'eeeeeeee-eeee-4eee-8eee-000000000044',reason:'fixture retail expense correction',
    authorize:async()=>{},verifyOperationalContext:async()=>{},postCanonicalReverse:async t=>{
      const q=await new sql.Request(t).input('cash',sql.Int,receipt.cashMoveId).query(`
       INSERT dbo.TblCashMove(BranchID,ExpINID,PaymentMethodID,BusinessDayID,ShiftMoveID,EmpID,GrandTolal,invDate,invType,inOut,invID,ReversalOfCashMoveId)
       SELECT BranchID,ExpINID,PaymentMethodID,BusinessDayID,ShiftMoveID,EmpID,-GrandTolal,invDate,invType,inOut,invID+20000,ID FROM dbo.TblCashMove WHERE ID=@cash;
       DECLARE @undo int=CONVERT(int,SCOPE_IDENTITY());UPDATE dbo.TblCashMove SET IsReversed=1 WHERE ID=@cash;
       UPDATE dbo.TblEmpLedgerEntry SET IsVoided=1 WHERE CashMoveID=@cash AND IsVoided=0;SELECT @undo ID,@@ROWCOUNT Voids;`);
       return{reversalCashMoveId:Number(q.recordset[0].ID),ledgerVoidedCount:Number(q.recordset[0].Voids)};
    }}));
   assert.equal(reversed.replayed,false);
   claim=await inTx(tx=>readProductClaimBalances(tx,productScope,root,true));
   assert.equal(claim.remaining.get('2026-12'),400);assert.equal(claim.noncashDebtOffsets.get('2026-12'),600);assert.equal(claim.paid.get('2026-12')??0,0);
   await run({...req(45,41,100),categoryId:9});claim=await inTx(tx=>readProductClaimBalances(tx,productScope,root,true));
   assert.equal(claim.remaining.get('2026-12'),300);assert.equal(claim.noncashDebtOffsets.get('2026-12'),600);assert.equal(claim.paid.get('2026-12'),100);
  }finally{vi.unstubAllEnvs();}
 });

 it('stable mapped employee income uses the real funding sync once; debt first, exact replay, ambiguous or foreign mapping rollback',async()=>{
  await query(`
    ALTER TABLE dbo.TblExpINCat ADD CatName nvarchar(200) NULL;
    ALTER TABLE dbo.TblExpCatEmpMap ADD ID int IDENTITY;
    ALTER TABLE dbo.TblEmp ADD EmpName nvarchar(100) NULL;
    ALTER TABLE dbo.TblCashMove ADD IsEmployeePayrollIncome bit NULL;
  `);
  await query(`
    INSERT dbo.TblEmp(EmpID,TenantId,EmpName) VALUES(44,'${tenant}',N'Fixture worker');
    INSERT dbo.TblExpINCat(ExpINID,TenantId,ExpINType,CatName) VALUES(101,'${tenant}',N'ايرادات',N'موظف ثابت'),(102,'${tenant}',N'ايرادات',N'سد غير مؤكد'),(103,'${tenant}',N'ايرادات',N'foreign'),(104,'${other}',N'ايرادات',N'foreign category');
    INSERT dbo.TblExpCatEmpMap(ExpINID,EmpID,TxnKind,IsActive) VALUES(101,44,N'revenue',1),(103,22,N'revenue',1);
    INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,IsVoided)
    VALUES(3,44,'2026-12-30',N'debit',N'advance',3,'2026-12',0);
  `);
  const scope={tenantId:tenant,branchId:3,categoryId:101,businessDate:'2026-12-30'};
  const work=async<T>(f:(tx:sql.Transaction)=>Promise<T>)=>{const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);try{const out=await f(tx);await tx.commit();return out;}catch(e){try{await tx.rollback();}catch{}throw e;}};
  const cash=await work(async tx=>{
    const p=await prepareMappedEmployeeIncomeDraft(tx,scope);
    assert.equal(p?.scope.employeeId,44);
    const q=await new sql.Request(tx).query(`
       INSERT dbo.TblCashMove(BranchID,ExpINID,PaymentMethodID,BusinessDayID,ShiftMoveID,GrandTolal,invDate,invType,inOut,invID)
       OUTPUT INSERTED.ID VALUES(3,101,1,81,6,10,'2026-12-30',N'ايرادات',N'in',801);`);
    const id=Number(q.recordset[0].ID);
    const result=await syncEmployeeFundingFromCashMove(tx,id,{createdByUserId:7,force:true});
    assert.equal(result.outcome,'inserted');
    await completeMappedEmployeeIncomeDraft(tx,p,{cashMoveId:id,amount:10,actorUserId:7,replay:false,outcome:result.outcome});
    return id;
  });
  const result=await work(async tx=>completeMappedEmployeeIncomeDraft(tx,await prepareMappedEmployeeIncomeDraft(tx,scope),{cashMoveId:cash,amount:10,actorUserId:7,replay:true}));
  assert.equal(result.outcome,'unchanged_replay');
  await assert.rejects(()=>work(tx=>assertNoDirectUnifiedExpenseMutationDraft(tx,cash)));
  const before=await query("SELECT COUNT(*) n FROM dbo.EmployeeExpenseAllocationSource WHERE EmpID=44");
  assert.equal(before.recordset[0].n,1);
  await work(async tx=>{
    await assert.rejects(()=>prepareMappedEmployeeIncomeDraft(tx,{...scope,categoryId:102}));
    await assert.rejects(()=>prepareMappedEmployeeIncomeDraft(tx,{...scope,categoryId:103}));
    await assert.rejects(()=>prepareMappedEmployeeIncomeDraft(tx,{...scope,categoryId:104}));
  });
  await query("INSERT dbo.TblExpCatEmpMap(ExpINID,EmpID,TxnKind,IsActive) VALUES(101,44,N'revenue',1)");
  await assert.rejects(()=>work(tx=>prepareMappedEmployeeIncomeDraft(tx,scope)));
  const source=await query("SELECT OriginalSliceMinor,InitialDebtAbsorbedMinor FROM dbo.EmployeeExpenseAllocationSource WHERE EmpID=44");
  assert.deepEqual(source.recordset.map(r=>[Number(r.OriginalSliceMinor),Number(r.InitialDebtAbsorbedMinor)]),[[1000,300]]);
  await run(req(101,44,700));
  const out=await query("SELECT BalanceAfterMinor,SourceStatus FROM dbo.EmployeeExpenseAllocationEvent WHERE EmpID=44");
  assert.deepEqual(out.recordset.map(r=>[Number(r.BalanceAfterMinor),r.SourceStatus]),[[0,'allocated']]);
 });

 it('canonical product credit reversal retires claim without erasing exact paid withdrawal or adding another ledger debit',async()=>{
  await query(`
   ALTER TABLE dbo.ProductTargetEarningReversalProof ADD ReversalKind nvarchar(30) NULL,MutationFingerprint varchar(64) NULL;
  `);
  await query(`
   INSERT dbo.TblEmp(EmpID,TenantId,EmpName) VALUES(45,'${tenant}',N'Fixture return');
   INSERT dbo.TblEmpBranchAssignment VALUES(45,3,1,'2026-01-01',NULL);
   INSERT dbo.TblExpINCat(ExpINID,TenantId,ExpINType,CatName) VALUES(105,'${tenant}',N'مصروفات',N'fixture expense');
   INSERT dbo.TblExpCatEmpMap(ExpINID,EmpID,TxnKind,IsActive) VALUES(105,45,N'advance',1);
   INSERT dbo.TblinvServHead VALUES(406,N'مبيعات',3,7,50,'2026-12-30');
   INSERT dbo.TblinvServDetail VALUES(406,N'مبيعات',N'pro');
   INSERT dbo.ProductTargetEarning VALUES('${tenant}',3,N'مبيعات',406,45,7,'2026-12-30',5000,1000,'11111111-1111-4111-8111-111111111145');
  `);
  vi.stubEnv('PRODUCT_TARGET_LEDGER_ENABLED','true');vi.stubEnv('PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED','true');
  const productScope={tenantId:tenant,branchId:3,actorUserId:7};
  const key={invType:'مبيعات',invId:406,sourceRequestId:'11111111-1111-4111-8111-111111111145',sourceVersion:1 as const} as const;
  const op={requestId:'11111111-1111-4111-8111-222222222245',mutationFingerprint:'a'.repeat(64)};
  async function inTx<T>(fn:(tx:sql.Transaction)=>Promise<T>){const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);try{const r=await fn(tx);await tx.commit();return r;}catch(e){try{await tx.rollback()}catch{}throw e;}}
  try{
   const root=await inTx(async tx=>{
     const created=await postProductTargetCredit(tx,productScope,key,45);
     if(created.kind!=='credit'||created.replayed)throw Error('Expected product root');
     await captureNewProductExpenseSource(tx,productScope,created.posting);return created.posting;
   });
   await run({...req(106,45,300),categoryId:105});
   const before=await totals();
   await inTx(async tx=>{
    await new sql.Request(tx).input('root',sql.Int,root.PostingID).input('request',sql.UniqueIdentifier,op.requestId).input('fp',sql.VarChar(64),op.mutationFingerprint).query(`
     INSERT dbo.ProductTargetEarningReversalProof(ProofID,OriginalPostingID,TenantID,BranchID,InvType,InvID,SourceRequestID,SourceVersion,ReversalRequestID,ActorUserID,ReversalBusinessDate,EarnedMinor,ReversalKind,MutationFingerprint)
     VALUES(900,@root,'${tenant}',3,N'مبيعات',406,'11111111-1111-4111-8111-111111111145',1,@request,7,'2026-12-30',1000,N'full_void',@fp);`);
    const plan=await prepareUnifiedProductCreditReversalDraft(tx,productScope,root);
    assert.equal(plan.deficitMinor,300);
    const reversal=await postProductTargetReversal(tx,productScope,key,op);assert.equal(reversal.replayed,false);
    await captureUnifiedProductCreditReversalDraft(tx,productScope,root,reversal.posting,plan);
   });
   const claim=await inTx(tx=>readProductClaimBalances(tx,productScope,root,true));
   assert.equal(claim.remaining.get('2026-12'),0);assert.equal(claim.paid.get('2026-12'),300);assert.equal(claim.reversalDeficitMinor,300);
   const report=await inTx(tx=>readUnifiedEmployeePartnerCostCenterDraft(tx,productScope,'2026-12',45));
   if(report.state!=='proof-only')throw Error('Expected live-period report');
   assert.equal(report.retailCashPaidMinor,300);assert.equal(report.retailReversalDeficitMinor,300);assert.equal(report.accrual.state,'proved');if(report.accrual.state!=='proved')throw Error('Expected exact accrual');assert.equal(report.accrual.productNetMinor,0);
   assert.equal(report.attributionReview,false);
   const proofMap=await inTx(tx=>readUnifiedPartnerProjectionProofDraft(tx,productScope,'2026-12',[45]));
   assert.deepEqual(proofMap.get(45),{month:'2026-12',ordinaryAccruedMinor:0,productNetMinor:0,cashMinor:300,retailCashPaidMinor:300,retailSettlementCreditsMinor:0,retailSettlementDebitsMinor:0,attributionReview:false});
   await assert.rejects(()=>inTx(tx=>readUnifiedPartnerProjectionProofDraft(tx,productScope,'2026-12',[22])));
   assert.equal((await inTx(tx=>readUnifiedPartnerProjectionProofDraft(tx,productScope,'2026-11',[45]))).size,0);
   const projected=projectUnifiedPartnerBucketsDraft({month:'2026-12',salaryMinor:0,combinedTargetMinor:0,advanceMinor:300,payoutMinor:0,
    allocatedRetailAdvanceMinor:300,allocatedRetailPayoutMinor:0,settlementCreditsMinor:0,settlementDebitsMinor:0,legacyRetailSettlementCreditsMinor:0,legacyRetailSettlementDebitsMinor:0},
    {month:'2026-12',ordinaryAccruedMinor:report.accrual.ordinaryAccruedMinor,productNetMinor:report.accrual.productNetMinor,cashMinor:report.cashMinor,
     retailCashPaidMinor:report.retailCashPaidMinor,retailSettlementCreditsMinor:report.retailSettlementCreditsMinor,retailSettlementDebitsMinor:report.retailSettlementDebitsMinor,attributionReview:report.attributionReview});
   assert.deepEqual(projected,{ordinaryAccruedMinor:0,ordinaryTargetMinor:0,advanceMinor:0,payoutMinor:0,settlementCreditsMinor:0,settlementDebitsMinor:0});
   const after=await totals();assert.equal(Number(after.cash),Number(before.cash));assert.equal(Number(after.debits),Number(before.debits)+1);
   const replay=await inTx(tx=>postProductTargetReversal(tx,productScope,key,op));assert.equal(replay.replayed,true);
   assert.deepEqual(await totals(),after);
   await run({...req(107,45,100),categoryId:105});
   const extra=await query("SELECT SourceStatus,UnreconciledCreditDebtMinor,BalanceAfterMinor FROM dbo.EmployeeExpenseAllocationEvent WHERE EmpID=45 AND Kind=N'expense' ORDER BY EventID DESC");
   assert.deepEqual([extra.recordset[0].SourceStatus,Number(extra.recordset[0].UnreconciledCreditDebtMinor),Number(extra.recordset[0].BalanceAfterMinor)],['balance-reconciliation-required',300,-400]);
  }finally{vi.unstubAllEnvs();}
 });

 it('linked cash credit compensation retires funding and tip exactly once, restores debt, never adds employee debit',async()=>{
   await query("ALTER TABLE dbo.TblCashMove ADD invTime nvarchar(50) NULL,ClientID int NULL,Notes nvarchar(max) NULL");
   const linked=await query("SELECT ID,EmpID FROM dbo.TblCashMove WHERE EmpID=44 AND inOut=N'in' UNION ALL SELECT c.ID,c.EmpID FROM dbo.TblCashMove c JOIN dbo.TblEmpLedgerEntry l ON l.CashMoveID=c.ID WHERE c.EmpID=40 AND l.EntryReason=N'tip'");
   assert.equal(linked.recordset.length,2);
   async function inTx<T>(fn:(tx:sql.Transaction)=>Promise<T>){const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);try{const r=await fn(tx);await tx.commit();return r;}catch(e){try{await tx.rollback()}catch{}throw e;}}
   for(const row of linked.recordset){
    const before=await totals();
    const input={tenantId:tenant,branchId:3,cashMoveId:Number(row.ID),actorUserId:7,idempotencyKey:'fixture-credit-return:'+row.ID,reason:'fixture exact income reversal',authorize:async()=>{},verifyOperationalContext:async()=>{}};
    const result=await inTx(tx=>executeUnifiedCashCreditReversalDraft(tx,{...input,postCanonicalReverse:async()=>{
     if(Number(row.EmpID)===40)return postLegacyCapturedIncomeReturnDraft(tx,input);
     const e=await new sql.Request(tx).input('cash',sql.Int,row.ID).query(`
       INSERT dbo.TblCashMove(BranchID,ExpINID,PaymentMethodID,BusinessDayID,ShiftMoveID,GrandTolal,invDate,invType,inOut,invID,ReversalOfCashMoveId)
       SELECT BranchID,ExpINID,PaymentMethodID,BusinessDayID,ShiftMoveID,-GrandTolal,invDate,invType,inOut,invID+30000,ID FROM dbo.TblCashMove WHERE ID=@cash;
       DECLARE @undo int=CONVERT(int,SCOPE_IDENTITY());UPDATE dbo.TblCashMove SET IsReversed=1 WHERE ID=@cash;
       UPDATE dbo.TblEmpLedgerEntry SET IsVoided=1 WHERE CashMoveID=@cash AND IsVoided=0;SELECT @undo ID,@@ROWCOUNT Voids;`);
     return{reversalCashMoveId:Number(e.recordset[0].ID),ledgerVoidedCount:Number(e.recordset[0].Voids)};
    }}));
    assert.equal(result?.ledgerVoidedCount,1);assert.equal(result?.idempotentReplay,false);
    const after=await totals();assert.equal(Number(after.cash),Number(before.cash)+1);assert.equal(Number(after.debits),Number(before.debits));
    const replay=await inTx(tx=>executeUnifiedCashCreditReversalDraft(tx,{...input,postCanonicalReverse:async()=>{throw Error('must not replay cash');}}));
    assert.deepEqual(replay,{...result,idempotentReplay:true});
    await assert.rejects(()=>inTx(tx=>executeUnifiedCashCreditReversalDraft(tx,{...input,idempotencyKey:'different',postCanonicalReverse:async()=>{throw Error('must not post');}})));
    assert.deepEqual(await totals(),after);
    const current=await query(`SELECT SUM(CASE WHEN EntryDirection=N'credit' THEN Amount ELSE -Amount END) Balance FROM dbo.TblEmpLedgerEntry WHERE EmpID=${Number(row.EmpID)} AND IsVoided=0`);
    assert.equal(Number(current.recordset[0].Balance),row.EmpID===44?-10:-7);
   }
   await run(req(108,44,100));
   const p=await query("SELECT TOP(1) BalanceAfterMinor,UnreconciledCreditDebtMinor,SourceStatus FROM dbo.EmployeeExpenseAllocationEvent WHERE EmpID=44 AND Kind=N'expense' ORDER BY EventID DESC");
   assert.deepEqual([Number(p.recordset[0].BalanceAfterMinor),Number(p.recordset[0].UnreconciledCreditDebtMinor),p.recordset[0].SourceStatus],[-1100,1000,'balance-reconciliation-required']);
 });

 it('actual canonical attendance case evidence commits before durable mocked notice, exact replay and failed accounting never send',async()=>{
  await query("ALTER TABLE dbo.TblEmpLateDeductionCase ADD Status nvarchar(40) NULL,LateMinutes int NULL,NotifiedFinalAt datetime2 NULL,UpdatedAt datetime2 NULL");
  await query(`
    INSERT dbo.TblEmp(EmpID,TenantId,EmpName) VALUES(46,'${tenant}',N'fixture attendance');
    INSERT dbo.TblEmpAttendance(ID,EmpID,BranchID) VALUES(93,46,3);
    INSERT dbo.TblEmpLateDeductionCase(CaseID,EmpID,BranchID,WorkDate,AttendanceID,Amount,LedgerEntryID,Status,LateMinutes)
    VALUES(193,46,3,'2026-12-30',93,NULL,NULL,N'pending_manager',20);
    INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,CreatedByUserID)
    VALUES(3,46,'2026-12-30',N'credit',N'monthly_salary',10,'2026-12',N'MonthlySalary:2026-12',46,7);
    INSERT dbo.EmployeeExpenseAllocationSource(TenantID,BranchID,EmpID,PayrollMonth,CreditLedgerEntryID,CreditMinor,Ordinal,OriginalSliceMinor,SourceKind,CostCenter,OriginCreditEntryID,OriginBranchID,OriginPayrollMonth,ActorUserID)
    SELECT '${tenant}',3,46,'2026-12',ID,1000,1,1000,N'monthly_salary',N'ordinary-payroll',ID,3,'2026-12',7
    FROM dbo.TblEmpLedgerEntry WHERE EmpID=46;`);
  const key={empId:46,branchId:3,workDate:'2026-12-30'},context={tenantId:tenant,actor:{kind:'user' as const,userId:7}};
  let attempts=0;
  async function runCase(amount:number,extra=false){
   const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
   try{
    const scope=await prepareUnifiedLateCaseScopeDraft(tx,key,context);
    const out=await runUnifiedLateCaseDraft(tx,scope,key,context,async writer=>{
     let ledger:number|null=null;
     if(amount>0){
       const result=await upsertLateDeductionLedgerEntry(writer,{empId:46,branchId:3,workDate:key.workDate,attendanceId:93,amount,lateMinutes:20,kind:'manager_decision',createdByUserId:7});
       ledger=result.ledgerEntryId;
     }else await voidLateDeductionLedgerEntry(writer,{attendanceId:93,branchId:3,voidReason:'fixture exact cancel'});
     await writer.request().input('amount',sql.Decimal(12,2),amount||null).input('ledger',sql.Int,ledger).input('status',sql.NVarChar(40),amount?'manager_applied':'cancelled').query("UPDATE dbo.TblEmpLateDeductionCase SET Amount=@amount,LedgerEntryID=@ledger,Status=@status WHERE CaseID=193");
     if(amount)await writer.deferNotice?.({caseId:193,empId:46,branchId:3,event:'manager_decision',text:'fixture notice '+amount});
     if(extra)await writer.request().query("INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth) VALUES(3,46,'2026-12-30',N'credit',N'bonus',1,'2026-12')");
     return ledger;
    });
    // Canonical case callback never receives a provider sender.
    await tx.commit();return out;
   }catch(e){try{await tx.rollback()}catch{}throw e;}
  }
  const initial=await runCase(2);assert.equal(initial.noticeIds.length,1);assert.equal(attempts,0);
  const sender=async(p:{metadata:Record<string,unknown>})=>{attempts++;const r=await query("SELECT Amount FROM dbo.TblEmpLateDeductionCase WHERE CaseID=193");assert.equal(Number(r.recordset[0].Amount),attempts===1?2:3);assert.ok(p.metadata.noticeId);return{sent:attempts===1};};
  assert.deepEqual(await dispatchUnifiedAttendanceNoticeDraft(db,initial.noticeIds[0],sender),{attempted:true,state:'sent'});
  assert.deepEqual(await dispatchUnifiedAttendanceNoticeDraft(db,initial.noticeIds[0],sender),{attempted:false});assert.equal(attempts,1);
  const replay=await runCase(2);assert.equal(replay.noticeIds.length,0);assert.equal(attempts,1);
  await assert.rejects(()=>runCase(4,true),/extra ledger|unrelated ledger/);assert.equal(attempts,1);
  const counts=await query("SELECT COUNT(*) n FROM dbo.EmployeeExpenseAttendanceNotice WHERE EmpID=46");assert.equal(counts.recordset[0].n,1);
  const later=await runCase(3);assert.equal(later.noticeIds.length,1);
  assert.deepEqual(await dispatchUnifiedAttendanceNoticeDraft(db,later.noticeIds[0],sender),{attempted:true,state:'uncertain'});
  assert.deepEqual(await dispatchUnifiedAttendanceNoticeDraft(db,later.noticeIds[0],sender),{attempted:false});assert.equal(attempts,2);
  const pending=await runCase(4);assert.equal(pending.noticeIds.length,1);
  const cancel=await runCase(0);assert.equal(cancel.noticeIds.length,0);
  assert.deepEqual(await dispatchUnifiedAttendanceNoticeDraft(db,pending.noticeIds[0],sender),{attempted:false});assert.equal(attempts,2);
  const skipped=await query('SELECT NoticeState FROM dbo.EmployeeExpenseAttendanceNotice WHERE NoticeID='+pending.noticeIds[0]);assert.equal(skipped.recordset[0].NoticeState,'skipped');
  const rev=await query("SELECT BeforeMinor,AfterMinor FROM dbo.EmployeeExpensePayrollDeductionRevision WHERE EmpID=46 ORDER BY RevisionNumber");
  assert.deepEqual(rev.recordset.map(r=>[Number(r.BeforeMinor),Number(r.AfterMinor)]),[[0,200],[200,300],[300,400],[400,0]]);
  const final=await query("SELECT SUM(CASE WHEN EntryDirection=N'credit' THEN Amount ELSE -Amount END) Balance FROM dbo.TblEmpLedgerEntry WHERE EmpID=46 AND IsVoided=0");assert.equal(Number(final.recordset[0].Balance),10);
 });

 it('manual additional target is one ordinary noncash credit, exact hidden request replay and fresh second intent',async()=>{
  await query(`
   INSERT dbo.TblEmp(EmpID,TenantId,EmpName) VALUES(47,'${tenant}',N'fixture bonus');
   INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID)
   VALUES(3,47,'2026-12-30',N'debit',N'advance',3,'2026-12',N'LegacyDebt',47);`);
  const scope=req(109,47).scope,base={requestKey:'bonus-intent-47A',workDate:'2026-12-30',amountMinor:1000,actorUserId:7,notes:'fixture manual bonus'};
  async function inTx<T>(fn:(tx:sql.Transaction)=>Promise<T>){const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);try{const r=await fn(tx);await tx.commit();return r;}catch(e){try{await tx.rollback()}catch{}throw e;}}
  const before=await totals(),first=await inTx(tx=>postAdditionalTargetSourceDraft(tx,scope,base));
  assert.equal(first.idempotentReplay,false);assert.equal(first.newDayTargetTotal,10);assert.equal(first.monthTargetTotalAfter,10);
  const replay=await inTx(tx=>postAdditionalTargetSourceDraft(tx,scope,base));assert.deepEqual(replay,{...first,idempotentReplay:true});
  await assert.rejects(()=>inTx(tx=>postAdditionalTargetSourceDraft(tx,scope,{...base,amountMinor:1001})));
  const second=await inTx(tx=>postAdditionalTargetSourceDraft(tx,scope,{...base,requestKey:'bonus-intent-47B',amountMinor:200}));
  assert.equal(second.previousDayTargetTotal,10);assert.equal(second.newDayTargetTotal,12);assert.notEqual(first.ledgerEntryId,second.ledgerEntryId);
  assert.equal((await totals()).cash,before.cash);
  const proof=await query("SELECT SourceKind,OriginalSliceMinor,InitialDebtAbsorbedMinor FROM dbo.EmployeeExpenseAllocationSource WHERE EmpID=47 ORDER BY SourceSliceID");
  assert.deepEqual(proof.recordset.map(r=>[r.SourceKind,Number(r.OriginalSliceMinor),Number(r.InitialDebtAbsorbedMinor)]),[['bonus',1000,300],['bonus',200,0]]);
  await run(req(109,47,900));
  const result=await query("SELECT BalanceAfterMinor,SourceStatus FROM dbo.EmployeeExpenseAllocationEvent WHERE EmpID=47 AND Kind=N'expense'");
  assert.deepEqual(result.recordset.map(r=>[Number(r.BalanceAfterMinor),r.SourceStatus]),[[0,'allocated']]);
  await assert.rejects(()=>query("UPDATE dbo.EmployeeExpenseManualTargetRequest SET AmountMinor=AmountMinor"));
 });
});
