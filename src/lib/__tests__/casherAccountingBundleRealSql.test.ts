import {describe,expect,it} from 'vitest';
import sql from 'mssql';
import {readFileSync} from 'node:fs';
import {ACCOUNTING_DDL_PATHS,ACCOUNTING_CHECK_PATHS,buildAccountingBundle,loadAccountingBundle,splitAccountingSqlBatches,verifyAccountingBundle,planAccountingBundle,applyAccountingBundle} from '../../../scripts/drvo/casher-accounting-bundle-core';

const sha='a'.repeat(40),root=process.cwd();
const approval=(plan:Awaited<ReturnType<typeof planAccountingBundle>>)=>({approvedSha:sha,approvedManifestDigest:plan.manifestDigest,approvedPlanDigest:plan.planDigest,approvalRef:'fixture-owner-approval',backupRef:'fixture-backup-sha',restoreVerifiedRef:'fixture-restore-proof'});
it('fixed manifest has only 6 additive migrations and 2 read-only checks; hashes and strict GO batches',()=>{
 const bundle=loadAccountingBundle(root,sha);
 expect(bundle.files.filter(f=>f.kind==='ddl').map(f=>f.path)).toEqual([...ACCOUNTING_DDL_PATHS]);
 expect(bundle.files.filter(f=>f.kind==='verify').map(f=>f.path)).toEqual([...ACCOUNTING_CHECK_PATHS]);
 expect(bundle.files.every(f=>!/historical/.test(f.path))).toBe(true);
 expect(bundle.manifestDigest).toMatch(/^[a-f0-9]{64}$/);expect(()=>verifyAccountingBundle(bundle)).not.toThrow();
 const altered={...bundle,files:bundle.files.map((f,i)=>i?f:{...f,sql:f.sql+'\nSELECT 1'})};
 expect(()=>verifyAccountingBundle(altered)).toThrow('hash mismatch');
 expect(splitAccountingSqlBatches('SELECT 1;\nGO\nSELECT 2;\nGO')).toEqual(['SELECT 1;','SELECT 2;']);
 expect(()=>splitAccountingSqlBatches('SELECT 1\nGO 2')).toThrow();
 expect(()=>splitAccountingSqlBatches(':r /tmp/file.sql')).toThrow();
});

