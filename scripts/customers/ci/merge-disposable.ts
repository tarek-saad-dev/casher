/**
 * Disposable SQL Server check for the duplicate-phone merge. Only a localhost container on GitHub
 * Actions (CI=true, CUSTOMER_MERGE_EPHEMERAL_SQL=1); never a VPS.
 */
import assert from 'node:assert/strict';
import sql from 'mssql';
import { mergeDuplicatePhones, type MergeAudit } from '../duplicate-phone-merge-core';

const host = '127.0.0.1';
const DB = 'customer_merge_disposable';
const pass = process.env.CUSTOMER_MERGE_EPHEMERAL_SA_PASSWORD;
if (process.env.CI !== 'true' || process.env.CUSTOMER_MERGE_EPHEMERAL_SQL !== '1' || !pass || process.env.DB_SERVER || process.env.CLOUD_DB_SERVER)
  throw new Error('REFUSES_UNSAFE_ENV');
const cfg = (database: string) => ({ server: host, port: 1433, database, user: 'sa', password: pass, options: { encrypt: false, trustServerCertificate: true }, requestTimeout: 30000 });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function connect(database: string) {
  for (let i = 0; ; i++) {
    try { return await new sql.ConnectionPool(cfg(database)).connect(); } catch (e) { if (i > 60) throw e; await sleep(1500); }
  }
}
const T = '413d433e-f36b-1410-8820-009ec495c7e1';

