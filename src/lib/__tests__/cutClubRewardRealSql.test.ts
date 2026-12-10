import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import mssql from 'mssql';
import { randomUUID } from 'node:crypto';
vi.mock('@/lib/db', async () => ({
  sql: (await import('mssql')).default,
  getPool: () => { throw Error('UNEXPECTED_APP_POOL'); },
}));
import { runRewardPurchase } from '../cut-club/rewardSettlement';
import { createSqlRewardPurchasePort } from '../cut-club/sqlRewardPurchasePort';

// Dedicated disposable runner database. No live credentials, no migration,
// no customer/session proof: the caller authority callback is synthetic.
const enabled = process.env.CUT_CLUB_REWARD_DISPOSABLE_SQL === '1' &&
  process.env.CUT_CLUB_EPHEMERAL_SQL === '1' &&
  process.env.CI === 'true' &&
  process.env.CUT_CLUB_EPHEMERAL_HOST === '127.0.0.1';
const database = 'cutclub_reward_ci';
const tenant = '413d433e-f36b-1410-8820-009ec495c7e1';
const foreign = '513d433e-f36b-1410-8820-009ec495c7e2';
let a: mssql.ConnectionPool | undefined;
let b: mssql.ConnectionPool | undefined;
function connect(user: string, password: string, db: string) {
  return new mssql.ConnectionPool({
    server: '127.0.0.1', port: 1433, database: db, user, password,
    options: { encrypt: false, trustServerCertificate: true },
    pool: { min: 0, max: 3, idleTimeoutMillis: 5000 },
  }).connect();
}
async function identity(pool: mssql.ConnectionPool, db: string, login: string) {
  const r = await pool.request().query('SELECT DB_NAME() AS db, SUSER_SNAME() AS login');
  expect(r.recordset[0]).toMatchObject({ db, login });
}
const key = () => randomUUID();
function buy(customerId: number, itemId: number, idempotencyKey: string, pool = a!, tenantId = tenant) {
  return runRewardPurchase({
    owner: { tenantId, customerId, salonId: 7 },
    itemId, idempotencyKey, nowSeconds: Math.floor(Date.now()/1000),
    // Deliberately synthetic caller proof. SQL must still reject mismatched client ownership.
    verifyOwnedCustomerAndSalon: async () => true,
    port: createSqlRewardPurchasePort(pool),
  });
}
async function state(clientId: number, itemId: number) {
  const r = await a!.request().input('clientId', mssql.Int, clientId).input('itemId', mssql.Int, itemId).query(`
    SELECT l.PointsBalance AS balance,l.LifetimeRedeemedPoints AS redeemed,i.StockQuantity AS stock,
      (SELECT COUNT(*) FROM dbo.TblLoyaltyPointLedger WHERE ClientID=@clientId) AS ledger,
      (SELECT COUNT(*) FROM dbo.TblClientInventory WHERE ClientID=@clientId) AS vouchers,
      (SELECT COUNT(*) FROM dbo.CutClubRewardCommand WHERE CustomerId=@clientId) AS commands
    FROM dbo.TblClientLoyalty l CROSS JOIN dbo.TblLoyaltyStoreItem i
    WHERE l.ClientID=@clientId AND i.ItemID=@itemId
  `);
  return r.recordset[0];
}
describe.skipIf(!enabled)('Reward settlement — REAL disposable SQL concurrency (synthetic authority only)', () => {
  beforeAll(async () => {
    if (['DB_SERVER','CLOUD_DB_SERVER','DRVO_STAGING_DB_PASSWORD','DB_PASSWORD','CLOUD_DB_PASSWORD'].some(k => process.env[k]))
      throw Error('REFUSE_EXTERNAL_DATABASE_CONFIG');
    const saPassword = process.env.CUT_CLUB_EPHEMERAL_SA_PASSWORD;
    const agentPassword = process.env.CUT_CLUB_EPHEMERAL_AGENT_PASSWORD;
    if (!saPassword || !agentPassword) throw Error('MISSING_DISPOSABLE_CREDENTIALS');
    const master = await connect('sa', saPassword, 'master');
    try {
      await identity(master, 'master', 'sa');
      await master.request().query("IF DB_ID(N'cutclub_reward_ci') IS NOT NULL THROW 51920,'REWARD_CI_DB_MUST_NOT_EXIST',1;");
      await master.request().query('CREATE DATABASE [cutclub_reward_ci]');
    } finally { await master.close(); }
    const fixture = await connect('sa', saPassword, database);
    try {
      await identity(fixture, database, 'sa');
      await fixture.request().query(`
        CREATE USER [drvo_agent] FOR LOGIN [drvo_agent];
        ALTER ROLE db_datareader ADD MEMBER [drvo_agent];
        ALTER ROLE db_datawriter ADD MEMBER [drvo_agent];
        CREATE TABLE dbo.Tenant(TenantId UNIQUEIDENTIFIER PRIMARY KEY);
        CREATE TABLE dbo.TblClient(ClientID INT PRIMARY KEY,TenantId UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.Tenant(TenantId));
        CREATE TABLE dbo.TblLoyaltyTier(TierID INT PRIMARY KEY,SortOrder INT NOT NULL,IsActive BIT NOT NULL);
        CREATE TABLE dbo.TblLoyaltyStoreCategory(CategoryID INT PRIMARY KEY,SalonID INT NULL,IsActive BIT NOT NULL);
        CREATE TABLE dbo.TblPro(ProID INT PRIMARY KEY,TenantId UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.Tenant(TenantId),isDeleted BIT NOT NULL);
        CREATE TABLE dbo.TblClientLoyalty(ClientLoyaltyID INT PRIMARY KEY,ClientID INT NOT NULL REFERENCES dbo.TblClient(ClientID),
          PointsBalance DECIMAL(18,2) NOT NULL CHECK(PointsBalance>=0),LifetimeRedeemedPoints DECIMAL(18,2) NULL,
          TierID INT NOT NULL REFERENCES dbo.TblLoyaltyTier(TierID),IsActive BIT NOT NULL,UpdatedAt DATETIME2 NULL);
        CREATE TABLE dbo.TblLoyaltyStoreItem(ItemID INT PRIMARY KEY,CategoryID INT NOT NULL REFERENCES dbo.TblLoyaltyStoreCategory(CategoryID),
          SalonID INT NULL,ItemType NVARCHAR(50) NOT NULL,ServiceID INT NULL,MinTierID INT NULL,
          PriceCoins DECIMAL(18,2) NOT NULL,IsActive BIT NOT NULL,UnlimitedStock BIT NOT NULL,
          StockQuantity INT NOT NULL CHECK(StockQuantity>=0),ExpiresAfterDays INT NULL,UpdatedAt DATETIME2 NULL);
        CREATE TABLE dbo.TblLoyaltyPointLedger(LedgerID INT IDENTITY PRIMARY KEY,ClientID INT NOT NULL REFERENCES dbo.TblClient(ClientID),
          ClientLoyaltyID INT NOT NULL REFERENCES dbo.TblClientLoyalty(ClientLoyaltyID),MovementType NVARCHAR(50) NOT NULL,
          PointsDelta DECIMAL(18,2) NOT NULL,PointsBefore DECIMAL(18,2) NOT NULL,PointsAfter DECIMAL(18,2) NOT NULL,
          IdempotencyKey NVARCHAR(100) NOT NULL UNIQUE,CreatedAt DATETIME2 NOT NULL);
        CREATE TABLE dbo.TblClientInventory(InventoryID INT IDENTITY PRIMARY KEY,ClientID INT NOT NULL REFERENCES dbo.TblClient(ClientID),
          ItemID INT NOT NULL REFERENCES dbo.TblLoyaltyStoreItem(ItemID),Quantity INT NOT NULL,Status NVARCHAR(24) NOT NULL,
          PurchasePriceCoins DECIMAL(18,2) NOT NULL,VoucherCode VARCHAR(100) NOT NULL UNIQUE,PurchasedAt DATETIME2 NOT NULL,ExpiresAt DATETIME2 NULL,
          CONSTRAINT CK_CI_RejectVoucher CHECK(ItemID<>106));
        CREATE TABLE dbo.CutClubRewardCommand(TenantId UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.Tenant(TenantId),
          CustomerId INT NOT NULL REFERENCES dbo.TblClient(ClientID),SalonId INT NOT NULL,
          IdempotencyKey VARCHAR(64) COLLATE Latin1_General_100_BIN2 NOT NULL,ItemId INT NOT NULL,
          InventoryId INT NOT NULL REFERENCES dbo.TblClientInventory(InventoryID),CoinsCharged DECIMAL(18,2) NOT NULL,
          BalanceAfter DECIMAL(18,2) NOT NULL,VoucherCode VARCHAR(100) NOT NULL UNIQUE,
          PRIMARY KEY(TenantId,CustomerId,IdempotencyKey),
          CONSTRAINT CK_CI_RejectCommand CHECK(ItemId<>105));
        INSERT dbo.Tenant VALUES ('${tenant}'),('${foreign}');
        INSERT dbo.TblClient VALUES (101,'${tenant}'),(102,'${tenant}'),(103,'${tenant}'),(104,'${tenant}'),
          (105,'${tenant}'),(106,'${tenant}'),(107,'${tenant}'),(108,'${foreign}'),
          (109,'${tenant}'),(110,'${tenant}'),(111,'${foreign}');
        INSERT dbo.TblLoyaltyTier VALUES (1,1,1),(2,2,0);
        INSERT dbo.TblLoyaltyStoreCategory VALUES (1,NULL,1),(2,NULL,0);
        INSERT dbo.TblPro VALUES (1,'${tenant}',0),(2,'${foreign}',0),(3,'${tenant}',1);
        INSERT dbo.TblClientLoyalty(ClientLoyaltyID,ClientID,PointsBalance,LifetimeRedeemedPoints,TierID,IsActive)
          SELECT ClientID,ClientID,CASE WHEN ClientID=103 THEN 200 ELSE 500 END,0,1,1 FROM dbo.TblClient;
        INSERT dbo.TblLoyaltyStoreItem(ItemID,CategoryID,SalonID,ItemType,ServiceID,MinTierID,PriceCoins,IsActive,UnlimitedStock,StockQuantity,ExpiresAfterDays)
          VALUES (101,1,NULL,'FREE_SERVICE',1,NULL,200,1,0,2,30),
          (102,1,NULL,'FREE_SERVICE',1,NULL,200,1,0,1,30),
          (103,1,NULL,'FREE_SERVICE',1,NULL,200,1,0,2,30),
          (104,1,NULL,'FREE_SERVICE',2,NULL,200,1,0,1,30),
          (105,1,NULL,'FREE_SERVICE',1,NULL,200,1,0,1,30),
          (106,1,NULL,'FREE_SERVICE',1,NULL,200,1,0,1,30),
          (107,1,NULL,'FREE_SERVICE',3,NULL,200,1,0,1,30),
          (109,1,NULL,'FREE_SERVICE',1,2,200,1,0,1,30),
          (110,2,NULL,'FREE_SERVICE',1,NULL,200,1,0,1,30),
          (111,1,NULL,'FREE_SERVICE',1,NULL,200,1,0,1,30),
          (112,1,NULL,'FREE_SERVICE',1,NULL,200,1,0,3,30),
          (113,1,NULL,'FREE_SERVICE',2,NULL,200,1,0,1,30);
      `);
    } finally { await fixture.close(); }
    a = await connect('drvo_agent', agentPassword, database);
    b = await connect('drvo_agent', agentPassword, database);
    await identity(a, database, 'drvo_agent');
    await identity(b, database, 'drvo_agent');
  }, 60000);
  afterAll(async () => { await Promise.all([a?.close(), b?.close()]); });
  it('commits one receipt for concurrent same-key requests on separate pools', async () => {
    const k = key();
    const [x,y] = await Promise.all([buy(101,101,k,a),buy(101,101,k,b)]);
    expect(x.ok && y.ok).toBe(true);
    if (!x.ok || !y.ok) throw Error('SETTLEMENT_FAILED');
    expect([x.replayed,y.replayed].sort()).toEqual([false,true]);
    expect(x.receipt).toEqual(y.receipt);
    expect(await state(101,101)).toEqual({balance:300,redeemed:200,stock:1,ledger:1,vouchers:1,commands:1});
  });
  it('serializes two independent requests for the last stock unit', async () => {
    const results = await Promise.all([buy(102,102,key(),a),buy(102,102,key(),b)]);
    expect(results.filter(r=>r.ok)).toHaveLength(1);
    expect(results.filter(r=>!r.ok)).toEqual([{ok:false,reason:'out_of_stock'}]);
    expect(await state(102,102)).toEqual({balance:300,redeemed:200,stock:0,ledger:1,vouchers:1,commands:1});
  });
  it('serializes two independent requests against the available balance', async () => {
    const results = await Promise.all([buy(103,103,key(),a),buy(103,103,key(),b)]);
    expect(results.filter(r=>r.ok)).toHaveLength(1);
    expect(results.filter(r=>!r.ok)).toEqual([{ok:false,reason:'insufficient_coins'}]);
    expect(await state(103,103)).toEqual({balance:0,redeemed:200,stock:1,ledger:1,vouchers:1,commands:1});
  });
  it('denies foreign/deleted service, inactive tier/category and foreign account', async () => {
    for (const id of [104,107,109,110]) {
      expect(await buy(104,id,key())).toEqual({ok:false,reason:'not_eligible'});
      expect(await state(104,id)).toEqual({balance:500,redeemed:0,stock:1,ledger:0,vouchers:0,commands:0});
    }
    // Valid service/item for the caller's tenant: denial must be due to the
    // foreign customer, not an unrelated item eligibility failure.
    expect(await buy(108,111,key())).toEqual({ok:false,reason:'not_eligible'});
    expect(await state(108,111)).toEqual({balance:500,redeemed:0,stock:1,ledger:0,vouchers:0,commands:0});
    expect(await buy(107,111,key())).toMatchObject({ok:true,replayed:false});
    expect(await state(107,111)).toEqual({balance:300,redeemed:200,stock:0,ledger:1,vouchers:1,commands:1});
  });
  it('scopes ledger keys to customer and tenant while preserving request-key case', async () => {
    const k = 'SAME_REQUEST_KEY_NAMESPACE_01';
    const first = await buy(109,112,k);
    const second = await buy(110,112,k);
    const third = await buy(111,113,k,b,foreign);
    for (const result of [first,second,third]) expect(result).toMatchObject({ok:true,replayed:false});
    expect(await buy(109,112,k,a,tenant.toUpperCase())).toEqual({...first,replayed:true});
    expect(await buy(109,112,k.toLowerCase())).toMatchObject({ok:true,replayed:false});
    expect(await state(109,112)).toEqual({balance:100,redeemed:400,stock:0,ledger:2,vouchers:2,commands:2});
    expect(await state(110,112)).toEqual({balance:300,redeemed:200,stock:0,ledger:1,vouchers:1,commands:1});
    expect(await state(111,113)).toEqual({balance:300,redeemed:200,stock:0,ledger:1,vouchers:1,commands:1});
    const ledger = await a!.request().query(`
      SELECT IdempotencyKey FROM dbo.TblLoyaltyPointLedger WHERE ClientID IN (109,110,111)
    `);
    const keys = ledger.recordset.map(r=>String(r.IdempotencyKey));
    expect(keys).toHaveLength(4);
    expect(new Set(keys).size).toBe(4);
    expect(keys.every(k=>/^CLUB2-[a-f0-9]{64}$/.test(k))).toBe(true);
  });
  it('rolls back balance, lifetime totals, stock, ledger and voucher on final command failure', async () => {
    expect(await buy(105,105,key())).toEqual({ok:false,reason:'unavailable'});
    expect(await state(105,105)).toEqual({balance:500,redeemed:0,stock:1,ledger:0,vouchers:0,commands:0});
  });
  it('rolls back balance, lifetime totals, stock and ledger on voucher failure', async () => {
    expect(await buy(106,106,key())).toEqual({ok:false,reason:'unavailable'});
    expect(await state(106,106)).toEqual({balance:500,redeemed:0,stock:1,ledger:0,vouchers:0,commands:0});
  });
});
