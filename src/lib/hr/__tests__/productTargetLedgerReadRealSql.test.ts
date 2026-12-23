import sql from 'mssql';
import {it,expect} from 'vitest';
import {productTargetLedgerReaderCapabilitySql,productTargetLedgerReadSql,parseProductTargetLedgerRows} from '../productTargetLedgerRead';
const password=process.env.PRODUCT_READER_DISPOSABLE_PASSWORD;
it.skipIf(!password)('executes the exact scoped reader, validates reversal and detects broken evidence',async()=>{
 const pool=await new sql.ConnectionPool({server:'127.0.0.1',database:'CasherProductTargetReadSmoke',user:'sa',password,options:{encrypt:false,trustServerCertificate:true}}).connect();
 const tenant='abc00000-0000-4000-8000-000000000001';
 const request='abc00000-0000-4000-8000-000000000002', reversal='abc00000-0000-4000-8000-000000000003';
 const read=async()=>parseProductTargetLedgerRows((await pool.request().input('tenantId',sql.UniqueIdentifier,tenant)
   .input('month',sql.NVarChar(7),'2026-12').input('productBranch0',sql.Int,1).query(productTargetLedgerReadSql([1]))).recordset,[1]);
 try{
   expect((await pool.request().query(productTargetLedgerReaderCapabilitySql)).recordset[0].available).toBe(0);
   await pool.request().batch(`
    CREATE TABLE dbo.TblEmp(EmpID int,TenantId uniqueidentifier);
    CREATE TABLE dbo.TblEmpLedgerEntry(ID int,EmpID int,BranchID int,RefID int,EntryDate date,PayrollMonth nvarchar(7),
      Amount decimal(18,2),RefType nvarchar(40),CashMoveID int,EntryReason nvarchar(40),EntryDirection nvarchar(10),IsVoided bit,
      CONSTRAINT CK_ProductTargetLedgerReasonBinding CHECK (EntryReason IN(N'product_target',N'product_target_reversal')));
    CREATE TABLE dbo.ProductTargetEarning(TenantID uniqueidentifier,BranchID int,InvType nvarchar(20),InvID int,RequestID uniqueidentifier,
      SellerEmpID int,OperatorUserID int,BusinessDate date,NetMinor bigint,EarnedMinor bigint);
    CREATE TABLE dbo.ProductTargetLedgerPosting(PostingID int,TenantID uniqueidentifier,BranchID int,InvType nvarchar(20),InvID int,SourceRequestID uniqueidentifier,
      SourceVersion int,SellerEmpID int,OperatorUserID int,BusinessDate date,PostingDate date,PayrollMonth nvarchar(7),NetMinor bigint,EarnedMinor bigint,
      Kind nvarchar(10),OriginalPostingID int,ReversalProofID int,LedgerEntryID int,OperationRequestID uniqueidentifier);
    CREATE TABLE dbo.ProductTargetEarningReversalProof(ProofID int,OriginalPostingID int,TenantID uniqueidentifier,BranchID int,InvType nvarchar(20),InvID int,
      SourceRequestID uniqueidentifier,SourceVersion int,ReversalRequestID uniqueidentifier,ReversalBusinessDate date,EarnedMinor bigint);
    INSERT dbo.TblEmp VALUES (11,'${tenant}'),(12,NEWID());
    INSERT dbo.ProductTargetEarning VALUES ('${tenant}',1,N'مبيعات',88,'${request}',11,15,'2026-12-05',15000,3000);
    INSERT dbo.ProductTargetLedgerPosting VALUES (90,'${tenant}',1,N'مبيعات',88,'${request}',1,11,15,'2026-12-05','2026-12-05','2026-12',15000,3000,'credit',NULL,NULL,91,'${request}');
    INSERT dbo.TblEmpLedgerEntry VALUES (91,11,1,90,'2026-12-05','2026-12',30,'ProductTargetLedgerPosting',NULL,'product_target','credit',0),
     (93,11,2,90,'2026-12-05','2026-12',30,'ProductTargetLedgerPosting',NULL,'product_target','credit',0),
     (94,12,1,90,'2026-12-05','2026-12',30,'ProductTargetLedgerPosting',NULL,'product_target','credit',0);
   `);
   expect((await pool.request().query(productTargetLedgerReaderCapabilitySql)).recordset[0].available).toBe(1);
   expect([...(await read())!]).toEqual([['11:1',3000]]);
   await pool.request().batch(`
    INSERT dbo.ProductTargetEarningReversalProof VALUES (95,90,'${tenant}',1,N'مبيعات',88,'${request}',1,'${reversal}','2026-12-06',3000);
    INSERT dbo.ProductTargetLedgerPosting VALUES (96,'${tenant}',1,N'مبيعات',88,'${request}',1,11,15,'2026-12-05','2026-12-06','2026-12',15000,3000,'reversal',90,95,97,'${reversal}');
    INSERT dbo.TblEmpLedgerEntry VALUES (97,11,1,96,'2026-12-06','2026-12',30,'ProductTargetLedgerPosting',NULL,'product_target_reversal','debit',0);
   `);
   expect([...(await read())!]).toEqual([['11:1',0]]);
   await pool.request().query('UPDATE dbo.ProductTargetEarningReversalProof SET EarnedMinor=2500');
   expect(await read()).toBeNull();
 }finally{await pool.close();}
},30000);
