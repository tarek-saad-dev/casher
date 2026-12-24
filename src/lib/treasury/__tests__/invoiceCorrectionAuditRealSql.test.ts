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
      ResultCashTotal decimal(18,2), Reason nvarchar(500), OldData nvarchar(max), NewData nvarchar(max));
    CREATE TABLE dbo.TblInvoiceCorrectionReplacement(CorrectionEventId uniqueidentifier, TenantId uniqueidentifier, BranchId int,
      NewInvoiceId int, NewInvoiceType nvarchar(20), ReconciledCashTotal decimal(18,2), EvidenceJson nvarchar(max));
    CREATE TABLE dbo.TblCashMove(ID int,invID int,invType nvarchar(20),BranchID int,inOut nvarchar(3),GrandTolal decimal(18,2),IsReversed bit,ReversalOfCashMoveId int NULL);
    CREATE TABLE dbo.TblinvServHead(invID int, invType nvarchar(20), BranchID int, GrandTotal decimal(18,2));
    INSERT dbo.TblInvoiceCorrectionEvent VALUES
      ('${rowId}','${tenant}',4,99,N'مبيعات',5,6,'2026-12-23T02:05:23.123',N'refund',N'refund_confirmed',N'Synthetic manager',200,NULL,1,200,0,'PRIVATE','PRIVATE','PRIVATE'),
      (NEWID(),'${tenant}',7,100,N'مبيعات',5,6,'2026-12-23T02:05:23',N'cancel',N'unpaid_cancel',NULL,200,NULL,0,0,0,'PRIVATE','PRIVATE',NULL),
      (NEWID(),NEWID(),4,101,N'مبيعات',5,6,'2026-12-23T02:05:23',N'cancel',N'unpaid_cancel',NULL,200,NULL,0,0,0,'PRIVATE','PRIVATE',NULL);
    INSERT dbo.TblInvoiceCorrectionReplacement VALUES ('${rowId}','${tenant}',4,200,N'مبيعات',200,'{"newCashMoveId":300}');
    INSERT dbo.TblinvServHead VALUES (200,N'مبيعات',4,200);
    INSERT dbo.TblCashMove VALUES (300,200,N'مبيعات',4,N'in',200,0,NULL);
    `);
    const query=async(statement:string)=>(await pool.request().input('tenantId',sql.UniqueIdentifier,tenant).input('branchId',sql.Int,4)
      .input('fromUtc',sql.DateTime2,day).input('toUtc',sql.DateTime2,new Date(+day+86400000)).query(statement)).recordset;
    const base=await query(invoiceCorrectionAuditSql);
    expect(base).toHaveLength(1);
    expect(JSON.stringify(base)).not.toContain('PRIVATE');
    const linked=await query(invoiceCorrectionAuditWithReplacementSql);
    expect(linked[0]).toMatchObject({invoiceId:99,replacementInvoiceId:200,replacementVerified:true});
    expect(invoiceCorrectionRisk(linked[0])).toBe('SAFE');
    await pool.request().query('UPDATE dbo.TblCashMove SET IsReversed=1 WHERE ID=300');
    const stale=await query(invoiceCorrectionAuditWithReplacementSql);
    expect(stale[0]).toMatchObject({replacementInvoiceId:200,replacementVerified:false});
    expect(invoiceCorrectionRisk(stale[0])).toBe('DANGER');
  }finally{await pool.close();}
},30000);
