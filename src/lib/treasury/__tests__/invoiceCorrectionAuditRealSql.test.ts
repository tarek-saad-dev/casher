import { readFileSync } from 'node:fs';
import sql from 'mssql';
import { expect, it } from 'vitest';
import { invoiceCorrectionAuditSql, invoiceCorrectionAuditWithReplacementSql, invoiceCorrectionRisk } from '../invoiceCorrectionAudit';

const password=process.env.INVOICE_AUDIT_DISPOSABLE_PASSWORD;
it.skipIf(!password)('scopes events, redacts snapshots and requires live replacement cash',async()=>{
  const pool=await new sql.ConnectionPool({server:'127.0.0.1',database:'CasherInvoiceAuditSmoke',user:'sa',password,options:{encrypt:false,trustServerCertificate:true}}).connect();
  const tenant='abc00000-0000-4000-8000-000000000001';
  const day=new Date('2026-12-23T00:00:00Z');
  const rowId='abc00000-0000-4000-8000-000000000004';
  try{
    await pool.request().batch(`
    CREATE TABLE dbo.TblInvoiceCorrectionEvent(CorrectionEventId uniqueidentifier, TenantId uniqueidentifier, BranchId int, InvoiceId int,
      InvoiceType nvarchar(20), OriginalBusinessDayId int, OriginalShiftId int, OccurredAt datetime2(3), Disposition nvarchar(20), ReasonCode nvarchar(40),
      ActorDisplayName nvarchar(160), BeforeTotal decimal(18,2), AfterTotal decimal(18,2), ReversalVerified bit, OriginalCashTotal decimal(18,2),
      ResultCashTotal decimal(18,2), Reason nvarchar(500), OldData nvarchar(max), NewData nvarchar(max),SourceAuditId bigint IDENTITY(1,1));
    CREATE TABLE dbo.TblInvoiceCorrectionReplacement(CorrectionEventId uniqueidentifier, TenantId uniqueidentifier, BranchId int,
      NewInvoiceId int, NewInvoiceType nvarchar(20), ReconciledCashTotal decimal(18,2), EvidenceJson nvarchar(max));
    CREATE TABLE dbo.TblCashMove(ID int,invID int,invType nvarchar(20),BranchID int,inOut nvarchar(3),GrandTolal decimal(18,2),IsReversed bit,ReversalOfCashMoveId int NULL);
    CREATE TABLE dbo.TblinvServHead(invID int, invType nvarchar(20), BranchID int, GrandTotal decimal(18,2));
    INSERT dbo.TblInvoiceCorrectionEvent VALUES
      ('${rowId}','${tenant}',4,99,N'مبيعات',5,6,'2026-12-23T02:05:23.123',N'refund',N'refund_confirmed',N'Synthetic manager',200,NULL,1,200,0,'PRIVATE','PRIVATE','PRIVATE'),
      (NEWID(),'${tenant}',7,100,N'مبيعات',5,6,'2026-12-23T02:05:23',N'cancel',N'unpaid_cancel',NULL,200,NULL,0,0,0,'PRIVATE','PRIVATE',NULL),
      (NEWID(),NEWID(),4,101,N'مبيعات',5,6,'2026-12-23T02:05:23',N'cancel',N'unpaid_cancel',NULL,200,NULL,0,0,0,'PRIVATE','PRIVATE',NULL),
      (NEWID(),'${tenant}',4,101,N'مبيعات بالكارت',5,6,'2026-12-23T02:05:23',N'cancel',N'unpaid_cancel',NULL,200,NULL,0,0,0,'PRIVATE','PRIVATE',NULL);
    INSERT dbo.TblInvoiceCorrectionReplacement VALUES ('${rowId}','${tenant}',4,200,N'مبيعات',200,'{"newCashMoveId":300}');
    INSERT dbo.TblinvServHead VALUES (200,N'مبيعات',4,200);
    INSERT dbo.TblCashMove VALUES (300,200,N'مبيعات',4,N'in',200,0,NULL);
    `);
    const query=async(statement:string)=>(await pool.request().input('tenantId',sql.UniqueIdentifier,tenant).input('branchId',sql.Int,4)
      .input('fromUtc',sql.DateTime2,day).input('toUtc',sql.DateTime2,new Date(+day+86400000)).query(statement)).recordset;
    const base=await query(invoiceCorrectionAuditSql);
    expect(base).toHaveLength(1);
    expect(base[0].invoiceType).toBe('مبيعات');
    expect(Number(base[0].recordedCount)).toBe(1);
    expect(JSON.stringify(base)).not.toContain('PRIVATE');
    const linked=await query(invoiceCorrectionAuditWithReplacementSql);
    expect(linked[0]).toMatchObject({invoiceId:99,replacementInvoiceId:200,replacementVerified:true});
    expect(invoiceCorrectionRisk(linked[0])).toBe('SAFE');
    await pool.request().query('UPDATE dbo.TblCashMove SET IsReversed=1 WHERE ID=300');
    const stale=await query(invoiceCorrectionAuditWithReplacementSql);
    expect(stale[0]).toMatchObject({replacementInvoiceId:200,replacementVerified:false});
    expect(invoiceCorrectionRisk(stale[0])).toBe('DANGER');
    const v1='abc00000-0000-4000-8000-000000000011',v2='abc00000-0000-4000-8000-000000000012';
    const proof=(before:number,after:number,prior:string|null,stable:boolean)=>JSON.stringify({version:{requestId:'abc00000-0000-4000-8000-000000000099',revisionBefore:before,revisionAfter:after,priorEventId:prior,beforeFingerprint:'a'.repeat(64),afterFingerprint:'a'.repeat(64),sameReceiptVerified:true,ledgerStable:stable,noMutation:true}});
    await pool.request().input('v1',sql.UniqueIdentifier,v1).input('v2',sql.UniqueIdentifier,v2).input('tenant',sql.UniqueIdentifier,tenant).input('p1',sql.NVarChar(sql.MAX),proof(0,1,null,true)).input('p2',sql.NVarChar(sql.MAX),proof(1,2,v1,false)).query(`INSERT dbo.TblInvoiceCorrectionEvent VALUES
      (@v1,@tenant,4,501,N'مبيعات',5,6,'2026-12-23T03:00:00',N'edit',N'same_money_reissue',N'Fixture',800,800,1,800,800,'PRIVATE','PRIVATE',@p1),
      (@v2,@tenant,4,501,N'مبيعات',5,6,'2026-12-23T03:01:00',N'edit',N'same_money_reissue',N'Fixture',800,800,1,800,800,'PRIVATE','PRIVATE',@p2)`);
    const versioned=(await query(invoiceCorrectionAuditWithReplacementSql)).filter(r=>r.invoiceId===501);
    expect(versioned).toHaveLength(2);
    expect(versioned.find(r=>r.versionAfter===1)).toMatchObject({disposition:'reissue',versionKnown:true,sameReceiptVerified:true,versionLedgerStable:true});
    expect(invoiceCorrectionRisk(versioned.find(r=>r.versionAfter===1)!)).toBe('SAFE');
    expect(invoiceCorrectionRisk(versioned.find(r=>r.versionAfter===2)!)).toBe('MEDIUM');
    expect(JSON.stringify(versioned)).not.toContain('PRIVATE');
    await pool.request().query(`WITH N AS (SELECT TOP(205) ROW_NUMBER() OVER(ORDER BY (SELECT NULL)) i FROM sys.all_objects) INSERT dbo.TblInvoiceCorrectionEvent SELECT NEWID(),'${tenant}',4,1000+i,N'مبيعات',5,6,'2026-12-23T04:00:00',N'cancel',N'unpaid_cancel',NULL,0,NULL,1,0,0,'PRIVATE','PRIVATE',NULL FROM N`);
    const capped=await query(invoiceCorrectionAuditWithReplacementSql);
    expect(capped).toHaveLength(201);
    expect(Number(capped[0].recordedCount)).toBe(208);
  }finally{await pool.close();}
},30000);

