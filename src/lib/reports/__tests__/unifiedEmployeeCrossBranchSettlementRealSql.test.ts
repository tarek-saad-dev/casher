import {afterAll,beforeAll,describe,it,expect,vi} from 'vitest';
import sql from 'mssql';
import {randomUUID} from 'node:crypto';
const c=vi.hoisted(()=>({pool:null as import('mssql').ConnectionPool|null,id:10000}));
vi.mock('server-only',()=>({}));
vi.mock('@/lib/employeeLedgerConfig',()=>({isEmployeeLedgerDualWriteEnabled:()=>true}));
vi.mock('@/lib/db',async()=>{const m=(await import('mssql')).default;return {sql:m,getPool:async()=>{if(!c.pool)throw Error('fixture DB absent');return c.pool;},allocateInvID:async()=>++c.id};});
vi.mock('@/lib/branch/repository',()=>({listActiveBranches:async()=>[{branchId:1,branchCode:'CAMP_CAESAR',branchName:'Camp',lifecycleStatus:'LIVE'},{branchId:2,branchCode:'GLEEM',branchName:'Gleem',lifecycleStatus:'LIVE'}]}));
import {postProductTargetCredit,readProductPostingById} from '@/lib/services/productTargetLedgerService';
import {readProductClaimBalances} from '@/lib/services/productTargetClaimRolloverService';
import {prepareUnifiedProductCreditReversalDraft} from '../unifiedEmployeeProductCreditReversalDraft';
import {captureNewProductExpenseSource} from '../unifiedEmployeeProductBridgeDraft';
import {readUnifiedEmployeeExpenseDraftSources} from '../unifiedEmployeeExpenseSqlDraft';
import {readUnifiedEmployeePartnerCostCenterDraft} from '../unifiedEmployeePartnerCostCenterSqlDraft';
import {executeUnifiedCrossBranchSettlementDraft,executeUnifiedCrossBranchSettlementReversalDraft} from '../unifiedEmployeeCrossBranchSettlementSqlDraft';
const tenant='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const enabled=process.env.CASHER_UNIFIED_EXPENSE_DRAFT_FIXTURE==='1';
const p=(empId=10,amount=8)=>({tenantId:tenant,empId,sourceBranchId:1,destBranchId:2,amount,settlementDate:'2026-12-20',payrollMonth:'2026-12',
 settlementType:'cash_transfer' as const,cashConfirmed:true,paymentMethodId:5,sourceBusinessDayId:101,destBusinessDayId:202,createdByUserId:12,idempotencyKey:randomUUID()});