async function main() {
  const root = await connect('master');
  await root.request().query(`IF DB_ID(N'${DB}') IS NOT NULL THROW 51000,'COLLISION',1; CREATE DATABASE ${DB};`);
  await root.close();
  const db = await connect(DB);
  await db.request().batch(`
    CREATE TABLE dbo.TblClient(ClientID INT IDENTITY(1,1) PRIMARY KEY, TenantId UNIQUEIDENTIFIER NOT NULL, Name NVARCHAR(100) NULL,
      Mobile NVARCHAR(30) NULL, Mobile2 NVARCHAR(30) NULL, BirthDate DATE NULL, Address NVARCHAR(200) NULL, RegisterDate DATETIME2 NULL,
      CameFrom NVARCHAR(50) NULL, ReferralCode NVARCHAR(50) NULL);
    CREATE TABLE dbo.TblClientLoyalty(ClientLoyaltyID INT IDENTITY(1,1) PRIMARY KEY, ClientID INT NOT NULL, TierID INT NOT NULL,
      PointsBalance DECIMAL(10,2) NOT NULL, LifetimeEarnedPoints DECIMAL(10,2) NOT NULL, IsActive BIT NOT NULL, UpdatedAt DATETIME2 NULL);
    CREATE UNIQUE INDEX UX_Loyalty_Client ON dbo.TblClientLoyalty(ClientID);
    CREATE TABLE dbo.TblLoyaltyPointLedger(LedgerID INT IDENTITY(1,1) PRIMARY KEY, ClientID INT NOT NULL, ClientLoyaltyID INT NOT NULL
      REFERENCES dbo.TblClientLoyalty(ClientLoyaltyID), PointsDelta DECIMAL(10,2) NOT NULL, CreatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME());
    CREATE TABLE dbo.TblinvServHead(invID INT NOT NULL, invType NVARCHAR(20) NOT NULL, ClientID INT NULL REFERENCES dbo.TblClient(ClientID),
      GrandTotal DECIMAL(10,2) NOT NULL, PRIMARY KEY(invID, invType));
    CREATE TABLE dbo.Bookings(BookingID INT IDENTITY(1,1) PRIMARY KEY, ClientID INT NULL REFERENCES dbo.TblClient(ClientID));
    CREATE TABLE dbo.CutClubMemberAccount(AccountID UNIQUEIDENTIFIER PRIMARY KEY DEFAULT NEWID(), TenantId UNIQUEIDENTIFIER NOT NULL,
      LegacyClientID INT NULL, LinkStatus VARCHAR(24) NOT NULL);
    CREATE UNIQUE INDEX UX_Member_Legacy ON dbo.CutClubMemberAccount(TenantId, LegacyClientID) WHERE LegacyClientID IS NOT NULL;
    CREATE TABLE dbo.TblReferralVisitClaim(ClaimID BIGINT IDENTITY(1,1) PRIMARY KEY, TenantId UNIQUEIDENTIFIER NOT NULL,
      ReferrerClientID INT NOT NULL, ReferredClientID INT NOT NULL,
      CONSTRAINT UQ_Referred UNIQUE(TenantId, ReferredClientID), CONSTRAINT CK_NoSelf CHECK (ReferrerClientID<>ReferredClientID));
  `);
  const add = async (name: string, mobile: string, extra = '') => Number((await db.request().query(
    `INSERT dbo.TblClient(TenantId,Name,Mobile,RegisterDate,Address) OUTPUT INSERTED.ClientID VALUES('${T}',N'${name}','${mobile}',${extra || 'SYSUTCDATETIME()'},NULL)`)).recordset[0].ClientID);
  const wallet = async (id: number, bal: number, life: number, tier: number) => Number((await db.request().query(
    `INSERT dbo.TblClientLoyalty(ClientID,TierID,PointsBalance,LifetimeEarnedPoints,IsActive) OUTPUT INSERTED.ClientLoyaltyID VALUES(${id},${tier},${bal},${life},1)`)).recordset[0].ClientLoyaltyID);
  const ledger = (id: number, w: number, d: number) => db.request().query(`INSERT dbo.TblLoyaltyPointLedger(ClientID,ClientLoyaltyID,PointsDelta) VALUES(${id},${w},${d})`);
  let inv = 1;
  const invoice = (id: number) => db.request().query(`INSERT dbo.TblinvServHead VALUES(${inv++},'serv',${id},100)`);

  // A: pair, both wallets, invoices, booking, CUT CLUB account on the extra profile
  const aK = await add('Ahmed', '01012345678'); const aL = await add('Ahmed B', '201012345678', "'2024-01-01'");
  await db.request().query(`UPDATE dbo.TblClient SET Address=N'Gleem' WHERE ClientID=${aL}`);
  const aKw = await wallet(aK, 100, 300, 1); const aLw = await wallet(aL, 40, 40, 2);
  await ledger(aK, aKw, 100); await ledger(aL, aLw, 40);
  await invoice(aK); await invoice(aL); await invoice(aL);
  await db.request().query(`INSERT dbo.Bookings(ClientID) VALUES(${aL}); INSERT dbo.CutClubMemberAccount(TenantId,LegacyClientID,LinkStatus) VALUES('${T}',${aL},'ACTIVE')`);
  // B: three profiles, only extra ones have a wallet (one of them)
  const bK = await add('Mona', '01112345678'); const bL1 = await add('Mona', '+201112345678'); const bL2 = await add('Mona', '00201112345678');
  const bLw = await wallet(bL1, 25, 25, 1); await ledger(bL1, bLw, 25); await invoice(bL2);
  // C: only the country-code spelling
  const c = await add('Omar', '201212345678');
  // D: same 01 number twice (left alone)
  const d1 = await add('Sara', '01512345678'); const d2 = await add('Sara 2', '01512345678');
  // E: the kept profile referred its own duplicate: the merge would make a self-referral, so the group must roll back whole
  const eK = await add('Ali', '01022223333'); const eL = await add('Ali', '201022223333');
  await invoice(eL);
  await db.request().query(`INSERT dbo.TblReferralVisitClaim(TenantId,ReferrerClientID,ReferredClientID) VALUES('${T}',${eK},${eL})`);

  const audits: MergeAudit[] = [];
  await assert.rejects(mergeDuplicatePhones(db, { expectGroups: 2, expectRenames: 1 }), /PLAN_CHANGED/);
  const res = await mergeDuplicatePhones(db, { expectGroups: 3, expectRenames: 1, onAudit: (a) => audits.push(a) });
  assert.equal(res.merged, 2); assert.equal(res.failed, 1); assert.equal(res.renamed, 1);

  const one = async (s: string) => (await db.request().query(s)).recordset[0];
  // A
  assert.equal((await one(`SELECT COUNT(*) N FROM dbo.TblClient WHERE ClientID=${aL}`)).N, 0);
  const aKrow = await one(`SELECT * FROM dbo.TblClient WHERE ClientID=${aK}`);
  assert.equal(aKrow.Name, 'Ahmed'); assert.equal(aKrow.Mobile, '01012345678'); assert.equal(aKrow.Address, 'Gleem');
  assert.equal(new Date(aKrow.RegisterDate).getUTCFullYear(), 2024);
  const aw = await one(`SELECT * FROM dbo.TblClientLoyalty WHERE ClientID=${aK}`);
  assert.equal(Number(aw.PointsBalance), 140); assert.equal(Number(aw.LifetimeEarnedPoints), 340); assert.equal(aw.TierID, 2);
  assert.equal((await one(`SELECT COUNT(*) N FROM dbo.TblClientLoyalty WHERE ClientLoyaltyID=${aLw}`)).N, 0);
  assert.equal((await one(`SELECT COUNT(*) N, SUM(PointsDelta) S FROM dbo.TblLoyaltyPointLedger WHERE ClientID=${aK} AND ClientLoyaltyID=${aKw}`)).N, 2);
  assert.equal((await one(`SELECT COUNT(*) N FROM dbo.TblinvServHead WHERE ClientID=${aK}`)).N, 3);
  assert.equal((await one(`SELECT COUNT(*) N FROM dbo.Bookings WHERE ClientID=${aK}`)).N, 1);
  assert.equal((await one(`SELECT COUNT(*) N FROM dbo.CutClubMemberAccount WHERE LegacyClientID=${aK}`)).N, 1);
  // B: wallet handed over, all extra profiles gone
  assert.equal((await one(`SELECT COUNT(*) N FROM dbo.TblClient WHERE ClientID IN (${bL1},${bL2})`)).N, 0);
  assert.equal(Number((await one(`SELECT PointsBalance P FROM dbo.TblClientLoyalty WHERE ClientID=${bK}`)).P), 25);
  assert.equal((await one(`SELECT COUNT(*) N FROM dbo.TblLoyaltyPointLedger WHERE ClientID=${bK}`)).N, 1);
  assert.equal((await one(`SELECT COUNT(*) N FROM dbo.TblinvServHead WHERE ClientID=${bK}`)).N, 1);
  // C renamed, D untouched
  assert.equal((await one(`SELECT Mobile M FROM dbo.TblClient WHERE ClientID=${c}`)).M, '01212345678');
  assert.equal((await one(`SELECT COUNT(*) N FROM dbo.TblClient WHERE ClientID IN (${d1},${d2})`)).N, 2);
  // E rolled back whole
  assert.equal((await one(`SELECT COUNT(*) N FROM dbo.TblClient WHERE ClientID=${eL}`)).N, 1);
  assert.equal((await one(`SELECT COUNT(*) N FROM dbo.TblinvServHead WHERE ClientID=${eL}`)).N, 1);
  const eAudit = audits.find((a) => a.group.keeperId === eK)!;
  assert.equal(eAudit.status, 'failed'); assert.equal(eAudit.moved.length, 0);
  const aAudit = audits.find((a) => a.group.keeperId === aK)!;
  assert.equal(aAudit.deletedClients.length, 1); assert.ok(aAudit.moved.some((m) => m.table === 'dbo.TblinvServHead' && m.keys.length === 2));
  // Running again changes nothing (the plan is now one group, the self-referral one)
  const again = await mergeDuplicatePhones(db, { expectGroups: 1, expectRenames: 0 });
  assert.equal(again.merged, 0); assert.equal(again.failed, 1);
  await db.close();
  console.log('Disposable merge check passed: pair, triple, wallet combine and hand-over, rename, same-number left, failing group rolled back, rerun idempotent.');
}
main().catch((e) => { console.error(e); process.exit(1); });
