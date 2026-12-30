#!/usr/bin/env npx tsx
/**
 * CUT CLUB points expiry, APPLY, on the VPS. Owner approval: Tarek 2026-12-25 21:45Z
 * ("طبّقه دلوقتي على الـ1,778 عميل") after the dry run (1,778 customers, 117,383 points).
 *
 * For each active points wallet of the CUT CLUB tenant: a customer who visited in the last N days keeps
 * the whole balance (rule changed by Tarek 2026-12-30 05:07Z, "أطبّق الاتنين": the days count from the last visit).
 * Otherwise the points that stay are the points earned in the last N days (refunds of earned points subtract),
 * capped at the balance; the rest expire. Each expiry is one ledger row (MovementType POINTS_EXPIRED, negative
 * delta, before/after) and the wallet balance goes down by the same amount, in one small
 * transaction per wallet with the balance re-read under lock. Nothing is deleted.
 * Lifetime totals (which tiers read), gems, vouchers and bookings are not touched.
 * Idempotent: a wallet that already has this run's key is skipped.
 *
 * Prints counts and amounts only (Actions logs are public).
 */
import path from 'path';
import Module from 'module';
import dotenv from 'dotenv';

dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });
dotenv.config({ path: path.join(__dirname, '..', '..', '.env.local'), override: true });
const moduleWithLoad = Module as unknown as { _load: (request: string, parent: unknown, isMain: boolean) => unknown };
const originalModuleLoad = moduleWithLoad._load;
moduleWithLoad._load = function patchedLoad(request: string, parent: unknown, isMain: boolean) {
  if (request === 'server-only') return {};
  return originalModuleLoad.call(moduleWithLoad, request, parent, isMain);
};

export const EXPIRY_MOVEMENT = 'POINTS_EXPIRED';
const fmt = (n: number) => Math.round(n).toLocaleString('en-US');
const cents = (v: unknown) => Math.round(Number(v) * 100);