it.skipIf(!password)('applies exact reviewed additive schema in order without modifying pre-existing rows, protects event identity and supports scoped report',async()=>{
  const pool=await new sql.ConnectionPool({server:'127.0.0.1',database:'CasherInvoiceAuditDdl',user:'sa',password,options:{encrypt:false,trustServerCertificate:true}}).connect();
  const apply=async(name:string)=>{
    const script=readFileSync('db/migrations/'+name,'utf8');
    for(const batch of script.split(/^GO\s*$/gmi).map(s=>s.trim()).filter(Boolean)) await pool.request().batch(batch);
  };
  const event='proposed-invoice-correction-event.sql', link='proposed-invoice-correction-replacement.sql';
  const tenant='abc00000-0000-4000-8000-000000000001', id='abc00000-0000-4000-8000-000000000004';
  try {
    await pool.request().batch('CREATE TABLE dbo.Unrelated(ID int NOT NULL); INSERT dbo.Unrelated VALUES(42);');
    await expect(apply('check-invoice-correction-readiness.sql')).rejects.toThrow();
    await expect(apply(link)).rejects.toThrow();
    await apply(event); await apply(link);
    await apply('check-invoice-correction-readiness.sql');
    await pool.request().query(`INSERT dbo.TblInvoiceCorrectionEvent(CorrectionEventId,TenantId,BranchId,InvoiceId,InvoiceType,OriginalBusinessDayId,OriginalShiftId,ActorUserId,OccurredAt,Disposition,ReasonCode,Reason,BeforeTotal,OriginalCashTotal,ResultCashTotal,ReversalVerified,OldData,SourceAuditId)
       VALUES ('${id}','${tenant}',4,99,N'مبيعات',5,6,7,'2026-12-23T02:05:23',N'cancel',N'unpaid_cancel',N'private',0,0,0,1,N'{}',1)`);
    await apply(event); await apply(link);
    await apply('check-invoice-correction-readiness.sql');
    expect((await pool.request().query('SELECT ID FROM dbo.Unrelated')).recordset).toEqual([{ID:42}]);
    const read=await pool.request().input('tenantId',sql.UniqueIdentifier,tenant).input('branchId',sql.Int,4).input('fromUtc',sql.DateTime2,new Date('2026-12-23T00:00:00Z')).input('toUtc',sql.DateTime2,new Date('2026-12-24T00:00:00Z')).query(invoiceCorrectionAuditSql);
    expect(read.recordset).toHaveLength(1);
    expect(read.recordset[0]).toMatchObject({invoiceId:99,invoiceType:'مبيعات'});
    await expect(pool.request().query('UPDATE dbo.TblInvoiceCorrectionEvent SET BeforeTotal=10')).rejects.toThrow();
    await expect(pool.request().query('DELETE dbo.TblInvoiceCorrectionEvent')).rejects.toThrow();
    await expect(pool.request().query(`INSERT dbo.TblInvoiceCorrectionEvent(CorrectionEventId,TenantId,BranchId,InvoiceId,InvoiceType,OriginalBusinessDayId,OriginalShiftId,ActorUserId,Disposition,ReasonCode,Reason,BeforeTotal,OriginalCashTotal,ResultCashTotal,ReversalVerified,OldData,SourceAuditId)
       VALUES (NEWID(),'${tenant}',4,99,N'مبيعات',5,6,7,N'cancel',N'unpaid_cancel',N'private',0,0,0,1,N'{}',1)`)).rejects.toThrow();
    await pool.request().query(`INSERT dbo.TblInvoiceCorrectionReplacement(CorrectionEventId,TenantId,BranchId,NewInvoiceId,NewInvoiceType,ActorUserId,ReconciledCashTotal,EvidenceJson)
       VALUES ('${id}','${tenant}',4,100,N'مبيعات',7,10,N'{}')`);
    await expect(pool.request().query('UPDATE dbo.TblInvoiceCorrectionReplacement SET ReconciledCashTotal=11')).rejects.toThrow();
    await expect(pool.request().query('DELETE dbo.TblInvoiceCorrectionReplacement')).rejects.toThrow();
    await expect(pool.request().query(`INSERT dbo.TblInvoiceCorrectionReplacement(CorrectionEventId,TenantId,BranchId,NewInvoiceId,NewInvoiceType,ActorUserId,ReconciledCashTotal,EvidenceJson)
       VALUES (NEWID(),'${tenant}',4,101,N'مبيعات',7,10,N'{}')`)).rejects.toThrow();
  } finally { await pool.close(); }
},30000);