const q=(s:string)=>c.pool!.request().query(s);
async function inTx<T>(run:(tx:sql.Transaction)=>Promise<T>){const tx=new sql.Transaction(c.pool!);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);try{const r=await run(tx);await tx.commit();return r;}catch(e){try{await tx.rollback()}catch{}throw e;}}
async function counts(){return (await q("SELECT (SELECT COUNT(*) FROM dbo.TblEmpBranchSettlement) Headers,(SELECT COUNT(*) FROM dbo.TblCashMove) Cash,(SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry) Ledger,(SELECT COUNT(*) FROM dbo.EmployeeExpenseAllocationEvent) Evidence")).recordset[0];}
describe.skipIf(!enabled)('actual cross-branch four legs and unified immutable source evidence, disposable only',()=>{
 beforeAll(async()=>{
  const password=process.env.CASHER_UNIFIED_EXPENSE_DRAFT_PASSWORD;
  if(!password||process.env.CASHER_UNIFIED_EXPENSE_NETWORK_NONE!=='1')throw Error('Isolated fixture required');
  c.pool=await new sql.ConnectionPool({server:'127.0.0.1',port:1433,database:'CasherUnifiedSettlementSmoke',user:'sa',password,options:{encrypt:false,trustServerCertificate:true},pool:{max:6}}).connect();
  const marker=await q("SELECT DB_NAME() AS Name,ID FROM dbo.CasherFixtureMarker");
  if(marker.recordset[0]?.Name!=='CasherUnifiedSettlementSmoke'||marker.recordset[0]?.ID!==972)throw Error('Wrong isolated fixture');
  await q(`
   CREATE TABLE dbo.TreasuryMovementRegistry(CashMoveId int,Kind nvarchar(50),TransferGroupKey nvarchar(100));
   CREATE TABLE dbo.Tenant(TenantId uniqueidentifier PRIMARY KEY,Status nvarchar(20));
   CREATE TABLE dbo.Location(LegacyBranchId int,TenantId uniqueidentifier,Status nvarchar(20));
   CREATE TABLE dbo.TblBranch(BranchID int PRIMARY KEY,IsActive bit);
   CREATE TABLE dbo.TblEmp(EmpID int PRIMARY KEY,TenantId uniqueidentifier,isActive bit);
   CREATE TABLE dbo.TblSettingValues(Name nvarchar(100),Value nvarchar(100));
   CREATE TABLE dbo.TblPaymentMethods(PaymentID int PRIMARY KEY,TenantId uniqueidentifier);
   CREATE TABLE dbo.TblNewDay(ID int PRIMARY KEY,BranchID int,NewDay date,Status bit);
   CREATE TABLE dbo.TblExpCatEmpMap(ExpINID int,EmpID int,TxnKind nvarchar(20),IsActive bit);
   CREATE TABLE dbo.TblExpINCat(ExpINID int IDENTITY PRIMARY KEY,TenantId uniqueidentifier,CatName nvarchar(200),ExpINType nvarchar(20));
   CREATE TABLE dbo.TblCashMove(ID int IDENTITY PRIMARY KEY,invID int,invType nvarchar(20),invDate date,invTime nvarchar(50),ClientID int NULL,ExpINID int NULL,GrandTolal decimal(12,2),inOut nvarchar(3),Notes nvarchar(max),ShiftMoveID int NULL,PaymentMethodID int,EmpID int NULL,BranchID int,BusinessDayID int,IsReversed bit DEFAULT 0,ReversalOfCashMoveId int NULL);
   CREATE TABLE dbo.TblEmpLedgerEntry(ID int IDENTITY PRIMARY KEY,BranchID int,EmpID int,EntryDate date,EntryDirection nvarchar(10),EntryReason nvarchar(50),Amount decimal(12,2),PayrollMonth nvarchar(7),RefType nvarchar(80),RefID int NULL,CashMoveID int NULL,AttendanceID int NULL,Notes nvarchar(500),IsVoided bit,CreatedByUserID int NULL,CreatedAt datetime2 NULL);
   CREATE UNIQUE INDEX UX_FixtureActiveLedgerRefReason ON dbo.TblEmpLedgerEntry(RefType,RefID,EntryReason) WHERE IsVoided=0 AND RefType IS NOT NULL AND RefID IS NOT NULL;
   CREATE TABLE dbo.TblEmpBranchSettlement(SettlementID bigint IDENTITY PRIMARY KEY,EmpID int,SourceBranchID int,DestBranchID int,Amount decimal(12,2),SettlementType nvarchar(40),SettlementDate date,Notes nvarchar(500),SourceBusinessDayID int,DestBusinessDayID int,IdempotencyKey nvarchar(80) UNIQUE,CreatedByUserID int,SourceCashMoveID int NULL,DestCashMoveID int NULL,SourceLedgerEntryID int NULL,DestLedgerEntryID int NULL,IsVoided bit DEFAULT 0,VoidReason nvarchar(500) NULL,VoidedAt datetime2 NULL,VoidedByUserID int NULL,ReversalOfSettlementID bigint NULL);
   INSERT dbo.Tenant VALUES('${tenant}',N'active'),('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',N'active');
   INSERT dbo.Location VALUES(1,'${tenant}',N'active'),(2,'${tenant}',N'active');INSERT dbo.TblBranch VALUES(1,1),(2,1);
   INSERT dbo.TblSettingValues VALUES(N'SplitClearingMethodID',N'7');
   INSERT dbo.TblEmp VALUES(10,'${tenant}',1),(11,'${tenant}',1),(12,'${tenant}',1),(13,'${tenant}',1);
   INSERT dbo.TblPaymentMethods VALUES(5,'${tenant}'),(6,'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),(7,'${tenant}');
   INSERT dbo.TblNewDay VALUES(101,1,'2026-12-20',1),(202,2,'2026-12-20',1);
   INSERT dbo.TblCashMove(invID,invType,invDate,GrandTolal,inOut,PaymentMethodID,BranchID,BusinessDayID) VALUES(1,N'ايرادات','2026-12-20',20,N'in',5,1,101);
   INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,IsVoided) VALUES
    (1,10,'2026-12-20',N'credit',N'monthly_salary',20,'2026-12',0),(1,10,'2026-12-20',N'credit',N'employee_funding',4,'2026-12',0),(2,10,'2026-12-20',N'debit',N'advance',8,'2026-12',0),
    (1,11,'2026-12-20',N'credit',N'monthly_salary',20,'2026-12',0),(2,11,'2026-12-20',N'debit',N'advance',8,'2026-12',0),
    (1,12,'2026-12-20',N'debit',N'advance',8,'2026-12',0),(2,12,'2026-12-20',N'debit',N'advance',8,'2026-12',0);
   INSERT dbo.EmployeeExpenseAllocationSource(TenantID,BranchID,EmpID,PayrollMonth,CreditLedgerEntryID,CreditMinor,Ordinal,OriginalSliceMinor,SourceKind,CostCenter,
    OriginCreditEntryID,OriginBranchID,OriginPayrollMonth,ActorUserID)
   SELECT '${tenant}',1,10,'2026-12',ID,CONVERT(bigint,Amount*100),1,CONVERT(bigint,Amount*100),EntryReason,CASE EntryReason WHEN N'monthly_salary' THEN N'ordinary-payroll' ELSE N'employee-funding' END,ID,1,'2026-12',12
   FROM dbo.TblEmpLedgerEntry WHERE EmpID=10 AND BranchID=1 AND EntryDirection=N'credit';
  `);
 },60000);
 afterAll(async()=>{await c.pool?.close()});
 it('canonical caller transaction commits all four legs and exact debt absorption; retry and reverse return same real cash/debt',async()=>{
  const command=p(),before=await counts(),r=await inTx(tx=>executeUnifiedCrossBranchSettlementDraft(tx,command,async()=>{}));
  expect((await counts())).toEqual({Headers:before.Headers+1,Cash:before.Cash+2,Ledger:before.Ledger+2,Evidence:before.Evidence+2});
  const repeat=await inTx(tx=>executeUnifiedCrossBranchSettlementDraft(tx,command,async()=>{}));expect(repeat).toEqual({settlementId:r.settlementId,idempotentReplay:true});
  await expect(inTx(tx=>executeUnifiedCrossBranchSettlementDraft(tx,{...command,amount:7},async()=>{}))).rejects.toThrow();
  const sources=await q(`SELECT s.CostCenter,s.OriginBranchID,s.OriginalSliceMinor,SUM(CASE WHEN l.LineKind=N'reduce' THEN l.AmountMinor ELSE 0 END) Reduced
   FROM dbo.EmployeeExpenseAllocationSource s JOIN dbo.EmployeeExpenseAllocationLine l ON l.SourceSliceID=s.SourceSliceID
   WHERE s.BranchID=2 AND s.EmpID=10 GROUP BY s.SourceSliceID,s.CostCenter,s.OriginBranchID,s.OriginalSliceMinor ORDER BY s.SourceSliceID;`);
  expect(sources.recordset.map(x=>[x.CostCenter,x.OriginBranchID,Number(x.OriginalSliceMinor),Number(x.Reduced)])).toEqual([['employee-funding',1,400,400],['ordinary-payroll',1,400,400]]);
  const reversal={tenantId:tenant,empId:10,sourceBranchId:1,destBranchId:2,payrollMonth:'2026-12',groupId:command.idempotencyKey,requestId:randomUUID(),settlementId:r.settlementId,userId:12,
    settlementDate:'2026-12-20',sourceBusinessDayId:101,destBusinessDayId:202,voidReason:'fixture exact cash return',authorizedBranchIds:[1,2],cashConfirmed:true as const};
  const undo=await inTx(tx=>executeUnifiedCrossBranchSettlementReversalDraft(tx,reversal,async()=>{}));
  expect(await inTx(tx=>executeUnifiedCrossBranchSettlementReversalDraft(tx,reversal,async()=>{}))).toEqual({...undo,idempotentReplay:true});
  expect(await counts()).toEqual({Headers:before.Headers+2,Cash:before.Cash+4,Ledger:before.Ledger+4,Evidence:before.Evidence+4});
  const balances=await q("SELECT BranchID,SUM(CASE WHEN EntryDirection=N'credit' THEN Amount ELSE -Amount END) Balance FROM dbo.TblEmpLedgerEntry WHERE EmpID=10 AND IsVoided=0 GROUP BY BranchID ORDER BY BranchID;");
  expect(balances.recordset.map(x=>[x.BranchID,Number(x.Balance)])).toEqual([[1,24],[2,-8]]);
  const cash=await q("SELECT BranchID,SUM(CASE WHEN inOut=N'in' THEN GrandTolal ELSE -GrandTolal END) Balance FROM dbo.TblCashMove GROUP BY BranchID ORDER BY BranchID;");
  expect(cash.recordset.map(x=>[x.BranchID,Number(x.Balance)])).toEqual([[1,20],[2,0]]);
  await expect(inTx(tx=>executeUnifiedCrossBranchSettlementDraft(tx,command,async()=>{}))).rejects.toThrow();
 });
 it('missing source, negative source, foreign method and evidence failure leave all four canonical posts rolled back',async()=>{
  const before=await counts();
  await expect(inTx(tx=>executeUnifiedCrossBranchSettlementDraft(tx,p(11),async()=>{}))).rejects.toThrow();
  await expect(inTx(tx=>executeUnifiedCrossBranchSettlementDraft(tx,p(12),async()=>{}))).rejects.toThrow();
  await expect(inTx(tx=>executeUnifiedCrossBranchSettlementDraft(tx,{...p(),paymentMethodId:6},async()=>{}))).rejects.toThrow();
  await q("EXEC(N'CREATE TRIGGER dbo.FixtureSettlementEvidenceFail ON dbo.EmployeeExpenseAllocationEvent AFTER INSERT AS THROW 51995, ''fixture rollback'', 1;')");
  try{await expect(inTx(tx=>executeUnifiedCrossBranchSettlementDraft(tx,p(),async()=>{}))).rejects.toThrow();}finally{await q("DROP TRIGGER dbo.FixtureSettlementEvidenceFail");}
  expect(await counts()).toEqual(before);
 });
 it('retail cross-branch source stays original branch, negative debt offset is not paid/ordinary cost, exact return restores root claim',async()=>{
  await q(`
   CREATE TABLE dbo.TblEmpBranchAssignment(EmpID int,BranchID int,IsActive bit,EffectiveFrom date,EffectiveTo date NULL);
   CREATE TABLE dbo.TblinvServHead(invID int,invType nvarchar(20),BranchID int,UserID int,GrandTotal decimal(10,2),invDate date);
   CREATE TABLE dbo.TblinvServDetail(invID int,invType nvarchar(20),ProType nvarchar(20));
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
   INSERT dbo.TblEmpBranchAssignment VALUES(13,1,1,'2026-01-01',NULL);
   INSERT dbo.TblinvServHead VALUES(601,N'مبيعات',1,12,50,'2026-12-20');
   INSERT dbo.TblinvServDetail VALUES(601,N'مبيعات',N'pro');
   INSERT dbo.ProductTargetEarning VALUES('${tenant}',1,N'مبيعات',601,13,12,'2026-12-20',5000,1000,'bbbbbbbb-bbbb-4bbb-8bbb-111111111113');
   INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,IsVoided)
    VALUES(1,13,'2026-12-20',N'credit',N'employee_funding',2,'2026-12',N'FixtureFunding',13,0),(2,13,'2026-12-20',N'debit',N'advance',6,'2026-12',N'FixtureOldDebt',13,0);
   INSERT dbo.EmployeeExpenseAllocationSource(TenantID,BranchID,EmpID,PayrollMonth,CreditLedgerEntryID,CreditMinor,Ordinal,OriginalSliceMinor,SourceKind,CostCenter,
    OriginCreditEntryID,OriginBranchID,OriginPayrollMonth,ActorUserID)
    SELECT '${tenant}',1,13,'2026-12',ID,200,1,200,N'employee_funding',N'employee-funding',ID,1,'2026-12',12
    FROM dbo.TblEmpLedgerEntry WHERE EmpID=13 AND EntryReason=N'employee_funding';
  `);
  vi.stubEnv('PRODUCT_TARGET_LEDGER_ENABLED','true');vi.stubEnv('PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED','true');
  const productScope={tenantId:tenant,branchId:1,actorUserId:12};
  try{
   const root=await inTx(async tx=>{
    const created=await postProductTargetCredit(tx,productScope,{invType:'مبيعات',invId:601,sourceRequestId:'bbbbbbbb-bbbb-4bbb-8bbb-111111111113',sourceVersion:1},13);
    if(created.kind!=='credit'||created.replayed)throw Error('Expected new original branch product credit');
    await captureNewProductExpenseSource(tx,productScope,created.posting);return created.posting;
   });
   const before=await counts(),command=p(13,6),created=await inTx(tx=>executeUnifiedCrossBranchSettlementDraft(tx,command,async()=>{}));
   expect(await counts()).toEqual({Headers:before.Headers+1,Cash:before.Cash+2,Ledger:before.Ledger+2,Evidence:before.Evidence+2});
   const refs=await q('SELECT RefType FROM dbo.TblEmpLedgerEntry WHERE RefID='+created.settlementId+" AND EntryReason=N'settlement' ORDER BY ID");expect(refs.recordset.map(x=>x.RefType)).toEqual(['EmpBranchSettlement:source','EmpBranchSettlement:dest']);
   const claim=await inTx(tx=>readProductClaimBalances(tx,productScope,root,true));
   expect(claim.remaining.get('2026-12')).toBe(600);expect(claim.noncashDebtOffsets.get('2026-12')).toBe(400);expect(claim.paid.get('2026-12')??0).toBe(0);
   const incoming=await inTx(tx=>readUnifiedEmployeeExpenseDraftSources(tx,{tenantId:tenant,employeeId:13,branchId:2,payrollMonth:'2026-12'},12,new Map()));
   expect(incoming.map(s=>[s.costCenter,s.originScope?.branchId,s.originalSliceMinor,s.netCapacityMinor])).toEqual([['employee-funding',1,200,0],['retail-product',1,400,0]]);
   const report=await inTx(tx=>readUnifiedEmployeePartnerCostCenterDraft(tx,productScope,'2026-12',13));
   if(report.state!=='proof-only')throw Error('Expected original branch report proof');
   expect(report.accrual).toEqual({state:'proved',ordinaryAccruedMinor:0,productNetMinor:1000});
   expect(report.retailCashPaidMinor).toBe(0);expect(report.retailNoncashDebtOffsetMinor).toBe(400);expect(report.retailSettlementDebitsMinor).toBe(400);expect(report.retailSettlementCreditsMinor).toBe(0);expect(report.attributionReview).toBe(false);expect(report.expenses).toEqual([]);
   const noPayout=await q("SELECT (SELECT COUNT(*) FROM dbo.ProductTargetPayoutAllocation) n,(SELECT COUNT(*) FROM dbo.ProductTargetClaimRollover) moves");
   expect(noPayout.recordset[0]).toEqual({n:0,moves:0});
   await expect(inTx(tx=>executeUnifiedCrossBranchSettlementDraft(tx,p(13,1),async()=>{}))).rejects.toThrow();
   await expect(inTx(tx=>prepareUnifiedProductCreditReversalDraft(tx,productScope,root))).rejects.toThrow(/transfer lineage/);
   const reversal={tenantId:tenant,empId:13,sourceBranchId:1,destBranchId:2,payrollMonth:'2026-12',groupId:command.idempotencyKey,requestId:randomUUID(),settlementId:created.settlementId,userId:12,
    settlementDate:'2026-12-20',sourceBusinessDayId:101,destBusinessDayId:202,voidReason:'fixture retail debt return',authorizedBranchIds:[1,2],cashConfirmed:true as const};
   const undone=await inTx(tx=>executeUnifiedCrossBranchSettlementReversalDraft(tx,reversal,async()=>{}));
   expect(await inTx(tx=>executeUnifiedCrossBranchSettlementReversalDraft(tx,reversal,async()=>{}))).toEqual({...undone,idempotentReplay:true});
   const restored=await inTx(tx=>readProductClaimBalances(tx,productScope,root,true));
   expect(restored.remaining.get('2026-12')).toBe(1000);expect(restored.noncashDebtOffsets.get('2026-12')??0).toBe(0);expect(restored.paid.get('2026-12')??0).toBe(0);
   expect(await counts()).toEqual({Headers:before.Headers+2,Cash:before.Cash+4,Ledger:before.Ledger+4,Evidence:before.Evidence+4});
   const balances=await q("SELECT BranchID,SUM(CASE WHEN EntryDirection=N'credit' THEN Amount ELSE -Amount END) Balance FROM dbo.TblEmpLedgerEntry WHERE EmpID=13 AND IsVoided=0 GROUP BY BranchID ORDER BY BranchID");
   expect(balances.recordset.map(x=>[x.BranchID,Number(x.Balance)])).toEqual([[1,12],[2,-6]]);
  }finally{vi.unstubAllEnvs();}
 });
});
