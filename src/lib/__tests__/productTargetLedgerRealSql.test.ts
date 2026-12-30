import {describe,expect,it,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import genuineSql from 'mssql';
import type { Transaction, ConnectionPool } from 'mssql';
import {NextRequest} from 'next/server';
let apiPool:ConnectionPool;
vi.mock('@/lib/db',()=>({sql:genuineSql,getPool:async()=>apiPool}));

describe.runIf(process.env.PRODUCT_LEDGER_FIXTURE==='1')('product ledger and payout allocation on real disposable SQL Server',()=>{
  it('posts exact noncash target once, rejects wrong source, caps explicit allocations, reverses only proven events, preserves cash/ordinary cost',async()=>{
    const port=Number(process.env.PRODUCT_LEDGER_FIXTURE_PORT),password=process.env.PRODUCT_LEDGER_FIXTURE_PASSWORD;
    if(!password||!Number.isInteger(port)||port<1024||port===1433||port===14330)throw Error('Not disposable SQL');
    if(process.env.DRVO_STAGING_DB_PASSWORD||process.env.DB_PASSWORD||process.env.CLOUD_DB_PASSWORD)throw Error('Refusing ambient DB credentials');
    const pool=await new genuineSql.ConnectionPool({server:'127.0.0.1',port,user:'sa',password,database:'CasherProductLedgerSmoke',
      options:{encrypt:false,trustServerCertificate:true},requestTimeout:20000}).connect();
    apiPool=pool;
    try{
      const marker=await pool.request().query("SELECT CASE WHEN DB_NAME()=N'CasherProductLedgerSmoke' AND EXISTS(SELECT 1 FROM dbo.CasherRouteFixtureMarker WHERE ID=918) THEN 1 ELSE 0 END AS ok");
      if(marker.recordset[0]?.ok!==1)throw Error('Missing disposable fixture marker');
      const tenant='da1bbe10-94ab-42b3-88bf-76dd0905b201',other='da1bbe10-94ab-42b3-88bf-76dd0905b999';
      const scope={tenantId:tenant,branchId:7,actorUserId:1};
      vi.stubEnv('PRODUCT_TARGET_RELEASE_MODE','approved');vi.stubEnv('PRODUCT_TARGET_RELEASE_SCOPES_JSON',JSON.stringify([{tenantId:tenant,branchId:7}]));
      const key=(n:number)=>'da1bbe10-94ab-42b3-88bf-76dd0905b'+String(n).padStart(3,'0');
      const source=(invId:number)=>({invType:'مبيعات' as const,invId,sourceRequestId:key(invId),sourceVersion:1 as const});
      await pool.request().batch(`
        CREATE TABLE dbo.TblEmp(EmpID int primary key,TenantId uniqueidentifier,isActive bit);
        CREATE TABLE dbo.TblBranch(BranchID int primary key,IsActive bit);
        CREATE TABLE dbo.Location(TenantId uniqueidentifier,LegacyBranchId int);
        CREATE TABLE dbo.TblEmpBranchAssignment(ID int primary key,EmpID int,BranchID int,IsActive bit,EffectiveFrom date,EffectiveTo date null);
        CREATE TABLE dbo.TblExpINCat(ExpINID int primary key,TenantId uniqueidentifier,ExpINType nvarchar(20));
        CREATE TABLE dbo.TblPaymentMethods(PaymentID int primary key,TenantId uniqueidentifier);
        CREATE TABLE dbo.TblExpCatEmpMap(ID int primary key,EmpID int,ExpINID int,TxnKind nvarchar(20),IsActive bit);
        CREATE TABLE dbo.TblCashMove(ID int primary key,invType nvarchar(20),inOut nvarchar(10),BranchID int,invDate date,
          ExpINID int,PaymentMethodID int,GrandTolal decimal(10,2),IsReversed bit,ReversalOfCashMoveId int null);
        CREATE TABLE dbo.TblinvServHead(invID int,invType nvarchar(20),BranchID int,UserID int,GrandTotal decimal(10,2),invDate date);
        CREATE TABLE dbo.TblinvServDetail(invID int,invType nvarchar(20),ProType nvarchar(20));
        CREATE TABLE dbo.ProductTargetEarning(
          TenantID uniqueidentifier NOT NULL,BranchID int NOT NULL,InvType nvarchar(20) NOT NULL,InvID int NOT NULL,
          SellerEmpID int NOT NULL,OperatorUserID int NOT NULL,BusinessDate date NOT NULL,
          NetMinor bigint NOT NULL,EarnedMinor bigint NOT NULL,RequestID uniqueidentifier NOT NULL,
          PRIMARY KEY(TenantID,BranchID,InvType,InvID),UNIQUE(TenantID,RequestID));
        INSERT dbo.TblEmp VALUES(2,'${tenant}',1),(3,'${tenant}',1),(4,'${other}',1);
        INSERT dbo.TblBranch VALUES(7,1),(8,1);
        INSERT dbo.Location VALUES('${tenant}',7),('${other}',8);
        INSERT dbo.TblEmpBranchAssignment VALUES(1,2,7,1,'2026-01-01',NULL),(2,3,7,1,'2026-01-01',NULL),(3,4,8,1,'2026-01-01',NULL);
        INSERT dbo.TblExpINCat VALUES(4,'${tenant}',N'مصروفات'),(5,'${tenant}',N'مصروفات');
        INSERT dbo.TblPaymentMethods VALUES(1,'${tenant}');
        INSERT dbo.TblExpCatEmpMap VALUES(1,2,4,N'advance',1),(2,3,5,N'advance',1);
        INSERT dbo.TblCashMove VALUES
          (500,N'مصروفات',N'out',7,'2026-12-21',4,1,30,0,NULL),
          (501,N'مصروفات',N'out',7,'2026-12-21',4,1,10,0,NULL),
          (502,N'مصروفات',N'out',7,'2026-12-21',5,1,20,0,NULL),
          (503,N'مصروفات',N'out',7,'2026-11-30',4,1,10,0,NULL),
          (504,N'مصروفات',N'out',7,'2026-12-22',4,1,10,0,NULL),
          (505,N'مصروفات',N'out',7,'2026-12-22',4,1,5,1,NULL);
        INSERT dbo.TblinvServHead VALUES
          (100,N'مبيعات',7,1,100,'2026-12-20'),
          (101,N'مبيعات',7,1,50,'2026-12-20'),
          (102,N'مبيعات',7,1,0,'2026-12-20'),
          (103,N'مبيعات',7,1,50,'2026-12-20'),
          (104,N'مبيعات',8,1,50,'2026-12-20'),
          (105,N'مبيعات',7,1,50,'2026-12-20'),
          (106,N'مبيعات',7,1,50,'2026-12-20'),
          (107,N'مبيعات',7,1,50,'2026-12-20'),
          (108,N'مبيعات',7,1,50,'2026-12-20'),(108,N'مبيعات',8,1,50,'2026-12-20'),
          (109,N'مبيعات',7,1,50,'2026-12-20');
        INSERT dbo.TblinvServDetail VALUES
          (100,N'مبيعات',N'pro'),(100,N'مبيعات',N'pro'),(101,N'مبيعات',N'pro'),
          (102,N'مبيعات',N'pro'),(103,N'مبيعات',N'pro'),(103,N'مبيعات',N'serv'),
          (104,N'مبيعات',N'pro'),(105,N'مبيعات',N'pro'),(106,N'مبيعات',N'pro'),(107,N'مبيعات',N'pro'),
          (108,N'مبيعات',N'pro'),(109,N'مبيعات',N'pro');
      `);
      for(const [inv,branch,seller,net,earned] of [[100,7,2,10000,2000],[101,7,2,5000,1000],[102,7,2,0,0],[103,7,2,5000,1000],
        [104,8,4,5000,1000],[105,7,3,5000,1000],[106,7,2,4900,980],[107,7,2,5000,1001],[108,7,2,5000,1000],[109,7,2,5000,1000]]){
        await pool.request().input('tenant',genuineSql.UniqueIdentifier,branch===8?other:tenant).input('branch',genuineSql.Int,branch)
          .input('id',genuineSql.Int,inv).input('seller',genuineSql.Int,seller).input('net',genuineSql.BigInt,net).input('earned',genuineSql.BigInt,earned)
          .input('request',genuineSql.UniqueIdentifier,key(inv)).query("INSERT dbo.ProductTargetEarning VALUES(@tenant,@branch,N'مبيعات',@id,@seller,1,'2026-12-20',@net,@earned,@request)");
      }
      async function migrate(path:string){
        for(const batch of readFileSync(path,'utf8').split(/^GO\s*$/im).filter(b=>b.trim()))await pool.request().batch(batch);
      }
      await migrate('db/migrations/create-tbl-emp-ledger-entry.sql');
      await pool.request().query('ALTER TABLE dbo.TblEmpLedgerEntry ADD BranchID int NOT NULL DEFAULT(7)');
      await migrate('db/migrations/add-employee-ledger-advance-repayment-reason.sql');
      await migrate('db/migrations/add-emp-ledger-entry-active-ref-unique.sql');
      await pool.request().batch(`
        INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,CashMoveID,IsVoided,CreatedByUserID)
        VALUES(7,2,'2026-12-21',N'debit',N'advance',30,N'2026-12',N'TblCashMove',500,500,0,1),
          (7,2,'2026-12-21',N'debit',N'advance',10,N'2026-12',N'TblCashMove',501,501,0,1),
          (7,3,'2026-12-21',N'debit',N'advance',20,N'2026-12',N'TblCashMove',502,502,0,1),
          (7,2,'2026-11-30',N'debit',N'advance',10,N'2026-11',N'TblCashMove',503,503,0,1),
          (7,2,'2026-12-22',N'debit',N'payout',10,N'2026-12',N'TblCashMove',504,504,0,1),
          (7,2,'2026-12-22',N'debit',N'advance',5,N'2026-12',N'TblCashMove',505,505,0,1),
          (7,2,'2026-12-20',N'credit',N'target',7,N'2026-12',N'fixture',1,NULL,0,1),
          (7,2,'2026-12-01',N'credit',N'monthly_salary',100,N'2026-12',N'fixture',2,NULL,0,1);
      `);
      await migrate('db/migrations/proposed-product-target-ledger.sql');
      await migrate('db/migrations/proposed-product-target-ledger.sql');
      // Existing reason was preserved, and new reasons cannot be misbound to cash.
      await pool.request().query("INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,IsVoided) VALUES(7,2,'2026-12-20',N'credit',N'advance_repayment',1,N'2026-12',0)");
      await expect(pool.request().query("INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,CashMoveID,IsVoided) VALUES(7,2,'2026-12-20',N'debit',N'product_target',1,N'2026-12',N'TblCashMove',500,500,0)")).rejects.toThrow();
      const {postProductTargetCredit,postProductTargetReversal}=await import('@/lib/services/productTargetLedgerService');
      const {allocateProductTargetPayout,reverseProductTargetPayoutAllocation,assertProductPayoutAllocationCanMutate,
        readVerifiedProductAllocatedWithdrawals,ordinaryPartnerWithdrawalsAfterProductAllocation}=await import('@/lib/services/productTargetPayoutAllocationService');
      const {readProductWithdrawalPurpose,authorizeEmployeeWithdrawalPurpose,allocateExistingProductWithdrawal}=await import('@/lib/services/productTargetWithdrawalPurpose');
      const {computePartnersAdvanceExcess}=await import('@/lib/hr/employee-withdrawal-buckets');
      async function inTx<T>(fn:(tx:Transaction)=>Promise<T>){
        const tx=new genuineSql.Transaction(pool);await tx.begin(genuineSql.ISOLATION_LEVEL.SERIALIZABLE);
        try{const result=await fn(tx);await tx.commit();return result;}catch(error){try{await tx.rollback();}catch{/* already rolled back */}throw error;}
      }
      const cash=async()=> (await pool.request().query('SELECT * FROM dbo.TblCashMove ORDER BY ID')).recordset;
      const originalCash=await cash();
      const totals=async()=> (await pool.request().query(`SELECT
        (SELECT COUNT(*) FROM dbo.ProductTargetLedgerPosting) AS postings,
        (SELECT COUNT(*) FROM dbo.ProductTargetPayoutAllocation) AS allocations,
        (SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry) AS ledgerCount,
        (SELECT ISNULL(SUM(CASE WHEN EntryDirection=N'credit' THEN Amount ELSE -Amount END),0) FROM dbo.TblEmpLedgerEntry WHERE EntryReason IN(N'product_target',N'product_target_reversal') AND IsVoided=0) AS productBalance,
        (SELECT SUM(Amount) FROM dbo.TblEmpLedgerEntry WHERE EntryReason IN(N'target',N'commission',N'bonus') AND EntryDirection=N'credit' AND IsVoided=0) AS ordinaryTarget,
        (SELECT SUM(Amount) FROM dbo.TblEmpLedgerEntry WHERE EntryReason IN(N'hourly_wage',N'monthly_salary') AND EntryDirection=N'credit' AND IsVoided=0) AS ordinarySalary`)).recordset[0];
      const baseline={postings:0,allocations:0,ledgerCount:9,productBalance:0,ordinaryTarget:7,ordinarySalary:100};
      vi.stubEnv('PRODUCT_TARGET_LEDGER_ENABLED','false');vi.stubEnv('PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED','false');
      await expect(inTx(tx=>postProductTargetCredit(tx,scope,source(100),2))).rejects.toThrow('disabled');
      expect(await totals()).toEqual(baseline);
      vi.stubEnv('PRODUCT_TARGET_LEDGER_ENABLED','true');
      for(const [inv,seller] of [[103,2],[104,4],[106,2],[107,2],[108,2]])await expect(inTx(tx=>postProductTargetCredit(tx,scope,source(inv),seller))).rejects.toThrow();
      await expect(inTx(tx=>postProductTargetCredit(tx,{...scope,tenantId:other},source(100),2))).rejects.toThrow();
      await expect(inTx(tx=>postProductTargetCredit(tx,{...scope,actorUserId:9},source(100),2))).rejects.toThrow();
      await expect(inTx(tx=>postProductTargetCredit(tx,scope,source(100),3))).rejects.toThrow();
      expect(await totals()).toEqual(baseline);
      const zero=await inTx(tx=>postProductTargetCredit(tx,scope,source(102),2));expect(zero.kind).toBe('zero');
      const [one,retry]=await Promise.all([inTx(tx=>postProductTargetCredit(tx,scope,source(100),2)),inTx(tx=>postProductTargetCredit(tx,scope,source(100),2))]);
      if(one.kind!=='credit'||retry.kind!=='credit')throw Error('expected credit');
      expect([one.replayed,retry.replayed].sort()).toEqual([false,true]);
      expect(one.posting.PostingID).toBe(retry.posting.PostingID);
      expect(one.posting).toMatchObject({Kind:'credit',SellerEmpID:2,OperatorUserID:1,EarnedMinor:2000,PayrollMonth:'2026-12'});
      const c1=one.posting.PostingID;
      await pool.request().query("EXEC(N'CREATE TRIGGER dbo.FixturePostingFailure ON dbo.ProductTargetLedgerPosting AFTER INSERT AS THROW 51999, ''fixture posting rollback'', 1;')");
      await expect(inTx(tx=>postProductTargetCredit(tx,scope,source(101),2))).rejects.toThrow('fixture posting rollback');
      expect(await totals()).toEqual({...baseline,postings:1,ledgerCount:10,productBalance:20});
      await pool.request().query('DROP TRIGGER dbo.FixturePostingFailure;');
      const two=await inTx(tx=>postProductTargetCredit(tx,scope,source(101),2));
      const three=await inTx(tx=>postProductTargetCredit(tx,scope,source(109),2));
      if(two.kind!=='credit'||three.kind!=='credit')throw Error('expected credit');
      const c2=two.posting.PostingID,c3=three.posting.PostingID;
      const afterCredit={...baseline,postings:3,ledgerCount:12,productBalance:40};
      expect(await totals()).toEqual(afterCredit);expect(await cash()).toEqual(originalCash);
      const allocation=(creditPostingId:number,payoutLedgerEntryId:number,amountMinor:number,n:number)=>({
        creditPostingId,payoutLedgerEntryId,amountMinor,requestId:key(n),reason:'fixture explicit product selection',
      });
      await expect(inTx(tx=>allocateProductTargetPayout(tx,scope,allocation(c1,1,1500,201)))).rejects.toThrow('disabled');
      vi.stubEnv('PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED','true');
      const purpose=await inTx(tx=>readProductWithdrawalPurpose(tx,scope,2,'2026-12'));
      expect(purpose.available).toBe(true);
      expect(purpose.capacity).toEqual({totalMinor:9300,ordinaryMinor:5300,outstandingMinor:4000,ordinaryCapacityMinor:5300});
      expect(purpose.options.map(v=>v.remainingMinor).sort((a,b)=>a-b)).toEqual([1000,1000,2000]);
      await expect(inTx(async tx=>{
        await new genuineSql.Request(tx).query("INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,IsVoided) VALUES(7,2,'2026-12-23',N'debit',N'adjustment',5,NULL,0);");
        const legacy=await readProductWithdrawalPurpose(tx,scope,2,'2026-12');
        expect(legacy.capacity).toEqual({totalMinor:8800,ordinaryMinor:4800,outstandingMinor:4000,ordinaryCapacityMinor:4800});
        throw Error('rollback legacy month fixture');
      })).rejects.toThrow('rollback legacy month fixture');
      expect(await totals()).toEqual(afterCredit);
      vi.stubEnv('EMP_LEDGER_DUAL_WRITE_ENABLED','true');
      const {applyEmployeeMonthCarryover,applyEmployeeMonthCarryoverReversal}=await import('@/lib/services/employeeMonthCarryoverService');
      const rollover={tenantId:tenant,userId:1,empId:2,branchId:7,sourceMonth:'2026-12',destinationMonth:'2027-01',amount:10,expectedSourceBalance:93,expectedDestinationBalance:0,requestKey:key(470)};
      // Owner's unified account allows one generic carryover without an ordinary/product purpose selector.
      await expect(inTx(async tx=>{const moved=await applyEmployeeMonthCarryover(tx,rollover);expect(moved.projection).toMatchObject({sourceAfter:83,destinationAfter:10,totalBefore:93,totalAfter:93});throw Error('rollback generic rollover fixture');})).rejects.toThrow('rollback generic rollover fixture');
      expect(await totals()).toEqual(afterCredit);expect(await cash()).toEqual(originalCash);
      await expect(inTx(async tx=>{
        await new genuineSql.Request(tx).query("INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,IsVoided) VALUES(7,2,'2026-11-30',N'credit',N'monthly_salary',20,N'2026-11',0);");
        const moved=await applyEmployeeMonthCarryover(tx,{...rollover,sourceMonth:'2026-11',destinationMonth:'2026-12',expectedSourceBalance:10,expectedDestinationBalance:93,requestKey:key(471)});expect(moved.projection).toMatchObject({sourceAfter:0,destinationAfter:103,totalBefore:103,totalAfter:103});throw Error('rollback historical input fixture');
      })).rejects.toThrow('rollback historical input fixture');
      expect(await totals()).toEqual(afterCredit);expect(await cash()).toEqual(originalCash);
      await inTx(tx=>authorizeEmployeeWithdrawalPurpose(tx,scope,2,'2026-12',5300,{kind:'ordinary'}));
      await inTx(tx=>authorizeEmployeeWithdrawalPurpose(tx,scope,2,'2026-12',5301,{kind:'ordinary'})); // no separate ordinary cap
      await inTx(tx=>authorizeEmployeeWithdrawalPurpose(tx,scope,2,'2026-12',2000,{kind:'product',creditPostingId:c1,requestId:key(450)}));
      await expect(inTx(tx=>authorizeEmployeeWithdrawalPurpose(tx,scope,2,'2026-12',2001,{kind:'product',creditPostingId:c1,requestId:key(450)}))).rejects.toThrow();
      await expect(inTx(tx=>allocateExistingProductWithdrawal(tx,scope,{employeeId:2,payrollMonth:'2026-12',cashMoveId:501,amountMinor:1000,creditPostingId:c1,requestId:key(451),idempotentReplay:true}))).rejects.toThrow('no original allocation');
      // Same transaction as an actual cash and ledger debit, never a second cash/debit.
      // Roll back synthetic mutation to preserve the remaining shared fixture assertions.
      await expect(inTx(async tx=>{
        await new genuineSql.Request(tx).query("INSERT dbo.TblCashMove VALUES(506,N'مصروفات',N'out',7,'2026-12-22',4,1,5,0,NULL); INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,CashMoveID,IsVoided,CreatedByUserID) VALUES(7,2,'2026-12-22',N'debit',N'advance',5,N'2026-12',N'TblCashMove',506,506,0,1);");
        const one=await allocateExistingProductWithdrawal(tx,scope,{employeeId:2,payrollMonth:'2026-12',cashMoveId:506,amountMinor:500,creditPostingId:c1,requestId:key(452),idempotentReplay:false});
        const retry=await allocateExistingProductWithdrawal(tx,scope,{employeeId:2,payrollMonth:'2026-12',cashMoveId:506,amountMinor:500,creditPostingId:c1,requestId:key(452),idempotentReplay:true});
        expect(retry.allocation.AllocationID).toBe(one.allocation.AllocationID);
        const next=await readProductWithdrawalPurpose(tx,scope,2,'2026-12');
        expect(next.capacity).toEqual({totalMinor:8800,ordinaryMinor:5300,outstandingMinor:3500,ordinaryCapacityMinor:5300});
        throw Error('rollback synthetic exact withdrawal');
      })).rejects.toThrow('rollback synthetic exact withdrawal');
      expect(await totals()).toEqual(afterCredit);expect(await cash()).toEqual(originalCash);
      for(const id of [3,4,6])await expect(inTx(tx=>allocateProductTargetPayout(tx,scope,allocation(c1,id,100,202)))).rejects.toThrow();
      const a1=await inTx(tx=>allocateProductTargetPayout(tx,scope,allocation(c1,1,1500,201)));
      const ar=await inTx(tx=>allocateProductTargetPayout(tx,scope,allocation(c1,1,1500,201)));
      expect(ar.replayed).toBe(true);expect(a1.allocation.AllocationID).toBe(ar.allocation.AllocationID);
      await expect(pool.request().input('id',genuineSql.Int,a1.allocation.AllocationID).input('request',genuineSql.UniqueIdentifier,key(299)).query("INSERT dbo.ProductTargetPayoutAllocation(TenantID,BranchID,SellerEmpID,PayrollMonth,CreditPostingID,PayoutLedgerEntryID,AmountMinor,Kind,OriginalAllocationID,OperationRequestID,ActorUserID,Reason) SELECT TenantID,BranchID,SellerEmpID,PayrollMonth,CreditPostingID,PayoutLedgerEntryID,AmountMinor-1,N'reverse',AllocationID,@request,ActorUserID,N'invalid partial reverse' FROM dbo.ProductTargetPayoutAllocation WHERE AllocationID=@id")).rejects.toThrow();
      await expect(inTx(tx=>allocateProductTargetPayout(tx,scope,allocation(c1,1,600,203)))).rejects.toThrow('exceeds');
      await inTx(tx=>allocateProductTargetPayout(tx,scope,allocation(c1,1,500,204)));
      await inTx(tx=>allocateProductTargetPayout(tx,scope,allocation(c2,1,1000,205)));
      await expect(inTx(tx=>allocateProductTargetPayout(tx,scope,allocation(c3,1,1,206)))).rejects.toThrow('exceeds');
      await expect(inTx(tx=>assertProductPayoutAllocationCanMutate(tx,scope,1))).rejects.toThrow('reversed before withdrawal mutation');
      const reversalInput={allocationId:a1.allocation.AllocationID,requestId:key(207),reason:'fixture allocation correction'};
      const aReverse=await inTx(tx=>reverseProductTargetPayoutAllocation(tx,scope,reversalInput));
      expect((await inTx(tx=>reverseProductTargetPayoutAllocation(tx,scope,reversalInput))).allocation.AllocationID).toBe(aReverse.allocation.AllocationID);
      await inTx(tx=>allocateProductTargetPayout(tx,scope,allocation(c1,2,1000,208)));
      await inTx(tx=>allocateProductTargetPayout(tx,scope,allocation(c1,5,500,209)));
      expect(await totals()).toEqual({...afterCredit,allocations:6});
      const report=await inTx(tx=>readVerifiedProductAllocatedWithdrawals(tx,scope,'2026-12'));
      expect(report).toEqual({available:true,rows:[{employeeId:2,allocatedAdvanceMinor:2500,allocatedPayoutMinor:500,reversedEarningAllocatedMinor:0}]});
      const afterAllocated=await inTx(tx=>readProductWithdrawalPurpose(tx,scope,2,'2026-12'));
      expect(afterAllocated.capacity).toEqual({totalMinor:9300,ordinaryMinor:8300,outstandingMinor:1000,ordinaryCapacityMinor:8300});
      const ordinary=ordinaryPartnerWithdrawalsAfterProductAllocation({advanceDebits:40,payoutDebits:10,allocatedAdvanceMinor:2500,allocatedPayoutMinor:500});
      expect(ordinary).toEqual({advanceDebits:15,payoutDebits:5});
      expect(computePartnersAdvanceExcess({...ordinary,salaryAndTarget:0,fundingCredits:0})).toBe(20);
      expect(computePartnersAdvanceExcess({advanceDebits:40,payoutDebits:10,salaryAndTarget:0,fundingCredits:0})).toBe(50);
      expect(()=>ordinaryPartnerWithdrawalsAfterProductAllocation({advanceDebits:1,payoutDebits:1,allocatedAdvanceMinor:200,allocatedPayoutMinor:0})).toThrow();
      const undo={requestId:key(301),mutationFingerprint:'a'.repeat(64)};
      await expect(inTx(tx=>postProductTargetReversal(tx,scope,source(100),undo))).rejects.toThrow('no exact immutable');
      // Synthetic sale mutation transaction: future real POS path must supply the
      // same durable proof after its actual full reversal and before commit.
      const reversed=await inTx(async tx=>{
        await new genuineSql.Request(tx).query("DELETE dbo.TblinvServDetail WHERE invID=100 AND invType=N'مبيعات'; DELETE dbo.TblinvServHead WHERE invID=100 AND invType=N'مبيعات';");
        await new genuineSql.Request(tx).input('tenant',genuineSql.UniqueIdentifier,tenant).input('source',genuineSql.UniqueIdentifier,key(100))
          .input('original',genuineSql.Int,c1).input('request',genuineSql.UniqueIdentifier,undo.requestId).input('fingerprint',genuineSql.Char(64),undo.mutationFingerprint)
          .query("INSERT dbo.ProductTargetEarningReversalProof(TenantID,BranchID,InvType,InvID,SourceRequestID,SourceVersion,OriginalPostingID,ReversalRequestID,ReversalKind,ReversalBusinessDate,EarnedMinor,ActorUserID,MutationFingerprint) VALUES(@tenant,7,N'مبيعات',100,@source,1,@original,@request,N'full_void','2026-12-23',2000,1,@fingerprint)");
        return postProductTargetReversal(tx,scope,source(100),undo);
      });
      expect(reversed.posting.Kind).toBe('reversal');expect(reversed.posting.OriginalPostingID).toBe(c1);
      expect((await inTx(tx=>postProductTargetReversal(tx,scope,source(100),undo))).posting.PostingID).toBe(reversed.posting.PostingID);
      await expect(inTx(tx=>postProductTargetReversal(tx,scope,source(100),{...undo,mutationFingerprint:'b'.repeat(64)}))).rejects.toThrow();
      await expect(inTx(tx=>allocateProductTargetPayout(tx,scope,allocation(c1,1,1,210)))).rejects.toThrow('Reversed');
      expect(await totals()).toEqual({...afterCredit,postings:4,allocations:6,ledgerCount:13,productBalance:20});
      const afterReversal=await inTx(tx=>readVerifiedProductAllocatedWithdrawals(tx,scope,'2026-12'));
      expect(afterReversal).toEqual({available:true,rows:[{employeeId:2,allocatedAdvanceMinor:2500,allocatedPayoutMinor:500,reversedEarningAllocatedMinor:2000}]});
      const afterProductReversal=await inTx(tx=>readProductWithdrawalPurpose(tx,scope,2,'2026-12'));
      expect(afterProductReversal.capacity).toEqual({totalMinor:7300,ordinaryMinor:8300,outstandingMinor:-1000,ordinaryCapacityMinor:7300});
      // Reviewed allocation correction releases the attribution, not the payout or earning.
      const misplaced=(await pool.request().query("SELECT AllocationID FROM dbo.ProductTargetPayoutAllocation WHERE PayoutLedgerEntryID=2 AND Kind=N'allocate'")).recordset[0].AllocationID;
      await inTx(tx=>reverseProductTargetPayoutAllocation(tx,scope,{allocationId:misplaced,requestId:key(211),reason:'fixture release payout attribution'}));
      await inTx(tx=>assertProductPayoutAllocationCanMutate(tx,scope,2));
      expect(await totals()).toEqual({...afterCredit,postings:4,allocations:7,ledgerCount:13,productBalance:20});
      await expect(pool.request().query("UPDATE dbo.ProductTargetLedgerPosting SET EarnedMinor=1 WHERE PostingID="+c1)).rejects.toThrow();
      // Original event is also protected by the exact self FK; the reversal itself
      // is protected by the immutability trigger.
      await expect(pool.request().query("DELETE dbo.ProductTargetPayoutAllocation WHERE AllocationID="+a1.allocation.AllocationID)).rejects.toThrow('FK_ProductTargetAllocation_Original');
      await expect(pool.request().query("DELETE dbo.ProductTargetPayoutAllocation WHERE AllocationID="+aReverse.allocation.AllocationID)).rejects.toThrow('immutable');
      await expect(pool.request().query("UPDATE dbo.ProductTargetEarningReversalProof SET MutationFingerprint=REPLICATE('b',64)")).rejects.toThrow('immutable');
      // Two distinct simultaneous requests cannot both spend the same remaining target.
      const contenders=await Promise.allSettled([
        inTx(tx=>allocateProductTargetPayout(tx,scope,allocation(c3,1,700,220))),
        inTx(tx=>allocateProductTargetPayout(tx,scope,allocation(c3,1,700,221))),
      ]);
      expect(contenders.filter(r=>r.status==='fulfilled')).toHaveLength(1);
      expect(contenders.filter(r=>r.status==='rejected')).toHaveLength(1);
      const winner=contenders.find(r=>r.status==='fulfilled');
      if(!winner||winner.status!=='fulfilled')throw Error('missing allocation winner');
      expect((await totals()).ledgerCount).toBe(13);
      await inTx(tx=>reverseProductTargetPayoutAllocation(tx,scope,{allocationId:winner.value.allocation.AllocationID,requestId:key(222),reason:'fixture concurrent allocation cleanup'}));
      expect(await totals()).toEqual({...afterCredit,postings:4,allocations:9,ledgerCount:13,productBalance:20});
      expect(await cash()).toEqual(originalCash);
      vi.stubEnv('PRODUCT_TARGET_LEDGER_ENABLED','false');vi.stubEnv('PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED','false');
      expect((await inTx(tx=>readVerifiedProductAllocatedWithdrawals(tx,scope,'2026-12'))).available).toBe(true);
      // Execute real HTTP handler + real canonical expense application + real
      // ledger dual write + real allocation against disposable SQL. Authentication,
      // signed calendar and posting adapter are fixture ports, not live tenant access.
      vi.stubEnv('PRODUCT_TARGET_LEDGER_ENABLED','true');vi.stubEnv('PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED','true');
      const employee3=await inTx(tx=>postProductTargetCredit(tx,scope,source(105),3));
      if(employee3.kind!=='credit')throw Error('missing employee3 product credit');
      await pool.request().batch(`
        ALTER TABLE dbo.TblEmp ADD EmpName nvarchar(100) NULL;
        EXEC(N'UPDATE dbo.TblEmp SET EmpName=N''Fixture''');
        ALTER TABLE dbo.TblExpINCat ADD CatName nvarchar(100) NULL;
        EXEC(N'UPDATE dbo.TblExpINCat SET CatName=N''Fixture expense''');
        ALTER TABLE dbo.TblCashMove ADD invID int NULL;
        CREATE TABLE dbo.TreasuryMovementRegistry(Id int IDENTITY PRIMARY KEY,TenantId uniqueidentifier,IdempotencyKey nvarchar(256),Fingerprint nvarchar(128),Kind nvarchar(32),CashMoveId int,TransferGroupKey nvarchar(256),OriginalIdempotencyKey nvarchar(256),SourceRef nvarchar(256),UNIQUE(TenantId,IdempotencyKey));
      `);
      const writeAdapter=async(tx:Transaction,_actor:unknown,command:any)=>{
        const existing=await new genuineSql.Request(tx).input('key',genuineSql.NVarChar(256),command.idempotencyKey).query("SELECT CashMoveId FROM dbo.TreasuryMovementRegistry WHERE IdempotencyKey=@key");
        if(existing.recordset.length)return Number(existing.recordset[0].CashMoveId);
        const req=new genuineSql.Request(tx).input('tenant',genuineSql.UniqueIdentifier,tenant).input('key',genuineSql.NVarChar(256),command.idempotencyKey)
          .input('category',genuineSql.Int,command.categoryId).input('amount',genuineSql.Decimal(12,2),command.amount).input('pm',genuineSql.Int,command.paymentMethodId);
        const out=await req.query(`DECLARE @id int=(SELECT MAX(ID)+1 FROM dbo.TblCashMove WITH(UPDLOCK,HOLDLOCK));
          INSERT dbo.TblCashMove(ID,invType,inOut,BranchID,invDate,ExpINID,PaymentMethodID,GrandTolal,IsReversed,ReversalOfCashMoveId,invID) VALUES(@id,N'مصروفات',N'out',7,'2026-12-23',@category,@pm,@amount,0,NULL,@id+1000);
          INSERT dbo.TreasuryMovementRegistry(TenantId,IdempotencyKey,Fingerprint,Kind,CashMoveId) VALUES(@tenant,@key,N'fixture',N'expense',@id); SELECT @id AS ID;`);
        return Number(out.recordset[0].ID);
      };
      vi.doMock('@/lib/api-auth',()=>({requirePageAccess:async()=>({ok:true,userId:1,tenantId:tenant,activeBranchId:7}),isAuthResult:(v:any)=>v.ok===true}));
      vi.doMock('@/lib/employeeLedgerConfig',()=>({isEmployeeLedgerDualWriteEnabled:()=>true}));
      vi.doMock('@/platform/masterData/tenantScope',()=>({tenantIdForBranchContext:async()=>tenant}));
      vi.doMock('@/platform/public',()=>({withUnitOfWork:(fn:any)=>inTx(tx=>fn({transaction:tx}))}));
      vi.doMock('@/lib/bookingSchedulingComposition',()=>({buildStaffActorContext:async()=>({actorId:'1'})}));
      vi.doMock('@/lib/treasuryComposition',()=>({buildTreasuryWritePorts:async()=>({tenantId:tenant,actor:{actorId:'1'},calendar:{resolveFinancialWriteContext:async()=>({tenantId:tenant,locationId:7,scope:'SHIFT',businessDayId:6,businessDate:'2026-12-23',shiftInstanceId:11})},moneyMovement:{post:writeAdapter}})}));
      vi.doMock('@/lib/session',()=>({getSession:async()=>({UserID:1,TenantId:tenant})}));
      vi.doMock('@/lib/services/employeeAdvanceWhatsAppNotify',()=>({maybeScheduleAdvanceWhatsAppFromExpenseCategory:async()=>({scheduled:false})}));
      vi.doMock('@/lib/branch/operationalGates',()=>({branchErrorResponse:()=>null,resolveBranchDayAndShiftForWrite:async()=>({ok:true,branch:{branchId:7},shift:{userId:1}})}));
      vi.doMock('@/lib/branch/financialOwnershipPolicy',()=>({finalizeCurrentFinancialWrite:()=>({ok:true,ownership:{branchId:7,businessDayId:6,shiftMoveId:11,businessDate:'2026-12-23'}})}));
      const {setCashMoveReversalColumnsCacheForTests}=await import('@/lib/treasury/liveCashMoveSql');
      setCashMoveReversalColumnsCacheForTests(true);
      const {POST}=await import('@/app/api/expenses/route');
      const api=(n:number,amount:number,product=true)=>POST(new NextRequest('http://localhost/api/expenses',{method:'POST',body:JSON.stringify({expINID:5,paymentMethodId:1,amount,idempotencyKey:key(n),
        employeeWithdrawal:{employeeId:3,expectedBranchId:7,...(product?{purpose:'product',creditPostingId:employee3.posting.PostingID}:{})}})}));
      // No ordinary-only cap: the one generic expense still creates one real
      // debit and one cash row, without inventing legacy product attribution.
      const beforeGeneric=await totals(),beforeGenericCash=(await cash()).length;
      expect((await api(460,1,false)).status).toBe(201);
      const afterGeneric=await totals();expect(afterGeneric.ledgerCount).toBe(beforeGeneric.ledgerCount+1);
      expect(afterGeneric.allocations).toBe(beforeGeneric.allocations);expect((await cash()).length).toBe(beforeGenericCash+1);
      expect((await api(460,1,false)).status).toBe(200);expect(await totals()).toEqual(afterGeneric);
      const beforeApi=afterGeneric,beforeApiCash=(await cash()).length;
      const response=await api(461,5);expect(response.status).toBe(201);
      const body=await response.json();expect(body.productTargetAllocatedMinor).toBe(500);
      const afterApi=await totals();expect(afterApi.ledgerCount).toBe(beforeApi.ledgerCount+1);expect(afterApi.allocations).toBe(beforeApi.allocations+1);
      expect((await cash()).length).toBe(beforeApiCash+1);
      expect((await api(461,5)).status).toBe(200);expect(await totals()).toEqual(afterApi);
      expect((await api(461,5,false)).status).toBe(409);expect(await totals()).toEqual(afterApi);
      expect((await api(462,6)).status).toBe(409);expect(await totals()).toEqual(afterApi);
      await pool.request().query("EXEC(N'CREATE TRIGGER dbo.FixtureAllocationFailure ON dbo.ProductTargetPayoutAllocation AFTER INSERT AS THROW 51999, ''fixture HTTP allocation rollback'', 1;')");
      expect((await api(463,5)).status).not.toBe(201);
      expect(await totals()).toEqual(afterApi);expect((await cash()).length).toBe(beforeApiCash+1);
      await pool.request().query('DROP TRIGGER dbo.FixtureAllocationFailure;');
      expect((await api(463,5)).status).toBe(201);
      const fullyPaid=await inTx(tx=>readProductWithdrawalPurpose(tx,scope,3,'2026-12'));
      expect(fullyPaid.capacity?.outstandingMinor).toBe(0);
      // Ordinary advance remains possible when there is no product obligation left.
      expect((await api(464,1,false)).status).toBe(201);
      expect((await totals()).allocations).toBe(afterApi.allocations+1);
      // Once all product liability is paid, ordinary month carryover remains usable.
      await pool.request().query("INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,IsVoided) VALUES(7,3,'2026-12-01',N'credit',N'monthly_salary',100,N'2026-12',0);");
      const {getEmployeeMonthlyBranchBalance}=await import('@/lib/services/employeeLedgerService');
      const beforeRollover=await totals(),beforeRolloverCash=await cash();
      const sourceBalance=await inTx(tx=>getEmployeeMonthlyBranchBalance(3,7,'2026-12',tx));
      const destBalance=await inTx(tx=>getEmployeeMonthlyBranchBalance(3,7,'2027-01',tx));
      const ordinaryRollover={...rollover,empId:3,expectedSourceBalance:sourceBalance,expectedDestinationBalance:destBalance,requestKey:key(472)};
      const rolled=await inTx(tx=>applyEmployeeMonthCarryover(tx,ordinaryRollover));
      expect(rolled.idempotentReplay).toBe(false);
      expect((await inTx(tx=>applyEmployeeMonthCarryover(tx,ordinaryRollover))).idempotentReplay).toBe(true);
      expect((await totals()).ledgerCount).toBe(beforeRollover.ledgerCount+2);
      expect((await totals()).postings).toBe(beforeRollover.postings);expect((await totals()).allocations).toBe(beforeRollover.allocations);
      expect(await cash()).toEqual(beforeRolloverCash);
      const undoRollover=await inTx(tx=>applyEmployeeMonthCarryoverReversal(tx,{tenantId:tenant,userId:1,empId:3,branchId:7,reference:rolled.reference,reason:'fixture ordinary rollover reversal'}));
      expect(undoRollover.idempotentReplay).toBe(false);
      expect(await inTx(tx=>getEmployeeMonthlyBranchBalance(3,7,'2026-12',tx))).toBe(sourceBalance);
      expect(await inTx(tx=>getEmployeeMonthlyBranchBalance(3,7,'2027-01',tx))).toBe(destBalance);
      expect(await cash()).toEqual(beforeRolloverCash);

      // Product claim rollovers keep the source immutable and use two noncash
      // settlement legs only. Verify actual later-month allocation and caps.
      await migrate('db/migrations/proposed-product-target-claim-rollover.sql');
      await migrate('db/migrations/proposed-product-target-claim-rollover.sql');
      const {applyProductClaimRollover,readProductClaimBalances,assertProductCreditCanReverseAfterRollover,readVerifiedProductClaimSettlementTotals}=await import('@/lib/services/productTargetClaimRolloverService');
      const {readProductPostingById}=await import('@/lib/services/productTargetLedgerService');
      await pool.request().batch(`
        INSERT dbo.TblinvServHead(invID,invType,BranchID,UserID,GrandTotal,invDate) VALUES(110,N'مبيعات',7,1,100,'2026-12-20');
        INSERT dbo.TblinvServDetail VALUES(110,N'مبيعات',N'pro');
        INSERT dbo.ProductTargetEarning VALUES('${tenant}',7,N'مبيعات',110,3,1,'2026-12-20',10000,2000,'${key(110)}');
      `);
      const rolledCredit=await inTx(tx=>postProductTargetCredit(tx,scope,source(110),3));
      if(rolledCredit.kind!=='credit')throw Error('missing rollover source');
      const claimId=rolledCredit.posting.PostingID;
      const command={employeeId:3,creditPostingId:claimId,sourceMonth:'2026-12',destinationMonth:'2027-01',amountMinor:600,requestId:key(480),reason:'fixture partial product rollover'};
      const beforeClaim=await totals(),beforeClaimCash=await cash();
      await expect(inTx(tx=>applyProductClaimRollover(tx,scope,command))).rejects.toThrow('disabled');
      vi.stubEnv('PRODUCT_TARGET_CLAIM_ROLLOVER_ENABLED','true');
      await expect(inTx(tx=>applyProductClaimRollover(tx,{...scope,tenantId:other},command))).rejects.toThrow();
      await expect(inTx(tx=>applyProductClaimRollover(tx,scope,{...command,employeeId:2}))).rejects.toThrow();
      await expect(inTx(tx=>applyProductClaimRollover(tx,scope,{...command,amountMinor:2001}))).rejects.toThrow();
      await pool.request().query("EXEC(N'CREATE TRIGGER dbo.FixtureClaimFailure ON dbo.ProductTargetClaimRollover AFTER INSERT AS THROW 51999, ''fixture claim rollback'', 1;')");
      await expect(inTx(tx=>applyProductClaimRollover(tx,scope,command))).rejects.toThrow('fixture claim rollback');
      expect(await totals()).toEqual(beforeClaim);
      await pool.request().query('DROP TRIGGER dbo.FixtureClaimFailure;');
      const firstMove=await inTx(tx=>applyProductClaimRollover(tx,scope,command));
      expect((await inTx(tx=>applyProductClaimRollover(tx,scope,command))).idempotentReplay).toBe(true);
      await expect(inTx(tx=>applyProductClaimRollover(tx,scope,{...command,amountMinor:601}))).rejects.toThrow('replay');
      expect(await totals()).toEqual({...beforeClaim,ledgerCount:beforeClaim.ledgerCount+2});
      expect(await cash()).toEqual(beforeClaimCash);
      expect((await inTx(tx=>readProductWithdrawalPurpose(tx,scope,3,'2026-12'))).options.find(v=>v.postingId===claimId)?.remainingMinor).toBe(1400);
      expect((await inTx(tx=>readProductWithdrawalPurpose(tx,scope,3,'2027-01'))).options.find(v=>v.postingId===claimId)?.remainingMinor).toBe(600);
      await expect(inTx(tx=>assertProductCreditCanReverseAfterRollover(tx,scope,claimId))).rejects.toThrow('rollovers');
      await expect(pool.request().query('UPDATE dbo.TblEmpLedgerEntry SET Amount=1 WHERE ID='+firstMove.sourceEntryId)).rejects.toThrow('immutable');
      const reverse={...command,requestId:key(481),originalMoveId:firstMove.moveId,reason:'fixture undo product rollover'};
      await inTx(tx=>applyProductClaimRollover(tx,scope,reverse));
      expect((await inTx(tx=>applyProductClaimRollover(tx,scope,reverse))).idempotentReplay).toBe(true);
      await inTx(tx=>assertProductCreditCanReverseAfterRollover(tx,scope,claimId));
      expect((await inTx(tx=>readProductWithdrawalPurpose(tx,scope,3,'2027-01'))).options).toHaveLength(0);
      const secondMove=await inTx(tx=>applyProductClaimRollover(tx,scope,{...command,requestId:key(482)}));
      const payoutRow=await pool.request().query(`
       INSERT dbo.TblCashMove(ID,invType,inOut,BranchID,invDate,ExpINID,PaymentMethodID,GrandTolal,IsReversed,ReversalOfCashMoveId,invID)
       VALUES(9999,N'مصروفات',N'out',7,'2027-01-02',5,1,2,0,NULL,10000);
       INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,CashMoveID,IsVoided)
       OUTPUT INSERTED.ID VALUES(7,3,'2027-01-02',N'debit',N'advance',2,N'2027-01',N'TblCashMove',9999,9999,0);`);
      const payoutId=payoutRow.recordset[0].ID;
      await inTx(tx=>allocateProductTargetPayout(tx,scope,allocation(claimId,payoutId,200,483)));
      expect((await inTx(tx=>readVerifiedProductAllocatedWithdrawals(tx,scope,'2027-01',3))).rows[0].allocatedAdvanceMinor).toBe(200);
      expect((await inTx(tx=>readProductWithdrawalPurpose(tx,scope,3,'2027-01'))).options.find(v=>v.postingId===claimId)?.remainingMinor).toBe(400);
      await expect(inTx(tx=>applyProductClaimRollover(tx,scope,{...reverse,requestId:key(484),originalMoveId:secondMove.moveId}))).rejects.toThrow('remaining');
      await expect(inTx(tx=>allocateProductTargetPayout(tx,scope,allocation(claimId,payoutId,1,485)))).rejects.toThrow('exceeds');
      expect((await inTx(async tx=>readProductClaimBalances(tx,scope,await readProductPostingById(tx,scope,claimId)))).remaining.get('2026-12')).toBe(1400);
      expect((await totals()).productBalance).toBe(beforeClaim.productBalance);
      expect((await totals()).ordinarySalary).toBe(beforeClaim.ordinarySalary);

      const {productClaimFundingOpeningSql}=await import('@/lib/treasury/employeeFundingOpeningSql');
      const {addProductClaimFundingOpening}=await import('@/lib/hr/employeeMonthCarryover');
      const typedOpening=async(branchId:number,month:string)=>{
        const r=await pool.request().input('tenantId',genuineSql.UniqueIdentifier,tenant).input('branchId',genuineSql.Int,branchId).input('month',genuineSql.NVarChar(7),month).query(productClaimFundingOpeningSql);
        const sets=r.recordsets as unknown as [any[],{present:number;typedCount:number}[]];
        return addProductClaimFundingOpening({status:'verified',openingEmployeeFunding:100,actualInflow:20,actualOutflow:2,availableInflow:120,availableBalance:118},{tenantId:tenant,branchId,month,rows:sets[0],typedCount:sets[1][0].typedCount,present:sets[1][0].present===1});
      };
      expect(await inTx(tx=>readVerifiedProductClaimSettlementTotals(tx,scope,'2027-01'))).toEqual([{employeeId:3,productClaimSettlementCredits:12,productClaimSettlementDebits:6}]);
      expect(await typedOpening(7,'2027-01')).toMatchObject({openingEmployeeFunding:100,openingProductTargetFunding:6,productOpeningStatus:'verified',availableInflow:126,availableBalance:124});
      expect(await typedOpening(7,'2026-12')).toMatchObject({openingProductTargetFunding:0,productOpeningStatus:'verified'});
      expect(await typedOpening(8,'2027-01')).toMatchObject({openingProductTargetFunding:0,productOpeningStatus:'verified'});
      // Dashboard: January has no original sales, but actually paid 2 EGP
      // from December's carried 6 EGP claim, with 4 EGP still available.
      await pool.request().batch(`
        ALTER TABLE dbo.TblinvServDetail ADD ProID int NOT NULL DEFAULT 1;
        ALTER TABLE dbo.ProductTargetEarning ADD ProvenCogsMinor bigint null;
        CREATE TABLE dbo.TblPro(ProID int,TenantId uniqueidentifier,ProType nvarchar(20),CatID int);
        CREATE TABLE dbo.TblCat(CatID int,TenantId uniqueidentifier,CatType nvarchar(20));
        CREATE TABLE dbo.ProductTargetCorrectionLink(CorrectionEventId uniqueidentifier,TenantID uniqueidentifier,BranchID int,InvType nvarchar(20),InvID int,SourceRequestID uniqueidentifier,RevisionNo int,PriorCorrectionEventId uniqueidentifier null,Kind nvarchar(30),EffectiveCogsMinor bigint null);
        CREATE TABLE dbo.TblInvoiceCorrectionEvent(CorrectionEventId uniqueidentifier,TenantId uniqueidentifier,BranchId int,InvoiceType nvarchar(20),InvoiceId int,Disposition nvarchar(20),ReversalVerified bit,BeforeTotal decimal(19,2),AfterTotal decimal(19,2));
      `);
      const {readProductClaimDashboard}=await import('@/lib/reports/productClaimDashboard');
      const january=await inTx(tx=>readProductClaimDashboard(tx,scope,'2027-01-01','2027-01-31',{invoiceCount:0,total:0}));
      expect(january).toMatchObject({earnedMinor:0,completeEarnedCoverage:true,paid:{status:'verified',paidMinor:0},outstandingMinor:0,
        paidInMonthMinor:200,reversedPaidInMonthMinor:0,availableClaimInMonthMinor:400});
      await pool.request().query("INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,IsVoided) VALUES(7,3,'2027-01-01',N'credit',N'settlement',1,N'2027-01',N'ProductTargetClaimRollover:destination',999999,0)");
      expect(await typedOpening(7,'2027-01')).toMatchObject({openingEmployeeFunding:100,openingProductTargetFunding:0,productOpeningStatus:'review',availableInflow:120,availableBalance:118});
      await expect(inTx(tx=>readVerifiedProductClaimSettlementTotals(tx,scope,'2027-01'))).rejects.toThrow('mismatch');
    }finally{vi.unstubAllEnvs();await pool.close();}
  },90000);
});
