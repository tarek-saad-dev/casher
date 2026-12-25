import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mssql from 'mssql';
import { ensureStoreIncomeCategory } from '@/lib/services/storeIncomeService';

const enabled = process.env.STORE_INCOME_FIXTURE === '1';
const password = process.env.STORE_INCOME_FIXTURE_PASSWORD;
const dbName = 'CasherStoreIncomeTenantSmoke';
const tenantA = '10000000-0000-4000-8000-000000000001';
const tenantB = '10000000-0000-4000-8000-000000000002';
let pool: mssql.ConnectionPool;

describe.skipIf(!enabled)('tenant-local store-income category on disposable SQL', () => {
  beforeAll(async () => {
    if (!password?.startsWith('QaA!') || password.length !== 52) throw new Error('Missing isolated fixture password');
    pool = await new mssql.ConnectionPool({
      server: '127.0.0.1', port:1433, user:'sa', password, database:dbName,
      options:{ encrypt:false, trustServerCertificate:true }, connectionTimeout:10000, requestTimeout:10000,
    }).connect();
    const marker = await pool.request().query("SELECT DB_NAME() AS db, ID FROM dbo.CasherFixtureMarker");
    if (marker.recordset.length !== 1 || marker.recordset[0].db !== dbName || marker.recordset[0].ID !== 838) {
      throw new Error('Not the disposable store-income fixture');
    }
    await pool.request().batch(`
      CREATE TABLE dbo.TblExpINCat(
        ExpINID int IDENTITY PRIMARY KEY, TenantId uniqueidentifier NULL,
        CatName nvarchar(200) NOT NULL, ExpINType nvarchar(50) NOT NULL,
        IsActive bit NOT NULL DEFAULT 1
      );
      CREATE TABLE dbo.TblEmp(EmpID int PRIMARY KEY,TenantId uniqueidentifier NOT NULL);
      CREATE TABLE dbo.TblExpCatEmpMap(MapID int IDENTITY PRIMARY KEY, ExpINID int NOT NULL REFERENCES dbo.TblExpINCat(ExpINID), EmpID int NULL, IsActive bit NULL);
      INSERT dbo.TblEmp VALUES(1,'${tenantA}'),(2,'${tenantB}');
    `);
  });
  beforeEach(async () => {
    await pool.request().batch('DELETE dbo.TblExpCatEmpMap; DELETE dbo.TblExpINCat;');
  });
  afterAll(async () => { await pool?.close(); });

  async function addCategory(tenantId: string | null, categoryName: string, active: boolean, mappedEmpId = tenantId===tenantA ? 1 : 2) {
    const result = await pool.request()
      .input('tenantId',mssql.UniqueIdentifier,tenantId).input('name',mssql.NVarChar(200),categoryName)
      .input('active',mssql.Bit,active)
      .query(`INSERT dbo.TblExpINCat(TenantId,CatName,ExpINType,IsActive)
          OUTPUT inserted.ExpINID AS id VALUES(@tenantId,@name,N'ايرادات',@active);`);
    const id = Number(result.recordset[0].id);
    await pool.request().input('id',mssql.Int,id).input('empId',mssql.Int,mappedEmpId).query('INSERT dbo.TblExpCatEmpMap(ExpINID,EmpID,IsActive) VALUES(@id,@empId,1)');
    return id;
  }

  async function state(id:number) {
    const result = await pool.request().input('id',mssql.Int,id).query(`
      SELECT CAST(c.TenantId AS nvarchar(36)) AS tenantId, c.IsActive AS active,
        (SELECT COUNT(*) FROM dbo.TblExpCatEmpMap m WHERE m.ExpINID=c.ExpINID AND ISNULL(m.IsActive,1)=1) AS activeMappings
      FROM dbo.TblExpINCat c WHERE c.ExpINID=@id;
    `);
    return result.recordset[0];
  }

  async function ensure(tenantId?:string|null, kind:'other_business_income'|'non_revenue_cash_in'='other_business_income') {
    const tx = pool.transaction();
    await tx.begin();
    try {
      const result = await ensureStoreIncomeCategory(tx,kind,tenantId);
      await tx.commit();
      return result;
    } catch (err) {
      try { await tx.rollback(); } catch { /* fixture transaction already aborted */ }
      throw err;
    }
  }

  it('creates a local category instead of reactivating a foreign one', async () => {
    const foreign = await addCategory(tenantB,'إيراد آخر للمحل',false);
    const selected = await ensure(tenantA);
    expect(selected.expInId).not.toBe(foreign);
    expect(await state(selected.expInId)).toEqual({tenantId:tenantA,active:true,activeMappings:0});
    expect(await state(foreign)).toEqual({tenantId:tenantB,active:false,activeMappings:1});
    expect((await ensure(tenantA)).expInId).toBe(selected.expInId);
  });

  it('does not reuse a tenant-less legacy category', async () => {
    const orphan = await addCategory(null,'تحصيل غير ربحي',false);
    const selected = await ensure(tenantA,'non_revenue_cash_in');
    expect(selected.expInId).not.toBe(orphan);
    expect(await state(selected.expInId)).toEqual({tenantId:tenantA,active:true,activeMappings:0});
    expect(await state(orphan)).toEqual({tenantId:null,active:false,activeMappings:1});
  });

  it('rejects missing tenant without reviving any majority-tenant category', async () => {
    const foreign = await addCategory(tenantB,'إيراد آخر للمحل',false);
    await expect(ensure()).rejects.toThrow();
    expect(await state(foreign)).toEqual({tenantId:tenantB,active:false,activeMappings:1});
  });

  it('refuses to mutate a local category mapped to a foreign employee', async () => {
    const local = await addCategory(tenantA,'إيراد آخر للمحل',false,2);
    await expect(ensure(tenantA)).rejects.toThrow();
    expect(await state(local)).toEqual({tenantId:tenantA,active:false,activeMappings:1});
  });

  it('refuses to mutate a local category with missing employee evidence', async () => {
    const local = await addCategory(tenantA,'إيراد آخر للمحل',false,999);
    await expect(ensure(tenantA)).rejects.toThrow();
    expect(await state(local)).toEqual({tenantId:tenantA,active:false,activeMappings:1});
  });

  it('reactivates the actual local category and only clears its employee mappings', async () => {
    const foreign = await addCategory(tenantB,'إيراد آخر للمحل',false);
    const local = await addCategory(tenantA,'إيراد آخر للمحل',false);
    expect((await ensure(tenantA)).expInId).toBe(local);
    expect(await state(local)).toEqual({tenantId:tenantA,active:true,activeMappings:0});
    expect(await state(foreign)).toEqual({tenantId:tenantB,active:false,activeMappings:1});
  });
});
