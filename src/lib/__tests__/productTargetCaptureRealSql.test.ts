import {describe,it,expect,vi} from 'vitest';
import genuineSql from 'mssql';
import {readFileSync} from 'node:fs';
vi.mock('@/lib/db',()=>({sql:genuineSql}));
describe.runIf(process.env.PRODUCT_CAPTURE_FIXTURE==='1')('product earning capture against disposable SQL',()=>{
  it('validates scope, typed lines and cents; rejects duplicates and preserves atomic rollback',async()=>{
    const port=Number(process.env.PRODUCT_CAPTURE_PORT),password=process.env.PRODUCT_CAPTURE_PASSWORD;
    if(!password||!Number.isInteger(port)||port<=1024||port===1433||port===14330)throw Error('not disposable');
    if(process.env.DB_PASSWORD||process.env.DRVO_STAGING_DB_PASSWORD||process.env.CLOUD_DB_PASSWORD)throw Error('ambient DB credentials');
    const pool=await new genuineSql.ConnectionPool({server:'127.0.0.1',port,user:'sa',password,database:'CasherProductCaptureSmoke',options:{encrypt:false,trustServerCertificate:true}}).connect();
    try {
      const marker=await pool.request().query("SELECT CASE WHEN DB_NAME()=N'CasherProductCaptureSmoke' AND EXISTS(SELECT 1 FROM dbo.CaptureFixtureMarker WHERE ID=921) THEN 1 ELSE 0 END AS ok");
      expect(marker.recordset[0].ok).toBe(1);
      const tenant='da1bbe10-94ab-42b3-88bf-76dd0905b201',other='da1bbe10-94ab-42b3-88bf-76dd0905b999',date='2026-12-20';
      await pool.request().batch(`
        CREATE TABLE dbo.TblEmp(EmpID int primary key,TenantId uniqueidentifier,isActive bit);
        CREATE TABLE dbo.TblBranch(BranchID int primary key,IsActive bit);
        CREATE TABLE dbo.Location(TenantId uniqueidentifier,LegacyBranchId int);
        CREATE TABLE dbo.TblEmpBranchAssignment(EmpID int,BranchID int,IsActive bit,EffectiveFrom date,EffectiveTo date null);
        CREATE TABLE dbo.TblinvServHead(invID int,invType nvarchar(20),BranchID int,UserID int,GrandTotal decimal(10,2),invDate date);
        CREATE TABLE dbo.TblPro(ProID int,TenantId uniqueidentifier,PPrice decimal(10,2));
        CREATE TABLE dbo.TblinvServDetail(invID int,invType nvarchar(20),ProType nvarchar(20),ProID int,PPrice decimal(10,2),PValue decimal(10,2),Qty decimal(8,2));
        INSERT dbo.TblPro VALUES (11,'${tenant}',7.03),(12,'${tenant}',NULL),(13,'${tenant}',0),(14,'${other}',7.03);
        INSERT dbo.TblEmp VALUES(2,'${tenant}',1),(3,'${other}',1),(4,'${tenant}',0);
        INSERT dbo.TblBranch VALUES(7,1),(8,1);
        INSERT dbo.Location VALUES('${tenant}',7),('${other}',8);
        INSERT dbo.TblEmpBranchAssignment VALUES(2,7,1,'2026-01-01',NULL),(3,7,1,'2026-01-01',NULL),(4,7,1,'2026-01-01',NULL);
        INSERT dbo.TblinvServHead VALUES
          (100,N'مبيعات',7,1,100.03,'${date}'),(101,N'مبيعات',7,1,0,'${date}'),
          (102,N'مبيعات',7,1,10,'${date}'),(103,N'مبيعات',7,1,10,'${date}'),
          (104,N'مبيعات',7,1,10,'${date}'),(104,N'مبيعات',8,1,10,'${date}'),
          (105,N'مبيعات',7,1,10,'${date}'),(106,N'مبيعات',7,1,10,'${date}'),(107,N'مبيعات',7,1,10,'${date}'),(108,N'مبيعات',7,1,10,'${date}'),(109,N'مبيعات',7,1,10,'${date}');
        INSERT dbo.TblinvServDetail VALUES
          (100,N'مبيعات',N'pro',11,7.03,10.55,1.50),(100,N'مبيعات',N'pro',11,7.03,14.06,2),
          (101,N'مبيعات',N'pro',12,0,0,1),(102,N'مبيعات',N'serv',11,7.03,7.03,1),
          (103,N'مبيعات',N'pro',11,7.03,7.03,1),(104,N'مبيعات',N'pro',11,7.03,7.03,1),
          (105,N'مبيعات',N'pro',11,7.03,7.03,1),(106,N'مبيعات',N'pro',13,0,0,1),
          (107,N'مبيعات',N'pro',14,7.03,7.03,1),(108,N'مبيعات',N'pro',11,7.03,10.54,1.50),
          (109,N'مبيعات',N'pro',11,7.03,7.03,1),(109,N'مبيعات',N'pro',12,0,0,1);
      `);
      const ddl=readFileSync('docs/product-target-draft/apply-product-target-earning.sql','utf8');
      await pool.request().batch(ddl);await pool.request().batch(ddl);
      const {captureProductTargetEarning,completeProductTargetCapture,assertProductSellerSelection,PRODUCT_TARGET_CAPTURE_AVAILABLE}=await import('@/lib/sales/productTargetCapture');
      expect(PRODUCT_TARGET_CAPTURE_AVAILABLE).toBe(false);
      const input=(id:number)=>({tenantId:tenant,branchId:7,invId:id,invType:'مبيعات',sellerEmpId:2,operatorUserId:1,businessDate:date,lineCount:[100,109].includes(id)?2:1,requestId:'da1bbe10-94ab-42b3-88bf-76dd0905b'+String(id).padStart(3,'0')});
      const tx=async(fn:(t:genuineSql.Transaction)=>Promise<unknown>)=>{
        const t=new genuineSql.Transaction(pool);await t.begin(genuineSql.ISOLATION_LEVEL.SERIALIZABLE);
        try{await fn(t);await t.commit();}catch(e){try{await t.rollback();}catch{}throw e;}
      };
      const rows=async()=> (await pool.request().query('SELECT InvID,NetMinor,EarnedMinor,ProvenCogsMinor FROM dbo.ProductTargetEarning ORDER BY InvID')).recordset.map(r=>[r.InvID,Number(r.NetMinor),Number(r.EarnedMinor),r.ProvenCogsMinor===null?null:Number(r.ProvenCogsMinor)]);
      await expect(tx(t=>completeProductTargetCapture(t,{productTarget:{sellerEmpId:2},idempotency:{tenantId:tenant,requestId:input(100).requestId,branchId:7,userId:1},branchId:7,userID:1,invDate:date,items:[{}]},{invID:100,invType:'مبيعات'}))).rejects.toThrow('not available');
      const proof=(id:number,sellerEmpId?:number)=>({tenantId:tenant,branchId:7,operatorUserId:1,businessDate:date,invID:id,invType:'مبيعات',lineCount:input(id).lineCount,sellerEmpId});
      await expect(tx(t=>assertProductSellerSelection(t,proof(100)))).rejects.toThrow('explicit seller');
      await tx(async t=>expect(await assertProductSellerSelection(t,proof(100,2))).toBe(true));
      await tx(async t=>expect(await assertProductSellerSelection(t,proof(102))).toBe(false));
      await expect(tx(t=>assertProductSellerSelection(t,proof(102,2)))).rejects.toThrow('proven product-only');
      await expect(tx(t=>assertProductSellerSelection(t,proof(104,2)))).rejects.toThrow('Ambiguous');
      await tx(t=>captureProductTargetEarning(t,input(100)));
      await tx(t=>captureProductTargetEarning(t,input(101)));
      for(const id of [106,107,108,109]) await tx(t=>captureProductTargetEarning(t,input(id)));
      expect(await rows()).toEqual([[100,10003,2001,2461],[101,0,0,null],[106,1000,200,null],[107,1000,200,null],[108,1000,200,null],[109,1000,200,null]]);
      for(const v of [input(100),input(102),input(104),{...input(103),sellerEmpId:3},{...input(103),sellerEmpId:4},{...input(103),operatorUserId:9},{...input(103),businessDate:'2026-12-21'},{...input(103),lineCount:2},{...input(103),requestId:input(100).requestId}]){
        await expect(tx(t=>captureProductTargetEarning(t,v))).rejects.toThrow();
      }
      await expect(tx(async t=>{await captureProductTargetEarning(t,input(105));throw Error('simulated sale rollback');})).rejects.toThrow('simulated sale rollback');
      expect(await rows()).toEqual([[100,10003,2001,2461],[101,0,0,null],[106,1000,200,null],[107,1000,200,null],[108,1000,200,null],[109,1000,200,null]]);
      await expect(pool.request().query("UPDATE dbo.ProductTargetEarning SET SellerEmpID=4 WHERE InvID=100")).rejects.toThrow('immutable');
      await pool.request().query("UPDATE dbo.TblPro SET PPrice=99 WHERE ProID=11");
      await expect(pool.request().query("DELETE dbo.ProductTargetEarning WHERE InvID=100")).rejects.toThrow('immutable');
      expect(await rows()).toEqual([[100,10003,2001,2461],[101,0,0,null],[106,1000,200,null],[107,1000,200,null],[108,1000,200,null],[109,1000,200,null]]);
      // Now exercise the actual combined earning+ledger port in the same
      // transaction with the reviewed disposable migration. Never touch cash.
      async function migrate(path:string){
        for(const batch of readFileSync(path,'utf8').split(/^GO\s*$/im).filter(b=>b.trim()))await pool.request().batch(batch);
      }
      await pool.request().batch(`
        CREATE TABLE dbo.TblCashMove(ID int primary key,BranchID int,PaymentMethodID int,GrandTolal decimal(10,2),inOut nvarchar(10),IsReversed bit,ReversalOfCashMoveId int null,ExpINID int null,invDate date null,invType nvarchar(20) null);
      `);
      await migrate('db/migrations/create-tbl-emp-ledger-entry.sql');
      await pool.request().query('ALTER TABLE dbo.TblEmpLedgerEntry ADD BranchID int NOT NULL DEFAULT(7)');
      await migrate('db/migrations/add-employee-ledger-advance-repayment-reason.sql');
      await migrate('db/migrations/add-emp-ledger-entry-active-ref-unique.sql');
      await migrate('db/migrations/proposed-product-target-ledger.sql');
      await pool.request().batch(`
        INSERT dbo.TblinvServHead VALUES (110,N'مبيعات',7,1,100.03,'${date}'),(111,N'مبيعات',7,1,50,'${date}'),(112,N'مبيعات',7,1,0,'${date}');
        INSERT dbo.TblinvServDetail VALUES (110,N'مبيعات',N'pro',11,99,99,1),(111,N'مبيعات',N'pro',11,99,99,1),(112,N'مبيعات',N'pro',11,99,99,1);
      `);
      const {captureAndPostProductTarget}=await import('@/lib/sales/productTargetCapture');
      const ledgerRows=async()=> (await pool.request().query("SELECT EntryReason,EntryDirection,Amount,EmpID,BranchID,CashMoveID FROM dbo.TblEmpLedgerEntry ORDER BY ID")).recordset;
      vi.stubEnv('PRODUCT_TARGET_LEDGER_ENABLED','false');
      await expect(tx(t=>captureAndPostProductTarget(t,input(110)))).rejects.toThrow('disabled');
      expect((await rows()).some(r=>r[0]===110)).toBe(false);
      vi.stubEnv('PRODUCT_TARGET_LEDGER_ENABLED','true');
      await tx(async t=>{
        const result=await captureAndPostProductTarget(t,input(110));
        expect(result.kind).toBe('credit');
      });
      expect((await rows()).find(r=>r[0]===110)).toEqual([110,10003,2001,9900]);
      expect(await ledgerRows()).toEqual([{EntryReason:'product_target',EntryDirection:'credit',Amount:20.01,EmpID:2,BranchID:7,CashMoveID:null}]);
      await tx(async t=>expect((await captureAndPostProductTarget(t,input(112))).kind).toBe('zero'));
      expect((await rows()).find(r=>r[0]===112)).toEqual([112,0,0,9900]);
      expect(await ledgerRows()).toHaveLength(1);
      await pool.request().query("EXEC(N'CREATE TRIGGER dbo.CapturePostingFailure ON dbo.ProductTargetLedgerPosting AFTER INSERT AS THROW 51999, ''fixture posting rollback'', 1;')");
      await expect(tx(t=>captureAndPostProductTarget(t,input(111)))).rejects.toThrow('fixture posting rollback');
      expect((await rows()).some(r=>r[0]===111)).toBe(false);
      expect(await ledgerRows()).toHaveLength(1);
      await pool.request().query('DROP TRIGGER dbo.CapturePostingFailure');
      await migrate('db/migrations/proposed-invoice-correction-event.sql');
      await migrate('db/migrations/proposed-product-target-correction-link.sql');
      await migrate('db/migrations/proposed-invoice-correction-replacement.sql');
      await migrate('db/migrations/proposed-product-target-claim-rollover.sql');
      const readiness=await pool.request().batch(readFileSync('db/migrations/check-product-target-readiness.sql','utf8'));
      expect((readiness.recordsets as unknown as {status:string}[][])[0].every(row=>row.status==='PASS')).toBe(true);
      const {recordInvoiceCorrectionEvent}=await import('@/lib/sales/invoiceCorrectionEvent');
      const {accountProductTargetCorrection,assertProductMutationCoordinated,registerProductCorrectionMutation,assertNoUncoordinatedProductMutation}=await import('@/lib/services/productTargetCorrectionService');
      const correctionScope={tenantId:tenant,branchId:7,actorUserId:1};
      const ownership={branchId:7,businessDayId:1,shiftMoveId:1};
      await expect(tx(t=>assertProductMutationCoordinated(t,7,110))).rejects.toThrow('تصحيحاً موثقاً');
      await expect(tx(t=>assertNoUncoordinatedProductMutation(t,correctionScope,110))).rejects.toThrow('verified correction');
      await tx(async t=>{
        registerProductCorrectionMutation(t,correctionScope,110);
        await assertProductMutationCoordinated(t,7,110);
        await expect(assertProductMutationCoordinated(t,7,112)).rejects.toThrow('تصحيحاً موثقاً');
      });
      await tx(t=>assertProductMutationCoordinated(t,7,999));
      const originalSnapshot=(id:number,total:number,qty:number,paid:boolean)=>({
        header:{invID:id,invType:'مبيعات',invDate:date,BranchID:7,GrandTotal:total},
        details:[{ProID:11,ProType:'pro',Qty:qty}],payments:paid?[{PaymentMethodID:1,PayValue:total}]:[],
        cashMoves:paid?[{ID:510,PaymentMethodID:1,GrandTolal:total,inOut:'in'}]:[],
      });
      await pool.request().query("INSERT dbo.TblCashMove(ID,BranchID,PaymentMethodID,GrandTolal,inOut,IsReversed,ReversalOfCashMoveId) VALUES(510,7,1,100.03,N'in',0,NULL)");
      let audit=1;
      const correction=async(t:genuineSql.Transaction,id:number,oldData:ReturnType<typeof originalSnapshot>,newData:ReturnType<typeof originalSnapshot>|null,disposition:'edit'|'refund'|'cancel',reverseId?:number)=>{
        const paid=oldData.cashMoves.length>0,total=oldData.header.GrandTotal;
        const eid=await recordInvoiceCorrectionEvent(t,{tenantId:tenant,invoiceId:id,ownership,actorUserId:1,actorDisplayName:'fixture',reason:'fixture correction',
          proof:{total,paymentMethodId:1,allocations:paid?[{paymentMethodId:1,amount:total}]:[],cashIds:paid?[510]:[],cashTotal:paid?total:0,disposition},
          oldData,newData,auditId:audit++,reversalCashMoveId:reverseId});
        await accountProductTargetCorrection(t,correctionScope,id,eid);
      };
      const original=originalSnapshot(110,100.03,1,true),changed=originalSnapshot(110,100.03,2,true);
      await tx(t=>correction(t,110,original,original,'edit'));
      await tx(async t=>{
        await new genuineSql.Request(t).query("UPDATE dbo.TblinvServDetail SET Qty=2,PValue=198 WHERE invID=110");
        await correction(t,110,original,changed,'edit');
      });
      const links=async()=> (await pool.request().query('SELECT RevisionNo,Kind,EffectiveCogsMinor FROM dbo.ProductTargetCorrectionLink WHERE InvID=110 ORDER BY RevisionNo')).recordset.map(r=>[r.RevisionNo,r.Kind,r.EffectiveCogsMinor===null?null:Number(r.EffectiveCogsMinor)]);
      expect(await links()).toEqual([[2,'unchanged_credit',9900],[3,'unchanged_credit',null]]);
      expect(await ledgerRows()).toHaveLength(1);
      const refund=async(t:genuineSql.Transaction)=>{
        await new genuineSql.Request(t).query("UPDATE dbo.TblCashMove SET IsReversed=1 WHERE ID=510; INSERT dbo.TblCashMove(ID,BranchID,PaymentMethodID,GrandTolal,inOut,IsReversed,ReversalOfCashMoveId) VALUES(511,7,1,-100.03,N'in',0,510); DELETE dbo.TblinvServDetail WHERE invID=110; DELETE dbo.TblinvServHead WHERE invID=110;");
        await correction(t,110,changed,null,'refund',511);
      };
      await pool.request().query("EXEC(N'CREATE TRIGGER dbo.CorrectionPostingFailure ON dbo.ProductTargetLedgerPosting AFTER INSERT AS THROW 51999, ''fixture reversal rollback'', 1;')");
      await expect(tx(refund)).rejects.toThrow('fixture reversal rollback');
      expect(await links()).toHaveLength(2);expect(await ledgerRows()).toHaveLength(1);
      expect((await pool.request().query('SELECT COUNT(*) AS count FROM dbo.TblinvServHead WHERE invID=110')).recordset[0].count).toBe(1);
      expect((await pool.request().query('SELECT COUNT(*) AS count FROM dbo.TblCashMove WHERE ID=511')).recordset[0].count).toBe(0);
      await pool.request().query('DROP TRIGGER dbo.CorrectionPostingFailure');
      await tx(refund);
      expect(await links()).toEqual([[2,'unchanged_credit',9900],[3,'unchanged_credit',null],[4,'full_refund',null]]);
      expect(await ledgerRows()).toEqual([{EntryReason:'product_target',EntryDirection:'credit',Amount:20.01,EmpID:2,BranchID:7,CashMoveID:null},
        {EntryReason:'product_target_reversal',EntryDirection:'debit',Amount:20.01,EmpID:2,BranchID:7,CashMoveID:null}]);
      await tx(async t=>{
        await new genuineSql.Request(t).query("DELETE dbo.TblinvServDetail WHERE invID=112; DELETE dbo.TblinvServHead WHERE invID=112;");
        await correction(t,112,originalSnapshot(112,0,1,false),null,'cancel');
      });
      expect(await ledgerRows()).toHaveLength(2);
      expect((await pool.request().query("SELECT Kind FROM dbo.ProductTargetCorrectionLink WHERE InvID=112")).recordset).toEqual([{Kind:'full_void'}]);
      // Actual product allocation exclusion: partly product and wholly product
      // cash withdrawals remain intact in treasury; only proved amounts are removed from company view.
      await pool.request().batch(`
        CREATE TABLE dbo.TblExpINCat(ExpINID int primary key,TenantId uniqueidentifier,ExpINType nvarchar(20));
        CREATE TABLE dbo.TblPaymentMethods(PaymentID int primary key,TenantId uniqueidentifier);
        CREATE TABLE dbo.TblExpCatEmpMap(EmpID int,ExpINID int,TxnKind nvarchar(20),IsActive bit);
        INSERT dbo.TblExpINCat VALUES(21,'${tenant}',N'مصروفات');
        INSERT dbo.TblPaymentMethods VALUES(1,'${tenant}');
        INSERT dbo.TblExpCatEmpMap VALUES(2,21,N'advance',1);
        INSERT dbo.TblinvServHead VALUES (113,N'مبيعات',7,1,100,'${date}');
        INSERT dbo.TblinvServDetail VALUES (113,N'مبيعات',N'pro',11,99,99,1);
        INSERT dbo.TblCashMove VALUES(520,7,1,30,N'out',0,NULL,21,'2026-12-21',N'مصروفات'),(521,7,1,5,N'out',0,NULL,21,'2026-12-21',N'مصروفات');
        INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,CashMoveID,IsVoided,CreatedByUserID)
        VALUES(7,2,'2026-12-21',N'debit',N'advance',30,N'2026-12',N'TblCashMove',520,520,0,1),
        (7,2,'2026-12-21',N'debit',N'advance',5,N'2026-12',N'TblCashMove',521,521,0,1);
      `);
      await tx(t=>captureAndPostProductTarget(t,input(113)));
      const {allocateProductTargetPayout}=await import('@/lib/services/productTargetPayoutAllocationService');
      const {readPartnerProductAllocationEvidenceInTransaction}=await import('@/lib/services/partnerProductAllocationEvidence');
      const posting=(await pool.request().query('SELECT PostingID FROM dbo.ProductTargetLedgerPosting WHERE InvID=113')).recordset[0].PostingID;
      const payouts=(await pool.request().query('SELECT ID,CashMoveID FROM dbo.TblEmpLedgerEntry WHERE CashMoveID IN(520,521) ORDER BY CashMoveID')).recordset;
      vi.stubEnv('PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED','true');
      await tx(async t=>{
        for(const [index,amount] of [1500,500].entries()){
          await allocateProductTargetPayout(t,correctionScope,{creditPostingId:posting,payoutLedgerEntryId:payouts[index].ID,amountMinor:amount,requestId:'da1bbe10-94ab-42b3-88bf-76dd0905b'+String(120+index),reason:'fixture product payment'});
        }
      });
      await tx(async t=>{
        const evidence=await readPartnerProductAllocationEvidenceInTransaction(t,correctionScope,'2026-12');
        expect(evidence.employees).toMatchObject([{employeeId:2,allocatedAdvanceMinor:2000,allocatedPayoutMinor:0}]);
        expect(evidence.cashSlices.sort((a,b)=>a.cashMoveId-b.cashMoveId)).toEqual([
          {cashMoveId:520,categoryId:21,employeeId:2,allocatedMinor:1500,cashAmountMinor:3000},
          {cashMoveId:521,categoryId:21,employeeId:2,allocatedMinor:500,cashAmountMinor:500}]);
      });
      expect((await pool.request().query('SELECT SUM(GrandTolal) AS total FROM dbo.TblCashMove WHERE ID IN(520,521)')).recordset[0].total).toBe(35);
      // Archived 100/150 product payout documents: preview only, no retroactive allocation.
      await pool.request().batch(`
        ALTER TABLE dbo.TblCashMove ADD invID int null,EmpID int null,Notes nvarchar(100) null;
        ALTER TABLE dbo.TblBranch ADD BranchCode nvarchar(20) null;
        ALTER TABLE dbo.Location ADD BranchCode nvarchar(20) null,Status nvarchar(20) null;
        CREATE TABLE dbo.Tenant(TenantId uniqueidentifier primary key,Code nvarchar(30),Status nvarchar(20));
      `);
      await pool.request().batch(`
        UPDATE dbo.TblBranch SET BranchCode=N'GLEEM' WHERE BranchID=7;
        UPDATE dbo.Location SET BranchCode=N'GLEEM',Status=N'active' WHERE LegacyBranchId=7;
        INSERT dbo.Tenant VALUES('${tenant}',N'CASHER_BOOT',N'active');
        INSERT dbo.TblCashMove(ID,BranchID,PaymentMethodID,GrandTolal,inOut,IsReversed,ReversalOfCashMoveId,ExpINID,invDate,invType,invID,EmpID,Notes)
        VALUES(530,7,1,100,N'out',0,NULL,21,'2026-12-20',N'مصروفات',511550,2,N'محمد شعبان'),(531,7,1,150,N'out',0,NULL,21,'2026-12-20',N'مصروفات',511551,NULL,N'محمد شعبان');
        INSERT dbo.TblinvServHead VALUES(120,N'مبيعات',7,1,500,'2026-12-19'),(121,N'مبيعات',7,1,750,'2026-12-18'),(122,N'مبيعات',7,1,500,'2026-12-19');
        INSERT dbo.TblinvServDetail VALUES(120,N'مبيعات',N'pro',11,7.03,7.03,1),(121,N'مبيعات',N'pro',11,7.03,7.03,1),(122,N'مبيعات',N'serv',11,7.03,7.03,1);
      `);
      const {readHistoricalProductPayoutPreviewFromTransaction}=await import('@/lib/services/historicalProductPayoutPreview');
      await tx(async t=>{
        const review=await readHistoricalProductPayoutPreviewFromTransaction(t,{tenantId:tenant,branchId:7});
        expect(review.movements).toMatchObject([
         {documentId:511550,sourceStatus:'verified',cashMoveId:530,recipientEmployeeId:2,ledgerLinkCount:0,linkedDebitMinor:null,candidates:[{invoiceId:120,linkStatus:'candidate_only'}]},
         {documentId:511551,sourceStatus:'verified',cashMoveId:531,recipientEmployeeId:2,ledgerLinkCount:0,linkedDebitMinor:null,candidates:[{invoiceId:121,linkStatus:'candidate_only'}]}]);
        expect(review.applyEnabled).toBe(false);
      });
      expect((await pool.request().query('SELECT COUNT(*) AS n FROM dbo.TblEmpLedgerEntry WHERE CashMoveID IN(530,531)')).recordset[0].n).toBe(0);
      vi.unstubAllEnvs();
    } finally {await pool.close();}
  },90000);
});
