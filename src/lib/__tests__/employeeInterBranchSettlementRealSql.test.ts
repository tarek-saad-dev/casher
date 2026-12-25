import {afterAll,beforeAll,beforeEach,describe,expect,it,vi} from 'vitest';
import mssql from 'mssql';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
const c=vi.hoisted(()=>({pool:null as import('mssql').ConnectionPool|null,id:1000}));
vi.mock('server-only',()=>({}));
vi.mock('@/lib/employeeLedgerConfig',()=>({isEmployeeLedgerDualWriteEnabled:()=>true}));
vi.mock('@/lib/db',async()=>{const m=(await import('mssql')).default;return {sql:m,getPool:async()=>{if(!c.pool)throw Error('fixture pool not open');return c.pool;},allocateInvID:async()=>++c.id};});
vi.mock('@/lib/branch/repository',()=>({listActiveBranches:async()=>[{branchId:1,branchCode:'CAMP_CAESAR',branchName:'Camp',lifecycleStatus:'LIVE'},{branchId:2,branchCode:'GLEEM',branchName:'Gleem',lifecycleStatus:'LIVE'}]}));
vi.mock('@/lib/services/employeeLedgerService',async()=>{const sql=(await import('mssql')).default;return {
getEmployeeBranchBalance:vi.fn(),validateLedgerMonth:()=>null,getEmployeeMonthlyBranchBalance:async(emp:number,branch:number,month:string,tx?:import('mssql').Transaction)=>{
const request=tx?new sql.Request(tx):c.pool!.request();const result=await request.input('emp',sql.Int,emp).input('branch',sql.Int,branch).input('month',sql.NVarChar(7),month).query("SELECT COALESCE(SUM(CASE WHEN EntryDirection=N'credit' THEN Amount ELSE -Amount END),0) AS balance FROM dbo.TblEmpLedgerEntry WHERE EmpID=@emp AND BranchID=@branch AND PayrollMonth=@month AND IsVoided=0");
return Number(result.recordset[0].balance);
}};});
import {employeeCashSettlement} from '@/lib/treasury/professionalCashInProofSql';
import {scopedRecordedSettlementSql} from '@/lib/treasury/scopedRecordedSettlementSql';
import {setCashMoveReversalColumnsCacheForTests} from '@/lib/treasury/liveCashMoveSql';
import {assertSingleMovementCanChange} from '@/apps/treasury/internal/assertSingleMovementCanChange';
import {deleteCashMoveWithLinkedLedgerEntries,deleteCashMoveHard} from '@/lib/services/cashMoveHardDeleteService';
import {executeInterBranchSettlement,voidInterBranchSettlement} from '@/lib/services/employeeLedgerInterBranchSettlementService';
const tenant='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const fixture=()=>({empId:10,tenantId:tenant,sourceBranchId:1,destBranchId:2,amount:800,settlementDate:'2026-10-15',payrollMonth:'2026-10',settlementType:'cash_transfer' as const,cashConfirmed:true,paymentMethodId:5,sourceBusinessDayId:101,destBusinessDayId:202,createdByUserId:12,idempotencyKey:randomUUID()});
const enabled=process.env.EMP_SETTLEMENT_DISPOSABLE==='1';
describe.skipIf(!enabled)('employee settlement actual disposable SQL transaction',()=>{
beforeAll(async()=>{
const password=process.env.EMP_SETTLEMENT_DISPOSABLE_PASSWORD;
if(!password)throw Error('fixture-only password absent');
c.pool=await new mssql.ConnectionPool({server:'127.0.0.1',port:1433,database:'CasherEmployeeSettlementSmoke',user:'sa',password,options:{encrypt:false,trustServerCertificate:true},pool:{max:6}}).connect();
const db=await c.pool.request().query('SELECT DB_NAME() AS db');if(db.recordset[0].db!=='CasherEmployeeSettlementSmoke')throw Error('wrong database');
await c.pool.request().query(`
CREATE TABLE dbo.TreasuryMovementRegistry(CashMoveId int,Kind nvarchar(50),TransferGroupKey nvarchar(100));
CREATE TABLE dbo.Tenant(TenantId uniqueidentifier PRIMARY KEY,Status nvarchar(20));
CREATE TABLE dbo.Location(LegacyBranchId int,TenantId uniqueidentifier,Status nvarchar(20));
CREATE TABLE dbo.TblEmp(EmpID int PRIMARY KEY,TenantId uniqueidentifier,isActive bit);
CREATE TABLE dbo.TblSettingValues(Name nvarchar(100),Value nvarchar(100));
CREATE TABLE dbo.TblPaymentMethods(PaymentID int PRIMARY KEY,TenantId uniqueidentifier);
CREATE TABLE dbo.TblNewDay(ID int PRIMARY KEY,BranchID int,NewDay date,Status bit);
CREATE TABLE dbo.TblShiftMove(ID int PRIMARY KEY);
CREATE TABLE dbo.TblExpCatEmpMap(ExpINID int,EmpID int,TxnKind nvarchar(20),IsActive bit);
CREATE TABLE dbo.TblExpINCat(ExpINID int IDENTITY PRIMARY KEY,TenantId uniqueidentifier,CatName nvarchar(200),ExpINType nvarchar(20));
CREATE TABLE dbo.TblCashMove(ID int IDENTITY PRIMARY KEY,invID int,invType nvarchar(20),invDate date,invTime nvarchar(50),ClientID int NULL,ExpINID int NULL,GrandTolal decimal(12,2),inOut nvarchar(3),Notes nvarchar(max),ShiftMoveID int NULL,PaymentMethodID int,EmpID int NULL,BranchID int,BusinessDayID int,IsReversed bit DEFAULT 0,ReversalOfCashMoveId int NULL);
CREATE TABLE dbo.TblEmpLedgerEntry(ID int IDENTITY PRIMARY KEY,BranchID int,EmpID int,EntryDate date,EntryDirection nvarchar(10),EntryReason nvarchar(50),Amount decimal(12,2),PayrollMonth nvarchar(7),RefType nvarchar(80),RefID int NULL,CashMoveID int NULL,AttendanceID int NULL,Notes nvarchar(500),IsVoided bit,CreatedByUserID int,CreatedAt datetime2);
CREATE TABLE dbo.TblEmpBranchSettlement(SettlementID bigint IDENTITY PRIMARY KEY,EmpID int,SourceBranchID int,DestBranchID int,Amount decimal(12,2),SettlementType nvarchar(40),SettlementDate date,Notes nvarchar(500),SourceBusinessDayID int,DestBusinessDayID int,IdempotencyKey nvarchar(80) UNIQUE,CreatedByUserID int,SourceCashMoveID int NULL,DestCashMoveID int NULL,SourceLedgerEntryID int NULL,DestLedgerEntryID int NULL,IsVoided bit DEFAULT 0,VoidReason nvarchar(500) NULL,VoidedAt datetime2 NULL,VoidedByUserID int NULL,ReversalOfSettlementID bigint NULL);
INSERT dbo.Tenant VALUES('${tenant}',N'active'),('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',N'active');
INSERT dbo.Location VALUES(1,'${tenant}',N'active'),(2,'${tenant}',N'active');
INSERT dbo.TblSettingValues VALUES(N'SplitClearingMethodID',N'7');
INSERT dbo.TblEmp VALUES(10,'${tenant}',1); INSERT dbo.TblPaymentMethods VALUES(5,'${tenant}'),(6,'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),(7,'${tenant}');
INSERT dbo.TblNewDay VALUES(101,1,'2026-10-15',1),(202,2,'2026-10-15',1);
`);
for(const block of readFileSync('db/migrations/add-emp-ledger-entry-active-ref-unique.sql','utf8').split(/^GO\s*$/im))if(block.trim())await c.pool.request().batch(block);
const index=await c.pool.request().query("SELECT name,is_unique FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblEmpLedgerEntry') AND name=N'UX_TblEmpLedgerEntry_ActiveRefReason'");
expect(index.recordset).toEqual([{name:'UX_TblEmpLedgerEntry_ActiveRefReason',is_unique:true}]);
},60000);
afterAll(async()=>{await c.pool?.close();});
beforeEach(async()=>{
await c.pool!.request().query(`
DELETE dbo.TblEmpBranchSettlement; DELETE dbo.TblEmpLedgerEntry; DELETE dbo.TblCashMove; DELETE dbo.TblExpINCat;
UPDATE dbo.TblNewDay SET Status=1; UPDATE dbo.Location SET TenantId='${tenant}' WHERE LegacyBranchId=2;
INSERT dbo.TblCashMove(invID,invType,invDate,GrandTolal,inOut,PaymentMethodID,BranchID,BusinessDayID) VALUES(1,N'ايرادات','2026-10-15',1200,N'in',5,1,101);
INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,IsVoided) VALUES(1,10,'2026-10-15',N'credit',N'wage',3000,'2026-10',0),(2,10,'2026-10-15',N'debit',N'advance',800,'2026-10',0);
`);
});
async function verifySettlementReports(s:{settlementId:number;destCashMoveId:number|null},expected:boolean){
 setCashMoveReversalColumnsCacheForTests(true);
 try{
  const rows=await c.pool!.request().input('tenantId',mssql.UniqueIdentifier,tenant).input('cash',mssql.Int,s.destCashMoveId).query("SELECT CASE WHEN ("+employeeCashSettlement+") THEN 1 ELSE 0 END proven FROM dbo.TblCashMove cm WHERE cm.ID=@cash");
  expect(rows.recordset).toEqual([{proven:expected?1:0}]);
  const rec=await c.pool!.request().input('tenantId',mssql.UniqueIdentifier,tenant).input('branchId',mssql.Int,2).input('sourceBranchId',mssql.Int,1).input('settlementId',mssql.BigInt,s.settlementId).input('receiptId',mssql.Int,s.destCashMoveId).input('receiptCents',mssql.BigInt,80000).query(scopedRecordedSettlementSql('cm.BranchID=@branchId'));
  expect(rec.recordset.length).toBe(expected?1:0);
 }finally{setCashMoveReversalColumnsCacheForTests(null);}
}
const counts=async()=>{const q=await c.pool!.request().query('SELECT (SELECT COUNT(*) FROM dbo.TblEmpBranchSettlement) AS headers,(SELECT COUNT(*) FROM dbo.TblCashMove) AS cash,(SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry) AS ledger');return q.recordset[0];};
it('conserves and links four actual posts, then exact replay changes no rows',async()=>{const p=fixture();const r=await executeInterBranchSettlement(p);expect(r).toMatchObject({sourceBalanceAfter:2200,destBalanceAfter:0,totalBefore:2200,totalAfter:2200});
expect(await counts()).toEqual({headers:1,cash:3,ledger:4});
const linked=await c.pool!.request().query(`SELECT o.GrandTolal AS outAmount,i.GrandTolal AS inAmount,o.inOut AS outDirection,i.inOut AS inDirection,d.EntryDirection AS debit,c.EntryDirection AS credit,d.CashMoveID AS debitCash,c.CashMoveID AS creditCash,o.ID AS sourceCash,i.ID AS destCash FROM dbo.TblEmpBranchSettlement h JOIN dbo.TblCashMove o ON o.ID=h.SourceCashMoveID JOIN dbo.TblCashMove i ON i.ID=h.DestCashMoveID JOIN dbo.TblEmpLedgerEntry d ON d.ID=h.SourceLedgerEntryID JOIN dbo.TblEmpLedgerEntry c ON c.ID=h.DestLedgerEntryID`);
expect(linked.recordset[0]).toMatchObject({outAmount:800,inAmount:800,outDirection:'out',inDirection:'in',debit:'debit',credit:'credit'});expect(linked.recordset[0].debitCash).toBe(linked.recordset[0].sourceCash);expect(linked.recordset[0].creditCash).toBe(linked.recordset[0].destCash);
const refs=await c.pool!.request().query("SELECT RefType,EntryDirection,RefID FROM dbo.TblEmpLedgerEntry WHERE EntryReason=N'settlement' ORDER BY EntryDirection DESC");expect(refs.recordset).toEqual([{RefType:'EmpBranchSettlement:source',EntryDirection:'debit',RefID:r.settlementId},{RefType:'EmpBranchSettlement:dest',EntryDirection:'credit',RefID:r.settlementId}]);
await verifySettlementReports(r,true);expect(await executeInterBranchSettlement(p)).toMatchObject({settlementId:r.settlementId,idempotentReplay:true});await expect(executeInterBranchSettlement({...p,amount:700})).rejects.toThrow();expect(await counts()).toEqual({headers:1,cash:3,ledger:4});});
it('fails closed on insufficient liquidity, wrong method, closed day and foreign target without changing rows',async()=>{await c.pool!.request().query('UPDATE dbo.TblCashMove SET GrandTolal=799.99');await expect(executeInterBranchSettlement(fixture())).rejects.toThrow();await expect(executeInterBranchSettlement({...fixture(),paymentMethodId:6})).rejects.toThrow();await expect(executeInterBranchSettlement({...fixture(),paymentMethodId:7})).rejects.toThrow();await c.pool!.request().query('UPDATE dbo.TblCashMove SET GrandTolal=1200; UPDATE dbo.TblNewDay SET Status=0 WHERE ID=202');await expect(executeInterBranchSettlement(fixture())).rejects.toThrow();await c.pool!.request().query("UPDATE dbo.TblNewDay SET Status=1; UPDATE dbo.Location SET TenantId='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' WHERE LegacyBranchId=2");await expect(executeInterBranchSettlement(fixture())).rejects.toThrow();expect(await counts()).toEqual({headers:0,cash:1,ledger:2});});
it('serializes competing requests so at most one full settlement commits',async()=>{const results=await Promise.allSettled([executeInterBranchSettlement(fixture()),executeInterBranchSettlement(fixture())]);expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);expect(await counts()).toEqual({headers:1,cash:3,ledger:4});},30000);
it('concurrent identical replay commits at most one header and both requests identify it',async()=>{const p=fixture();const results=await Promise.allSettled([executeInterBranchSettlement(p),executeInterBranchSettlement(p)]);const good=results.filter(r=>r.status==='fulfilled');expect(good.length).toBeGreaterThan(0);expect(await counts()).toEqual({headers:1,cash:3,ledger:4});const replay=await executeInterBranchSettlement(p);expect(replay.idempotentReplay).toBe(true);expect(await counts()).toEqual({headers:1,cash:3,ledger:4});},30000);
it('reverses only the complete linked cash and employee settlement and replays reversal',async()=>{
 const posted=await executeInterBranchSettlement(fixture());
 const command={settlementId:posted.settlementId,tenantId:tenant,authorizedBranchIds:[1,2],cashConfirmed:true,settlementDate:'2026-10-15',voidReason:'confirmed return',voidedByUserId:12,sourceBusinessDayId:101,destBusinessDayId:202};
 await expect(voidInterBranchSettlement({...command,authorizedBranchIds:[1]})).rejects.toThrow();expect(await counts()).toEqual({headers:1,cash:3,ledger:4});
 const undone=await voidInterBranchSettlement(command);expect(await counts()).toEqual({headers:2,cash:5,ledger:6});
 const reverseRefs=await c.pool!.request().input('id',mssql.Int,undone.reversalSettlementId).query("SELECT BranchID,EntryDirection,RefType FROM dbo.TblEmpLedgerEntry WHERE RefID=@id AND EntryReason=N'settlement' ORDER BY BranchID");
 expect(reverseRefs.recordset).toEqual([{BranchID:1,EntryDirection:'credit',RefType:'EmpBranchSettlement:dest'},{BranchID:2,EntryDirection:'debit',RefType:'EmpBranchSettlement:source'}]);
 const balance=await c.pool!.request().query("SELECT BranchID,SUM(CASE WHEN EntryDirection=N'credit' THEN Amount ELSE -Amount END) AS balance FROM dbo.TblEmpLedgerEntry GROUP BY BranchID ORDER BY BranchID");
 expect(balance.recordset).toEqual([{BranchID:1,balance:3000},{BranchID:2,balance:-800}]);expect(await voidInterBranchSettlement(command)).toEqual(undone);expect(await counts()).toEqual({headers:2,cash:5,ledger:6});
 });
it('blocks edits/deletes of every linked cash leg, even via generic hard-delete',async()=>{const posted=await executeInterBranchSettlement(fixture());for(const id of [posted.sourceCashMoveId!,posted.destCashMoveId!]) {
 const tx=new mssql.Transaction(c.pool!);await tx.begin();try{await expect(assertSingleMovementCanChange(tx,id)).rejects.toMatchObject({statusCode:409});}finally{await tx.rollback();}
 const hard=new mssql.Transaction(c.pool!);await hard.begin();try{await expect(deleteCashMoveWithLinkedLedgerEntries(hard,id)).rejects.toThrow();}finally{await hard.rollback();}
 }expect(await counts()).toEqual({headers:1,cash:3,ledger:4});});
it('combined guard differentiates ordinary, canonical deduction and employee settlement legs',async()=>{
 const posted=await executeInterBranchSettlement(fixture());
 const results=await c.pool!.request().query(`INSERT dbo.TblExpINCat(TenantId,CatName,ExpINType) VALUES('${tenant}',N'معادلة',N'ايرادات'); DECLARE @cat int=SCOPE_IDENTITY(); INSERT dbo.TblCashMove(invID,invType,invDate,GrandTolal,inOut,PaymentMethodID,BranchID,BusinessDayID,ExpINID) OUTPUT INSERTED.ID VALUES(51,N'ايرادات','2026-10-15',15,N'in',5,1,101,@cat);`);
 const deduction=Number(results.recordset[0].ID);
 const ordinary=Number((await c.pool!.request().query('SELECT ID FROM dbo.TblCashMove WHERE invID=1')).recordset[0].ID);
 const tx=new mssql.Transaction(c.pool!);await tx.begin();try{
  await expect(assertSingleMovementCanChange(tx,ordinary)).resolves.toBeUndefined();
  await expect(assertSingleMovementCanChange(tx,deduction)).rejects.toMatchObject({name:'DeductionSingleMovementChangeError',statusCode:409});
  await expect(assertSingleMovementCanChange(tx,posted.sourceCashMoveId!)).rejects.toMatchObject({statusCode:409});
 }finally{await tx.rollback();}
 expect(await counts()).toEqual({headers:1,cash:4,ledger:4});
});
it('rolls back all legs on a forced second ledger failure',async()=>{await c.pool!.request().query("ALTER TABLE dbo.TblEmpLedgerEntry ADD CONSTRAINT FixtureFailDest CHECK (EntryReason<>N'settlement' OR BranchID<>2)");try{await expect(executeInterBranchSettlement(fixture())).rejects.toThrow();expect(await counts()).toEqual({headers:0,cash:1,ledger:2});}finally{await c.pool!.request().query('ALTER TABLE dbo.TblEmpLedgerEntry DROP CONSTRAINT FixtureFailDest');}});
it('global unique index still rejects duplicate ordinary and typed-direction refs',async()=>{
 const p=await executeInterBranchSettlement(fixture());const q=c.pool!.request();
 await q.query("INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,IsVoided) VALUES(1,10,'2026-10-15',N'credit',N'wage',1,'2026-10',N'FixtureUniqueOrdinary',999,0)");
 await expect(c.pool!.request().query("INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,IsVoided) VALUES(2,10,'2026-10-15',N'credit',N'wage',1,'2026-10',N'FixtureUniqueOrdinary',999,0)")).rejects.toThrow();
 await expect(c.pool!.request().input('id',mssql.Int,p.settlementId).query("INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,IsVoided) VALUES(2,10,'2026-10-15',N'debit',N'settlement',800,'2026-10',N'EmpBranchSettlement:source',@id,0)")).rejects.toThrow();
});
it('rejects a mixed legacy/typed pair during replay and reversal without new rows',async()=>{
 const p=fixture(),posted=await executeInterBranchSettlement(p);
 await c.pool!.request().input('id',mssql.Int,posted.sourceLedgerEntryId).query("UPDATE dbo.TblEmpLedgerEntry SET RefType=N'EmpBranchSettlement' WHERE ID=@id");
 await verifySettlementReports(posted,false);
 await expect(executeInterBranchSettlement(p)).rejects.toThrow();
 await expect(voidInterBranchSettlement({settlementId:posted.settlementId,tenantId:tenant,authorizedBranchIds:[1,2],cashConfirmed:true,settlementDate:'2026-10-15',voidReason:'QA',voidedByUserId:12,sourceBusinessDayId:101,destBusinessDayId:202})).rejects.toThrow();
 expect(await counts()).toEqual({headers:1,cash:3,ledger:4});
});
it('replays and reverses a proven historical same-ref pair on the branch-scoped index, leaves it untouched',async()=>{
 // Test-only alternate deployed index shape; old historical records are not rewritten in production.
 await c.pool!.request().query("DROP INDEX UX_TblEmpLedgerEntry_ActiveRefReason ON dbo.TblEmpLedgerEntry;CREATE UNIQUE INDEX UX_TblEmpLedgerEntry_ActiveRefReason_Branch ON dbo.TblEmpLedgerEntry(BranchID,RefType,RefID,EntryReason) WHERE IsVoided=0 AND RefType IS NOT NULL AND RefID IS NOT NULL");
 try{
  const p=fixture(),posted=await executeInterBranchSettlement(p);
  await c.pool!.request().input('id',mssql.Int,posted.settlementId).query("UPDATE dbo.TblEmpLedgerEntry SET RefType=N'EmpBranchSettlement' WHERE RefID=@id AND EntryReason=N'settlement'");
  await verifySettlementReports(posted,true);expect(await executeInterBranchSettlement(p)).toMatchObject({settlementId:posted.settlementId,idempotentReplay:true});
  const undone=await voidInterBranchSettlement({settlementId:posted.settlementId,tenantId:tenant,authorizedBranchIds:[1,2],cashConfirmed:true,settlementDate:'2026-10-15',voidReason:'QA',voidedByUserId:12,sourceBusinessDayId:101,destBusinessDayId:202});
  const original=await c.pool!.request().input('id',mssql.Int,posted.settlementId).query("SELECT RefType,IsVoided FROM dbo.TblEmpLedgerEntry WHERE RefID=@id AND EntryReason=N'settlement'");
  expect(original.recordset).toEqual([{RefType:'EmpBranchSettlement',IsVoided:false},{RefType:'EmpBranchSettlement',IsVoided:false}]);
  const rev=await c.pool!.request().input('id',mssql.Int,undone.reversalSettlementId).query("SELECT RefType FROM dbo.TblEmpLedgerEntry WHERE RefID=@id AND EntryReason=N'settlement' ORDER BY RefType");
  expect(rev.recordset).toEqual([{RefType:'EmpBranchSettlement:dest'},{RefType:'EmpBranchSettlement:source'}]);
 } finally {
  await c.pool!.request().query("DELETE dbo.TblEmpBranchSettlement;DELETE dbo.TblEmpLedgerEntry;DROP INDEX UX_TblEmpLedgerEntry_ActiveRefReason_Branch ON dbo.TblEmpLedgerEntry");
  for(const block of readFileSync('db/migrations/add-emp-ledger-entry-active-ref-unique.sql','utf8').split(/^GO\s*$/im))if(block.trim())await c.pool!.request().batch(block);
 }
},30000);

const undoCommand=(posted:{settlementId:number})=>({settlementId:posted.settlementId,tenantId:tenant,authorizedBranchIds:[1,2],cashConfirmed:true,settlementDate:'2026-10-15',voidReason:'QA malformed evidence',voidedByUserId:12,sourceBusinessDayId:101,destBusinessDayId:202});
it('does not replay or reverse a cash leg with a false invoice type',async()=>{
 const p=fixture(),posted=await executeInterBranchSettlement(p);
 await c.pool!.request().input('cash',mssql.Int,posted.sourceCashMoveId).query("UPDATE dbo.TblCashMove SET invType=N'ايرادات' WHERE ID=@cash");
 await verifySettlementReports(posted,false);
 await expect(executeInterBranchSettlement(p)).rejects.toThrow();
 await expect(voidInterBranchSettlement(undoCommand(posted))).rejects.toThrow();
 expect(await counts()).toEqual({headers:1,cash:3,ledger:4});
});
it('does not replay or reverse a cash category belonging to a different tenant',async()=>{
 const p=fixture(),posted=await executeInterBranchSettlement(p);
 await c.pool!.request().input('cash',mssql.Int,posted.sourceCashMoveId).query("UPDATE dbo.TblExpINCat SET TenantId='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' WHERE ExpINID=(SELECT ExpINID FROM dbo.TblCashMove WHERE ID=@cash)");
 await verifySettlementReports(posted,false);
 await expect(executeInterBranchSettlement(p)).rejects.toThrow();
 await expect(voidInterBranchSettlement(undoCommand(posted))).rejects.toThrow();
 expect(await counts()).toEqual({headers:1,cash:3,ledger:4});
});
it('does not replay altered cash methods belonging to a different tenant',async()=>{
 const p=fixture(),posted=await executeInterBranchSettlement(p);
 await c.pool!.request().input('src',mssql.Int,posted.sourceCashMoveId).input('dst',mssql.Int,posted.destCashMoveId).query("UPDATE dbo.TblCashMove SET PaymentMethodID=6 WHERE ID IN(@src,@dst)");
 await verifySettlementReports(posted,false);
 await expect(executeInterBranchSettlement({...p,paymentMethodId:6})).rejects.toThrow();
 await expect(voidInterBranchSettlement(undoCommand(posted))).rejects.toThrow();
 expect(await counts()).toEqual({headers:1,cash:3,ledger:4});
});
it('does not replay or reverse an otherwise valid pair with an unrelated extra live cash-linked ledger entry',async()=>{
 const p=fixture(),posted=await executeInterBranchSettlement(p);
 await c.pool!.request().input('cash',mssql.Int,posted.sourceCashMoveId).query("INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,CashMoveID,IsVoided) VALUES(1,10,'2026-10-15',N'debit',N'adjustment',1,'2026-10',N'FixtureExtraUnrelated',999,@cash,0)");
 await verifySettlementReports(posted,false);
 await expect(executeInterBranchSettlement(p)).rejects.toThrow();
 await expect(voidInterBranchSettlement(undoCommand(posted))).rejects.toThrow();
 expect(await counts()).toEqual({headers:1,cash:3,ledger:5});
});

it('repayment receipt and linked canonical reverse cannot be individually edited or hard deleted; ordinary income remains mutable',async()=>{
 const r=await c.pool!.request().query(`
 INSERT dbo.TblExpINCat(TenantId,CatName,ExpINType) VALUES('${tenant}',N'رد سلفة',N'ايرادات');
 DECLARE @category int=SCOPE_IDENTITY();
 INSERT dbo.TblCashMove(invID,invType,invDate,GrandTolal,inOut,PaymentMethodID,BranchID,BusinessDayID,ExpINID,EmpID)
 VALUES(81,N'ايرادات','2026-10-15',40,N'in',5,1,101,@category,10);
 DECLARE @original int=SCOPE_IDENTITY();
 INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,CashMoveID,IsVoided)
 VALUES(1,10,'2026-10-15',N'credit',N'advance_repayment',40,'2026-10',N'TblCashMove',@original,@original,0);
 SELECT @original AS original;
 `);
 const original=Number(r.recordset[0].original);
 const ordinary=Number((await c.pool!.request().query('SELECT ID FROM dbo.TblCashMove WHERE invID=1')).recordset[0].ID);
 const tx=new mssql.Transaction(c.pool!);await tx.begin();
 try{await expect(assertSingleMovementCanChange(tx,ordinary)).resolves.toBeUndefined();
 await expect(assertSingleMovementCanChange(tx,original)).rejects.toMatchObject({statusCode:409});}
 finally{await tx.rollback();}
 const hard=new mssql.Transaction(c.pool!);await hard.begin();try{await expect(deleteCashMoveWithLinkedLedgerEntries(hard,original)).rejects.toThrow();}finally{await hard.rollback();}
 const reverse=await c.pool!.request().input('original',mssql.Int,original).query(`
 UPDATE dbo.TblCashMove SET IsReversed=1 WHERE ID=@original;
 UPDATE dbo.TblEmpLedgerEntry SET IsVoided=1 WHERE CashMoveID=@original;
 INSERT dbo.TblCashMove(invID,invType,invDate,GrandTolal,inOut,PaymentMethodID,BranchID,BusinessDayID,EmpID,ReversalOfCashMoveId)
 OUTPUT INSERTED.ID VALUES(82,N'ايرادات','2026-10-15',-40,N'in',5,1,101,10,@original);`);
 for(const id of [original,Number(reverse.recordset[0].ID)]){
 const guard=new mssql.Transaction(c.pool!);await guard.begin();try{await expect(assertSingleMovementCanChange(guard,id)).rejects.toMatchObject({statusCode:409});}finally{await guard.rollback();}
 const lower=new mssql.Transaction(c.pool!);await lower.begin();try{await expect(deleteCashMoveWithLinkedLedgerEntries(lower,id)).rejects.toThrow();}finally{await lower.rollback();}
 const direct=new mssql.Transaction(c.pool!);await direct.begin();try{await expect(deleteCashMoveHard(direct,id)).rejects.toThrow();}finally{await direct.rollback();}
 }
 expect(await counts()).toEqual({headers:0,cash:3,ledger:3});
});
});
