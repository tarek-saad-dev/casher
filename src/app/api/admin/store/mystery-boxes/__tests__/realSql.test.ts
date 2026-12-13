import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import mssql from 'mssql';

const enabled = process.env.CUT_CLUB_EPHEMERAL_SQL === '1' &&
  process.env.CUT_CLUB_EPHEMERAL_HOST === '127.0.0.1' && process.env.CI === 'true';
const auth = vi.hoisted(() => ({ access: vi.fn(), owner: vi.fn() }));
let pool: mssql.ConnectionPool | null = null;
let owner: string;
let foreign: string;
vi.mock('@/lib/api-auth', () => ({
  requirePageAccess: auth.access,
  isAuthResult: (value: { ok?: boolean }) => value?.ok === true,
}));
vi.mock('@/platform/tenant/legacyBootstrapSeam', () => ({
  resolveLegacyBootstrapTenantId: auth.owner,
}));
vi.mock('@/lib/db', async () => ({
  sql: (await import('mssql')).default,
  getPool: async () => {
    if (!pool) throw Error('DISPOSABLE_CATALOG_POOL_NOT_READY');
    return pool;
  },
}));

import * as boxes from '../route';
import * as box from '../[id]/route';
import * as catalogItems from '../../items/route';
import * as catalogItem from '../../items/[id]/route';

const req = (method:string,body?:object) => new NextRequest('http://localhost/api/admin/store/mystery-boxes',{
  method, ...(body?{body:JSON.stringify(body),headers:{'Content-Type':'application/json'}}:{})
});
const id=(n:number)=>({params:Promise.resolve({id:String(n)})});
const payload={categoryId:1,minTierId:1,code:'BOX-SYNTHETIC',nameAr:'صندوق تجريبي',nameEn:'Synthetic box',
  priceCoins:20,stockQuantity:5,unlimitedStock:false,isActive:true,rewards:[
    {nameAr:'أ',nameEn:'A',rewardValue:50,probabilityWeight:40},
    {nameAr:'ب',nameEn:'B',rewardValue:100,probabilityWeight:60}
  ]};
