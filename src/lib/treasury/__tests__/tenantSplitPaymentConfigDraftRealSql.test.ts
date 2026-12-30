import { readFileSync } from 'node:fs';
import sql from 'mssql';
import { expect, it, vi } from 'vitest';
vi.mock('@/lib/db', async () => ({sql:(await import('mssql')).default}));
import { readTenantSplitPaymentConfigDraft, unpackTenantSplitPaymentConfigDraft, tenantSplitPaymentConfigDraftSql } from '../tenantSplitPaymentConfigDraft';

const error='TENANT_SPLIT_PAYMENT_CONFIG_UNAVAILABLE';
it('fails closed on missing, ambiguous or invalid ownership result; no global fallback',()=>{
  expect(()=>unpackTenantSplitPaymentConfigDraft([])).toThrow(error);
  const valid={ClearingPaymentMethodId:1,ExpenseCategoryId:2,IncomeCategoryId:3};
  expect(unpackTenantSplitPaymentConfigDraft([valid])).toEqual({clearingMethodId:1,expenseCatId:2,incomeCatId:3});
  expect(()=>unpackTenantSplitPaymentConfigDraft([valid,valid])).toThrow(error);
  for(const n of [0,-1,1.5,Infinity,2147483648]) expect(()=>unpackTenantSplitPaymentConfigDraft([{...valid,ClearingPaymentMethodId:n}])).toThrow(error);
  expect(()=>unpackTenantSplitPaymentConfigDraft([{...valid,IncomeCategoryId:2}])).toThrow(error);
  expect(tenantSplitPaymentConfigDraftSql).not.toContain('TblSettingValues');
});

const password=process.env.TENANT_CLEARING_DISPOSABLE_PASSWORD;
it.skipIf(!password)('uses own tenant config only; actual composite FKs, tenant status, canonical names and category directions fail closed', async()=>{
  const pool=await new sql.ConnectionPool({server:'127.0.0.1',database:'CasherTenantClearingSmoke',user:'sa',password,options:{encrypt:false,trustServerCertificate:true}}).connect();
  const a='abc00000-0000-4000-8000-000000000001',b='abc00000-0000-4000-8000-000000000002',c='abc00000-0000-4000-8000-000000000003';
  try {
    await pool.request().batch(`
      CREATE TABLE dbo.Tenant(TenantId uniqueidentifier PRIMARY KEY, Status nvarchar(20));
      CREATE TABLE dbo.TblPaymentMethods(PaymentID int PRIMARY KEY, TenantId uniqueidentifier NOT NULL, PaymentMethod nvarchar(200));
      CREATE UNIQUE INDEX UX_TblPaymentMethods_Tenant_PaymentID ON dbo.TblPaymentMethods(TenantId,PaymentID);
      CREATE TABLE dbo.TblExpINCat(ExpINID int PRIMARY KEY,TenantId uniqueidentifier NOT NULL,CatName nvarchar(200),ExpINType nvarchar(20));
      CREATE UNIQUE INDEX UX_TblExpINCat_Tenant_ExpINID ON dbo.TblExpINCat(TenantId,ExpINID);
      CREATE TABLE dbo.TblSettingValues(Name nvarchar(50),Value decimal(10,2));
      INSERT dbo.Tenant VALUES('${a}',N'active'),('${b}',N'active'),('${c}',N'active');
      INSERT dbo.TblPaymentMethods VALUES(9,'${a}',N'دفع متعدد - حساب تسوية'),(19,'${b}',N'دفع متعدد - حساب تسوية');
      INSERT dbo.TblExpINCat VALUES(101,'${a}',N'تحويل بين طرق الدفع - مصروف',N'مصروفات'),(102,'${a}',N'تحويل بين طرق الدفع - إيراد',N'ايرادات'),(201,'${b}',N'تحويل بين طرق الدفع - مصروف',N'مصروفات'),(202,'${b}',N'تحويل بين طرق الدفع - إيراد',N'ايرادات');
      INSERT dbo.TblSettingValues VALUES(N'SplitClearingMethodID',9),(N'SplitExpenseCatID',101),(N'SplitIncomeCatID',102);
    `);
    await pool.request().batch(readFileSync('docs/treasury/tenant-split-payment-config-draft.sql','utf8'));
    await pool.request().batch(readFileSync('docs/treasury/tenant-split-payment-config-draft.sql','utf8'));
    await expect(readTenantSplitPaymentConfigDraft(pool,a)).rejects.toThrow(error);
    await expect(readTenantSplitPaymentConfigDraft(pool,c)).rejects.toThrow(error);
    await expect(pool.request().query(`INSERT dbo.TenantSplitPaymentConfig VALUES('${b}',9,201,202)`)).rejects.toThrow();
    await expect(pool.request().query(`INSERT dbo.TenantSplitPaymentConfig VALUES('${a}',9,201,102)`)).rejects.toThrow();
    await expect(pool.request().query(`INSERT dbo.TenantSplitPaymentConfig VALUES('${a}',9,101,101)`)).rejects.toThrow();
    await pool.request().batch(`INSERT dbo.TenantSplitPaymentConfig VALUES('${a}',9,101,102),('${b}',19,201,202);`);
    await expect(pool.request().query(`INSERT dbo.TenantSplitPaymentConfig VALUES('${a}',9,101,102)`)).rejects.toThrow();
    expect(await readTenantSplitPaymentConfigDraft(pool,a)).toEqual({clearingMethodId:9,expenseCatId:101,incomeCatId:102});
    const tx=new sql.Transaction(pool); await tx.begin();
    try {expect(await readTenantSplitPaymentConfigDraft(tx,b)).toEqual({clearingMethodId:19,expenseCatId:201,incomeCatId:202});}
    finally {await tx.rollback();}
    await pool.request().query(`UPDATE dbo.TblPaymentMethods SET PaymentMethod=N'Wrong name' WHERE TenantId='${a}' AND PaymentID=9`);
    await expect(readTenantSplitPaymentConfigDraft(pool,a)).rejects.toThrow(error);
    expect(await readTenantSplitPaymentConfigDraft(pool,b)).toEqual({clearingMethodId:19,expenseCatId:201,incomeCatId:202});
    await pool.request().query(`UPDATE dbo.TblExpINCat SET ExpINType=N'ايرادات' WHERE TenantId='${b}' AND ExpINID=201`);
    await expect(readTenantSplitPaymentConfigDraft(pool,b)).rejects.toThrow(error);
    await pool.request().query(`UPDATE dbo.TblExpINCat SET ExpINType=N'مصروفات' WHERE TenantId='${b}' AND ExpINID=201; UPDATE dbo.Tenant SET Status=N'suspended' WHERE TenantId='${b}'`);
    await expect(readTenantSplitPaymentConfigDraft(pool,b)).rejects.toThrow(error);
  } finally { await pool.close(); }
},30000);