describe.runIf(process.env.CASHER_ACCOUNTING_BUNDLE_FIXTURE==='1')('manual accounting bundle on isolated real SQL Server',()=>{
 it('read-only PLAN, exact approval gates, single transaction rollback, durable immutable receipt and replay',async()=>{
  const port=Number(process.env.CASHER_ACCOUNTING_BUNDLE_FIXTURE_PORT),password=process.env.CASHER_ACCOUNTING_BUNDLE_FIXTURE_PASSWORD;
  if(!password||!Number.isInteger(port)||port<1024||port===1433||port===14330||process.env.DB_PASSWORD||process.env.CLOUD_DB_PASSWORD||process.env.DRVO_STAGING_DB_PASSWORD)throw Error('Not disposable SQL');
  const pool=await new sql.ConnectionPool({server:'127.0.0.1',port,user:'sa',password,database:'CasherAccountingBundleSmoke',options:{encrypt:false,trustServerCertificate:true},requestTimeout:20000}).connect();
  try{
   const marker=await pool.request().query("SELECT CASE WHEN DB_NAME()=N'CasherAccountingBundleSmoke' AND EXISTS(SELECT 1 FROM dbo.CasherAccountingBundleFixtureMarker WHERE ID=818) THEN 1 ELSE 0 END AS ok");
   if(marker.recordset[0]?.ok!==1)throw Error('Missing disposable marker');
   await pool.request().batch("CREATE TABLE dbo.TblEmp(EmpID int NOT NULL PRIMARY KEY); CREATE TABLE dbo.TblCashMove(ID int NOT NULL PRIMARY KEY); INSERT dbo.TblEmp VALUES(1); INSERT dbo.TblCashMove VALUES(1);");
   const baselineScript=async(p:string)=>{for(const batch of splitAccountingSqlBatches(readFileSync(p,'utf8')))await pool.request().batch(batch);};
   await baselineScript('db/migrations/create-tbl-emp-ledger-entry.sql');
   await pool.request().batch("ALTER TABLE dbo.TblEmpLedgerEntry ADD BranchID int NOT NULL DEFAULT(7)");
   await baselineScript('db/migrations/add-employee-ledger-advance-repayment-reason.sql');await baselineScript('db/migrations/add-emp-ledger-entry-active-ref-unique.sql');
   await pool.request().batch("INSERT dbo.TblEmpLedgerEntry(EmpID,BranchID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,IsVoided) VALUES(1,7,'2026-12-01',N'credit',N'monthly_salary',100,N'2026-12',0)");
   const unchanged=async()=> (await pool.request().query('SELECT * FROM dbo.TblEmpLedgerEntry; SELECT * FROM dbo.TblCashMove;')).recordsets;
   const baseline=await unchanged();
   const bundle=loadAccountingBundle(root,sha);
   const plan=await planAccountingBundle(pool,bundle,'disposable');
   expect(plan).toMatchObject({status:'ready-to-apply',database:'CasherAccountingBundleSmoke',sourceSha:sha});
   expect(plan.files).toHaveLength(8);
   expect((await planAccountingBundle(pool,bundle,'disposable')).planDigest).toBe(plan.planDigest);
   const objects=async()=> (await pool.request().query("SELECT OBJECT_ID(N'dbo.TblInvoiceCorrectionEvent') AS eventTable, OBJECT_ID(N'dbo.ProductTargetEarning') AS earning,OBJECT_ID(N'dbo.CasherAccountingBundleReceipt') AS receipt;")).recordset[0];
   expect(await objects()).toEqual({eventTable:null,earning:null,receipt:null});
   await expect(planAccountingBundle(pool,bundle,'production')).rejects.toThrow('Unexpected database target');
   await expect(applyAccountingBundle(pool,bundle,'disposable',{...approval(plan),backupRef:''})).rejects.toThrow('backup');
   await expect(applyAccountingBundle(pool,bundle,'disposable',{...approval(plan),approvedManifestDigest:'b'.repeat(64)})).rejects.toThrow('digest');
   await expect(applyAccountingBundle(pool,bundle,'disposable',{...approval(plan),approvedPlanDigest:'b'.repeat(64)})).rejects.toThrow('PLAN changed');
   await pool.request().batch('ALTER TABLE dbo.TblEmpLedgerEntry ADD BundleFixtureDrift int NULL');
   await expect(applyAccountingBundle(pool,bundle,'disposable',approval(plan))).rejects.toThrow('PLAN changed');
   await pool.request().batch('ALTER TABLE dbo.TblEmpLedgerEntry DROP COLUMN BundleFixtureDrift');
   // SQL metadata column IDs can change after a reviewed alteration; re-plan.
   const approved=await planAccountingBundle(pool,bundle,'disposable');
   await pool.request().batch('CREATE TABLE dbo.ProductTargetEarning(Unexpected int)');
   expect((await planAccountingBundle(pool,bundle,'disposable')).status).toBe('blocked');
   await expect(applyAccountingBundle(pool,bundle,'disposable',approval(approved))).rejects.toThrow('blocked');
   await pool.request().batch('DROP TABLE dbo.ProductTargetEarning');
   const broken=buildAccountingBundle(sha,p=>Buffer.from(readFileSync(p,'utf8')+(p===ACCOUNTING_CHECK_PATHS[1]?"\nTHROW 51999,'fixture postcheck rollback',1;":"")));
   const brokenPlan=await planAccountingBundle(pool,broken,'disposable');
   await expect(applyAccountingBundle(pool,broken,'disposable',approval(brokenPlan))).rejects.toThrow('fixture postcheck rollback');
   expect(await objects()).toEqual({eventTable:null,earning:null,receipt:null});
   expect(await unchanged()).toEqual(baseline);
   const finalPlan=await planAccountingBundle(pool,bundle,'disposable');
   const receipt=await applyAccountingBundle(pool,bundle,'disposable',approval(finalPlan));
   expect(receipt.replayed).toBe(false);expect(receipt.receipt).toMatchObject({SourceSha:sha,ManifestDigest:bundle.manifestDigest,PlanDigest:finalPlan.planDigest,ApprovalRef:'fixture-owner-approval',BackupRef:'fixture-backup-sha',RestoreVerifiedRef:'fixture-restore-proof'});
   expect(await unchanged()).toEqual(baseline);
   expect((await planAccountingBundle(pool,bundle,'disposable')).status).toBe('already-applied');
   const replay=await applyAccountingBundle(pool,bundle,'disposable',approval(finalPlan));expect(replay.replayed).toBe(true);expect(replay.receipt.ReceiptID).toBe(receipt.receipt.ReceiptID);
   await expect(applyAccountingBundle(pool,bundle,'disposable',{...approval(finalPlan),approvalRef:'wrong-owner-approval'})).rejects.toThrow('separate reviewed reconciliation');
   await expect(pool.request().query("UPDATE dbo.CasherAccountingBundleReceipt SET ApprovalRef=N'changed'")).rejects.toThrow('immutable');
   await expect(pool.request().query("DELETE dbo.CasherAccountingBundleReceipt")).rejects.toThrow('immutable');
   expect((await pool.request().query('SELECT COUNT(*) AS n FROM dbo.CasherAccountingBundleReceipt')).recordset[0].n).toBe(1);
   expect((await pool.request().query("SELECT COUNT(*) AS n FROM sys.tables WHERE name IN(N'HistoricalDeduction47302CorrectionEvent',N'TblHistoricalInvoiceTypeCorrection')")).recordset[0].n).toBe(0);
  }finally{await pool.close();}
 },90000);
});