describe.skipIf(!enabled)('Mystery box handlers on disposable SQL (page and owner authorization mocked)',()=>{
  beforeAll(async () => {
    const password = process.env.CUT_CLUB_EPHEMERAL_AGENT_PASSWORD;
    if (!password || process.env.DB_SERVER || process.env.CLOUD_DB_SERVER ||
        process.env.CUT_CLUB_STAGING_PASSWORD) throw Error('UNSAFE_CATALOG_TEST_ENV');
    pool = await new mssql.ConnectionPool({
      server: '127.0.0.1', port: 1433, database: 'last132_agent', user: 'drvo_agent', password,
      options: { encrypt: false, trustServerCertificate: true },
      connectionTimeout: 10000, requestTimeout: 15000, pool: { max: 2, min: 0, idleTimeoutMillis: 5000 },
    }).connect();
    const identity = await pool.request().query('SELECT DB_NAME() AS db, SUSER_SNAME() AS login');
    if (identity.recordset[0]?.db !== 'last132_agent' || identity.recordset[0]?.login !== 'drvo_agent') {
      throw Error('CATALOG_DISPOSABLE_IDENTITY_MISMATCH');
    }
    const tenants = await pool.request().query(
      "SELECT TenantId, Code FROM dbo.Tenant WHERE Status=N'active' AND Code IN (N'CUT_SALON_TEST',N'FOREIGN_TEST')"
    );
    owner = String(tenants.recordset.find(x => x.Code === 'CUT_SALON_TEST')?.TenantId ?? '');
    foreign = String(tenants.recordset.find(x => x.Code === 'FOREIGN_TEST')?.TenantId ?? '');
    if (!owner || !foreign || owner === foreign) throw Error('CATALOG_FIXTURE_TENANTS_MISSING');
    auth.owner.mockResolvedValue(owner);
  });
  afterAll(async () => { await pool?.close(); pool = null; });

  it('denies every foreign tenant handler before writes',async()=>{
    auth.access.mockResolvedValue({ok:true,tenantId:foreign});
    const snapshot=async()=> (await pool!.request().query("SELECT COUNT(*) AS n FROM dbo.TblLoyaltyStoreItem WHERE ItemType=N'MYSTERY_BOX'")).recordset[0].n;
    const before=await snapshot();
    for(const call of [()=>boxes.GET(),()=>boxes.POST(req('POST',payload)),
      ()=>box.PATCH(req('PATCH',{isActive:true}),id(15)),()=>box.DELETE(req('DELETE'),id(15))]){
      expect((await call()).status).toBe(404);
    }
    expect(await snapshot()).toBe(before);
  });
  it('validates references and rolls back the entire create on a synthetic reward constraint failure',async()=>{
    auth.access.mockResolvedValue({ok:true,tenantId:owner});
    const snapshot=async()=> (await pool!.request().query("SELECT COUNT(*) AS n FROM dbo.TblLoyaltyStoreItem WHERE ItemType=N'MYSTERY_BOX'; SELECT COUNT(*) AS n FROM dbo.TblMysteryBoxReward")).recordsets;
    const before=await snapshot();
    for(const invalid of [{...payload,categoryId:2},{...payload,minTierId:999},{...payload,stockQuantity:0}]){
      expect((await boxes.POST(req('POST',invalid))).status).toBe(400);
    }
    const bad={...payload,code:'BOX-ROLLBACK',rewards:[payload.rewards[0],{...payload.rewards[1],rewardValue:12345.67}]};
    expect((await boxes.POST(req('POST',bad))).status).toBe(500);
    expect(await snapshot()).toEqual(before);
  });
  it('creates a valid global box, scopes opened count, preserves reward history and deactivates',async()=>{
    auth.access.mockResolvedValue({ok:true,tenantId:owner});
    const created=await boxes.POST(req('POST',payload));
    expect(created.status).toBe(200);
    const n=(await created.json()).itemId;
    const stored=(await pool!.request().input('id',mssql.Int,n).query(
      'SELECT SalonID,DescriptionAr,DescriptionEn,StockQuantity,UnlimitedStock,IsActive FROM dbo.TblLoyaltyStoreItem WHERE ItemID=@id'
    )).recordset[0];
    expect(stored).toMatchObject({SalonID:null,DescriptionAr:'',DescriptionEn:'',StockQuantity:5,UnlimitedStock:false,IsActive:true});
    await pool!.request().input('id',mssql.Int,n).query(
      "INSERT dbo.TblClientInventory(InventoryID,ClientID,ItemID,Status) VALUES(90,7,@id,'USED'),(91,70,@id,'USED')");
    const response=await boxes.GET();
    expect(response.status).toBe(200);
    const actual=(await response.json()).boxes.find((v:{itemId:number})=>v.itemId===n);
    expect(actual).toMatchObject({totalOpened:1,stockQuantity:5,unlimitedStock:false});
    expect(actual.rewards.map((v:{probabilityWeight:number})=>v.probabilityWeight)).toEqual([40,60]);
    // Prove the dedicated policy cannot be bypassed by generic catalog APIs in the integrated build.
    expect((await catalogItems.POST(req('POST',{...payload,itemType:'MYSTERY_BOX'}))).status).toBe(400);
    expect((await catalogItem.PATCH(req('PATCH',{itemType:'MYSTERY_BOX'}),id(15))).status).toBe(400);
    expect((await catalogItem.PATCH(req('PATCH',{priceCoins:1}),id(n))).status).toBe(404);
    expect((await catalogItem.DELETE(req('DELETE'),id(n))).status).toBe(404);
    expect((await pool!.request().input('id',mssql.Int,n).query('SELECT PriceCoins,IsActive FROM dbo.TblLoyaltyStoreItem WHERE ItemID=@id')).recordset[0]).toMatchObject({PriceCoins:20,IsActive:true});
    expect((await box.PATCH(req('PATCH',{rewards:[]}),id(n))).status).toBe(409);
    expect((await box.DELETE(req('DELETE'),id(15))).status).toBe(404);
    expect((await box.DELETE(req('DELETE'),id(n))).status).toBe(200);
    expect((await box.PATCH(req('PATCH',{isActive:true}),id(n))).status).toBe(200);
    const rewards=(await pool!.request().input('id',mssql.Int,n).query(
      'SELECT SalonID,RewardItemID,RewardType,ProbabilityWeight FROM dbo.TblMysteryBoxReward WHERE BoxItemID=@id ORDER BY RewardID')).recordset;
    expect(rewards).toEqual([{SalonID:null,RewardItemID:null,RewardType:'COINS',ProbabilityWeight:40},{SalonID:null,RewardItemID:null,RewardType:'COINS',ProbabilityWeight:60}]);
  });
  it('does not activate an inactive limited box with no stock',async()=>{
    auth.access.mockResolvedValue({ok:true,tenantId:owner});
    const draft=await boxes.POST(req('POST',{...payload,code:'BOX-DRAFT',stockQuantity:0,isActive:false}));
    expect(draft.status).toBe(200);
    const n=(await draft.json()).itemId;
    expect((await box.PATCH(req('PATCH',{isActive:true}),id(n))).status).toBe(404);
    expect((await pool!.request().input('id',mssql.Int,n).query('SELECT IsActive FROM dbo.TblLoyaltyStoreItem WHERE ItemID=@id')).recordset[0].IsActive).toBe(false);
  });
});
