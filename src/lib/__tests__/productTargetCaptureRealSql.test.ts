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
      vi.unstubAllEnvs();
    } finally {await pool.close();}
  },90000);
});