async function main() {
  const { getPool, closePool, sql } = await import('../../src/lib/db');
  const { visitedInWindowSql } = await import('../../src/lib/cut-club/memberReviewPoints');
  const days = Number(process.env.EXPIRY_DAYS || 90);
  const runKey = String(process.env.EXPIRY_RUN_KEY || '');
  if (!Number.isInteger(days) || days < 30 || days > 3650) throw new Error('EXPIRY_DAYS must be 30..3650');
  if (!/^[0-9]{8}$/.test(runKey)) throw new Error('EXPIRY_RUN_KEY must be YYYYMMDD');
  const tenant = String(process.env.CUT_CLUB_AUTH_TENANT_ID || '').trim().toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(tenant)) throw new Error('CUT_CLUB_AUTH_TENANT_ID missing');
  const keyFor = (loyaltyId: number) => `points-expiry:${days}d:${runKey}:${loyaltyId}`;
  const note = `انتهت صلاحية النقاط بعد ${days} يوم من غير زيارة`;
  const visitedSql = visitedInWindowSql(days, 'cl');

  try {
    const pool = await getPool();
    const meta = (await pool.request().query<{ Db: string }>('SELECT DB_NAME() AS Db')).recordset[0];
    console.log(`Database: ${meta?.Db}`);

    // Preflight: nothing unexpected may act on these tables.
    const triggers = (await pool.request().query<{ T: string; Tbl: string }>(`
      SELECT t.name AS T, OBJECT_NAME(t.parent_id) AS Tbl FROM sys.triggers t
      WHERE t.parent_id IN (OBJECT_ID(N'dbo.TblClientLoyalty'), OBJECT_ID(N'dbo.TblLoyaltyPointLedger'))`)).recordset;
    const checks = (await pool.request().query<{ N: string; D: string }>(`
      SELECT name AS N, definition AS D FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.TblLoyaltyPointLedger')`)).recordset;
    const required = (await pool.request().query<{ C: string }>(`
      SELECT c.name AS C FROM sys.columns c
      WHERE c.object_id=OBJECT_ID(N'dbo.TblLoyaltyPointLedger') AND c.is_nullable=0 AND c.is_identity=0 AND c.default_object_id=0`)).recordset.map((r: { C: string }) => r.C);
    console.log(`Triggers on wallet/ledger: ${triggers.length ? triggers.map((t: { T: string; Tbl: string }) => `${t.Tbl}.${t.T}`).join(', ') : 'none'}`);
    console.log(`Ledger check constraints: ${checks.length ? checks.map((c: { N: string; D: string }) => `${c.N} ${c.D}`).join(' | ') : 'none'}`);
    console.log(`Ledger required columns: ${required.join(', ')}`);
    const known = new Set(['ClientID', 'ClientLoyaltyID', 'MovementType', 'PointsDelta', 'PointsBefore', 'PointsAfter', 'IdempotencyKey', 'CreatedAt']);
    if (triggers.length) throw new Error('Stopped: triggers exist on the wallet or ledger table');
    if (required.some((c: string) => !known.has(c))) throw new Error('Stopped: ledger has required columns this script does not fill');
    if (checks.some((c: { N: string; D: string }) => /MovementType/i.test(c.D) && !c.D.includes(EXPIRY_MOVEMENT))) throw new Error('Stopped: a check constraint limits MovementType');

    const candidates = (await pool.request().input('tenant', sql.UniqueIdentifier, tenant).query<{ ClientLoyaltyID: number }>(`
      SELECT cl.ClientLoyaltyID
      FROM dbo.TblClientLoyalty cl JOIN dbo.TblClient c ON c.ClientID=cl.ClientID AND c.TenantId=@tenant
      WHERE cl.IsActive=1 AND cl.PointsBalance>0`)).recordset;
    console.log(`Wallets with a balance (CUT CLUB tenant): ${fmt(candidates.length)}`);

    // Nightly safety brake: count what would expire first, read only, and stop before any write if it is
    // far more than a normal night (a clock, data or code problem). Limits come from the workflow.
    const maxWallets = Number(process.env.EXPIRY_MAX_WALLETS || 0);
    const maxPoints = Number(process.env.EXPIRY_MAX_POINTS || 0);
    if (maxWallets > 0 || maxPoints > 0) {
      const plan = (await pool.request().input('tenant', sql.UniqueIdentifier, tenant).query<{ W: number; P: number }>(`
        WITH w AS (
          SELECT cl.PointsBalance AS B,
            ISNULL((SELECT
              ISNULL(SUM(CASE WHEN l.PointsDelta>0 AND l.MovementType NOT LIKE '%REVERS%' THEN l.PointsDelta ELSE 0 END),0)
              + ISNULL(SUM(CASE WHEN l.PointsDelta<0 AND l.MovementType LIKE '%REVERS%' THEN l.PointsDelta ELSE 0 END),0)
              FROM dbo.TblLoyaltyPointLedger l
              WHERE l.ClientID=cl.ClientID AND l.CreatedAt>=DATEADD(DAY,-${days},GETDATE())),0) AS R,
            ${visitedSql} AS V
          FROM dbo.TblClientLoyalty cl JOIN dbo.TblClient c ON c.ClientID=cl.ClientID AND c.TenantId=@tenant
          WHERE cl.IsActive=1 AND cl.PointsBalance>0)
        SELECT ISNULL(SUM(CASE WHEN V=0 AND B > CASE WHEN R<0 THEN 0 ELSE R END THEN 1 ELSE 0 END),0) AS W,
          ISNULL(SUM(CASE WHEN V=0 AND B > CASE WHEN R<0 THEN 0 ELSE R END THEN B - CASE WHEN R<0 THEN 0 ELSE R END ELSE 0 END),0) AS P
        FROM w`)).recordset[0];
      const planWallets = Number(plan?.W ?? 0), planPoints = Number(plan?.P ?? 0);
      console.log(`Would expire tonight: ${fmt(planWallets)} wallets, ${fmt(planPoints)} points (limits ${fmt(maxWallets)} wallets, ${fmt(maxPoints)} points)`);
      if ((maxWallets > 0 && planWallets > maxWallets) || (maxPoints > 0 && planPoints > maxPoints)) {
        console.error('Stopped before any change: tonight is far above a normal night. Nothing was changed.');
        process.exitCode = 3;
        return;
      }
    }

    let applied = 0, skippedKept = 0, skippedDone = 0, changedRetry = 0, failed = 0, expiredCents = 0, balanceBeforeCents = 0, allGone = 0;
    for (const { ClientLoyaltyID: loyaltyId } of candidates) {
      for (let attempt = 1; attempt <= 3; attempt++) {
        const tx = new sql.Transaction(pool);
        await tx.begin(sql.ISOLATION_LEVEL.READ_COMMITTED);
        try {
          const r = (await new sql.Request(tx).input('tenant', sql.UniqueIdentifier, tenant).input('loyalty', sql.Int, loyaltyId).input('key', sql.NVarChar(100), keyFor(loyaltyId)).query<{
            ClientID: number; PointsBalance: number; EarnedInWindow: number; Visited: number; Done: number;
          }>(`
            SELECT cl.ClientID, cl.PointsBalance,
              ISNULL((SELECT
                ISNULL(SUM(CASE WHEN l.PointsDelta>0 AND l.MovementType NOT LIKE '%REVERS%' THEN l.PointsDelta ELSE 0 END),0)
                + ISNULL(SUM(CASE WHEN l.PointsDelta<0 AND l.MovementType LIKE '%REVERS%' THEN l.PointsDelta ELSE 0 END),0)
                FROM dbo.TblLoyaltyPointLedger l
                WHERE l.ClientID=cl.ClientID AND l.CreatedAt>=DATEADD(DAY,-${days},GETDATE())),0) AS EarnedInWindow,
              ${visitedSql} AS Visited,
              CASE WHEN EXISTS(SELECT 1 FROM dbo.TblLoyaltyPointLedger x WHERE x.IdempotencyKey=@key) THEN 1 ELSE 0 END AS Done
            FROM dbo.TblClientLoyalty cl WITH (UPDLOCK, ROWLOCK)
            JOIN dbo.TblClient c ON c.ClientID=cl.ClientID AND c.TenantId=@tenant
            WHERE cl.ClientLoyaltyID=@loyalty AND cl.IsActive=1`)).recordset[0];
          if (!r) { await tx.rollback(); break; }
          if (Number(r.Done) === 1) { skippedDone++; await tx.rollback(); break; }
          const before = cents(r.PointsBalance);
          const recent = Math.max(0, cents(r.EarnedInWindow));
          const keep = Number(r.Visited) === 1 ? Math.max(before, 0) : Math.min(Math.max(before, 0), recent);
          const expire = before - keep;
          if (expire <= 0) { skippedKept++; await tx.rollback(); break; }
          const w = () => new sql.Request(tx).input('tenant', sql.UniqueIdentifier, tenant).input('loyalty', sql.Int, loyaltyId)
            .input('client', sql.Int, r.ClientID).input('before', sql.Decimal(18, 2), before / 100).input('after', sql.Decimal(18, 2), keep / 100)
            .input('delta', sql.Decimal(18, 2), -expire / 100).input('key', sql.NVarChar(100), keyFor(loyaltyId)).input('note', sql.NVarChar(500), note);
          const upd = await w().query(`
            UPDATE dbo.TblClientLoyalty SET PointsBalance=@after, UpdatedAt=SYSUTCDATETIME()
            WHERE ClientLoyaltyID=@loyalty AND IsActive=1 AND PointsBalance=@before`);
          if (upd.rowsAffected[0] !== 1) { await tx.rollback(); changedRetry++; continue; }
          await w().query(`
            INSERT dbo.TblLoyaltyPointLedger(ClientID,ClientLoyaltyID,MovementType,PointsDelta,PointsBefore,PointsAfter,SourceInvID,SourceInvType,Notes,IdempotencyKey,CreatedAt)
            VALUES(@client,@loyalty,N'${EXPIRY_MOVEMENT}',@delta,@before,@after,NULL,NULL,@note,@key,SYSUTCDATETIME())`);
          await tx.commit();
          applied++; expiredCents += expire; balanceBeforeCents += before; if (keep === 0) allGone++;
          break;
        } catch (e) {
          await tx.rollback().catch(() => undefined);
          if (attempt === 3) { failed++; console.error(`Wallet failed after retries: ${e instanceof Error ? e.message : e}`); }
        }
      }
    }

    const check = (await pool.request().input('prefix', sql.NVarChar(100), `points-expiry:${days}d:${runKey}:%`).query<{ N: number; S: number }>(`
      SELECT COUNT_BIG(*) AS N, ISNULL(-SUM(PointsDelta),0) AS S FROM dbo.TblLoyaltyPointLedger
      WHERE MovementType=N'${EXPIRY_MOVEMENT}' AND IdempotencyKey LIKE @prefix`)).recordset[0];
    console.log('');
    console.log('=== Points expiry APPLIED ===');
    console.log(`Wallets expired now: ${fmt(applied)} (whole balance: ${fmt(allGone)})`);
    console.log(`Points expired now: ${fmt(expiredCents / 100)} (from ${fmt(balanceBeforeCents / 100)} held by those wallets)`);
    console.log(`Wallets kept whole (visited in the window, or all points recent): ${fmt(skippedKept)}`);
    console.log(`Wallets already expired by this run key: ${fmt(skippedDone)}`);
    console.log(`Balance changed during write, retried: ${fmt(changedRetry)}`);
    console.log(`Wallets that failed: ${fmt(failed)}`);
    console.log(`Ledger check for this run: ${fmt(Number(check?.N))} rows, ${fmt(Number(check?.S))} points`);
    if (failed > 0) process.exitCode = 2;
  } finally {
    await closePool().catch(() => undefined);
  }
}

main().catch((e) => { console.error('Apply failed:', e instanceof Error ? e.message : e); process.exit(1); });
