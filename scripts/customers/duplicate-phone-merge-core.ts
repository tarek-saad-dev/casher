/**
 * Merge customers saved twice with the same mobile (owner request, Tarek 2026-12-26).
 *
 * For each group (same tenant, same number once written as 01XXXXXXXXX, exactly one profile already
 * saved as 01…): every row that points at an extra profile through a ...ClientID column is moved to
 * the kept profile; CUT CLUB wallets are combined (ledger rows move to the kept wallet, balances and
 * lifetime totals are added, the higher tier is kept); empty fields on the kept profile are filled
 * from the extra one; then the extra profile is deleted. Profiles saved only with the country code
 * get their Mobile rewritten to 01…
 *
 * One transaction per group: a group that hits any error is rolled back whole and reported; the rest
 * go on. Every change is written to an audit file first (full deleted rows and the keys of every
 * moved row), so each group can be put back by hand.
 */
import type { ConnectionPool } from 'mssql';
import sqlLib from 'mssql';
import { buildGroups, type ClientRow, type Group } from './duplicate-phone-shared';
import { toLocalEgyptMobile } from '../../src/lib/phone/egyptMobile';

const q = (s: string) => `[${s.replace(/]/g, ']]')}]`;

type RefCol = { Sch: string; Tbl: string; Col: string; Pk: string[] };
export type MergeAudit = {
  group: { tenant: string; keeperId: number; loserIds: number[] };
  deletedClients: Record<string, unknown>[];
  deletedWallets: Record<string, unknown>[];
  keeperBefore: Record<string, unknown> | null;
  keeperWalletBefore: Record<string, unknown> | null;
  moved: Array<{ table: string; column: string; from: number; to: number; keys: Record<string, unknown>[] }>;
  status: 'merged' | 'failed';
  error?: string;
};
export type MergeResult = {
  groups: number; merged: number; failed: number; renamed: number; renameFailed: number;
  rowsMoved: number; walletsCombined: number; coinsMoved: number; audits: MergeAudit[];
};

async function loadRows(pool: ConnectionPool): Promise<ClientRow[]> {
  const hasRef = (await pool.request().query(`SELECT COL_LENGTH('dbo.TblClient','ReferralCode') AS L`)).recordset[0].L != null;
  return (await pool.request().query(`
    SELECT ClientID, CAST(TenantId AS NVARCHAR(36)) AS Tenant, [Name], LTRIM(RTRIM(Mobile)) AS Mobile,
      ${hasRef ? "NULLIF(LTRIM(RTRIM(ReferralCode)),'')" : 'CAST(NULL AS NVARCHAR(40))'} AS ReferralCode
    FROM dbo.TblClient WHERE Mobile IS NOT NULL AND LTRIM(RTRIM(Mobile))<>''`)).recordset as ClientRow[];
}

async function refColumns(pool: ConnectionPool, pattern: string, excludeTbl: string, excludeCol: string): Promise<RefCol[]> {
  const cols = (await pool.request().input('pattern', sqlLib.NVarChar(64), pattern).input('xt', sqlLib.NVarChar(128), excludeTbl).input('xc', sqlLib.NVarChar(128), excludeCol).query(`
    SELECT s.name AS Sch, t.name AS Tbl, c.name AS Col,
      (SELECT STRING_AGG(pc.name, ',') WITHIN GROUP (ORDER BY ic.key_ordinal)
         FROM sys.indexes i JOIN sys.index_columns ic ON ic.object_id=i.object_id AND ic.index_id=i.index_id
         JOIN sys.columns pc ON pc.object_id=i.object_id AND pc.column_id=ic.column_id
         WHERE i.object_id=t.object_id AND i.is_primary_key=1) AS PkCols
    FROM sys.columns c JOIN sys.tables t ON t.object_id=c.object_id JOIN sys.schemas s ON s.schema_id=t.schema_id
    JOIN sys.types ty ON ty.user_type_id=c.user_type_id
    WHERE c.name LIKE @pattern AND ty.name IN ('int','bigint') AND t.is_ms_shipped=0
      AND NOT (t.name=@xt AND c.name=@xc)
    ORDER BY t.name, c.name`)).recordset as Array<{ Sch: string; Tbl: string; Col: string; PkCols: string | null }>;
  return cols.map((c) => ({ Sch: c.Sch, Tbl: c.Tbl, Col: c.Col, Pk: c.PkCols ? c.PkCols.split(',') : [] }));
}

async function moveRefs(tx: sqlLib.Transaction, col: RefCol, from: number, to: number, audit: MergeAudit): Promise<number> {
  const t = `${q(col.Sch)}.${q(col.Tbl)}`;
  const keyList = col.Pk.length ? col.Pk.map(q).join(', ') : '*';
  const keys = (await new sqlLib.Request(tx).input('from', sqlLib.Int, from)
    .query(`SELECT ${keyList} FROM ${t} WITH (UPDLOCK, HOLDLOCK) WHERE ${q(col.Col)}=@from`)).recordset as Record<string, unknown>[];
  if (!keys.length) return 0;
  const res = await new sqlLib.Request(tx).input('from', sqlLib.Int, from).input('to', sqlLib.Int, to)
    .query(`UPDATE ${t} SET ${q(col.Col)}=@to WHERE ${q(col.Col)}=@from`);
  const n = res.rowsAffected.reduce((a, b) => a + b, 0);
  audit.moved.push({ table: `${col.Sch}.${col.Tbl}`, column: col.Col, from, to, keys });
  return n;
}

async function mergeGroup(pool: ConnectionPool, g: Group, clientCols: RefCol[], walletCols: RefCol[], clientColumnNames: string[], result: MergeResult): Promise<MergeAudit> {
  const keeper = g.keeper!;
  const losers = g.members.filter((m) => m !== keeper);
  const audit: MergeAudit = {
    group: { tenant: g.tenant, keeperId: keeper.ClientID, loserIds: losers.map((l) => l.ClientID) },
    deletedClients: [], deletedWallets: [], keeperBefore: null, keeperWalletBefore: null, moved: [], status: 'failed',
  };
  const tx = new sqlLib.Transaction(pool);
  await tx.begin(sqlLib.ISOLATION_LEVEL.SERIALIZABLE);
  let moved = 0, walletsCombined = 0, coins = 0;
  try {
    const r = () => new sqlLib.Request(tx);
    // Re-check the group inside the transaction: the kept profile must still be 01… and every extra
    // profile must still be the same number in the same tenant.
    const ids = [keeper.ClientID, ...losers.map((l) => l.ClientID)];
    const live = (await r().query(`SELECT * FROM dbo.TblClient WITH (UPDLOCK, HOLDLOCK) WHERE ClientID IN (${ids.map(Number).join(',')})`)).recordset as Record<string, unknown>[];
    const byId = new Map(live.map((row) => [Number(row.ClientID), row]));
    const k = byId.get(keeper.ClientID);
    if (!k || String(k.Mobile ?? '').trim() !== g.local) throw new Error('KEEPER_CHANGED');
    for (const l of losers) {
      const row = byId.get(l.ClientID);
      if (!row || toLocalEgyptMobile(String(row.Mobile ?? '')) !== g.local || String(row.TenantId).toLowerCase() !== String(k.TenantId).toLowerCase())
        throw new Error('EXTRA_PROFILE_CHANGED');
    }
    audit.keeperBefore = k;

    const hasWallets = (await r().query(`SELECT OBJECT_ID('dbo.TblClientLoyalty') AS O`)).recordset[0].O != null;
    for (const l of losers) {
      // 1) CUT CLUB wallet: combine into the kept wallet, or hand the wallet over if the kept profile has none.
      if (hasWallets) {
        const lw = (await r().input('id', sqlLib.Int, l.ClientID).query(`SELECT * FROM dbo.TblClientLoyalty WITH (UPDLOCK, HOLDLOCK) WHERE ClientID=@id ORDER BY IsActive DESC, ClientLoyaltyID`)).recordset as Record<string, any>[];
        const kw = (await r().input('id', sqlLib.Int, keeper.ClientID).query(`SELECT * FROM dbo.TblClientLoyalty WITH (UPDLOCK, HOLDLOCK) WHERE ClientID=@id ORDER BY IsActive DESC, ClientLoyaltyID`)).recordset as Record<string, any>[];
        if (lw.length && kw.length) {
          const target = kw[0];
          if (!audit.keeperWalletBefore) audit.keeperWalletBefore = target;
          for (const w of lw) {
            for (const c of walletCols) moved += await moveRefs(tx, c, Number(w.ClientLoyaltyID), Number(target.ClientLoyaltyID), audit);
            await r().input('k', sqlLib.Int, target.ClientLoyaltyID).input('l', sqlLib.Int, w.ClientLoyaltyID).query(`
              UPDATE kw SET kw.PointsBalance = kw.PointsBalance + lw.PointsBalance,
                kw.LifetimeEarnedPoints = kw.LifetimeEarnedPoints + lw.LifetimeEarnedPoints,
                kw.TierID = CASE WHEN lw.TierID > kw.TierID THEN lw.TierID ELSE kw.TierID END,
                kw.IsActive = CASE WHEN kw.IsActive=1 OR lw.IsActive=1 THEN 1 ELSE 0 END,
                kw.UpdatedAt = GETDATE()
              FROM dbo.TblClientLoyalty kw CROSS JOIN dbo.TblClientLoyalty lw
              WHERE kw.ClientLoyaltyID=@k AND lw.ClientLoyaltyID=@l`);
            audit.deletedWallets.push(w);
            await r().input('l', sqlLib.Int, w.ClientLoyaltyID).query(`DELETE FROM dbo.TblClientLoyalty WHERE ClientLoyaltyID=@l`);
            walletsCombined += 1; coins += Number(w.PointsBalance ?? 0);
          }
        }
      }
      // 2) Everything else that points at the extra profile.
      for (const c of clientCols) moved += await moveRefs(tx, c, l.ClientID, keeper.ClientID, audit);
      // 3) Fill empty fields on the kept profile; keep the earliest register date. Name and Mobile stay.
      const fill = clientColumnNames.filter((c) => !['ClientID', 'TenantId', 'Name', 'Mobile', 'RegisterDate'].includes(c));
      const sets = [
        ...fill.map((c) => `k.${q(c)} = CASE WHEN k.${q(c)} IS NULL OR CAST(k.${q(c)} AS NVARCHAR(MAX))=N'' THEN l.${q(c)} ELSE k.${q(c)} END`),
        ...(clientColumnNames.includes('RegisterDate') ? ['k.RegisterDate = CASE WHEN l.RegisterDate < k.RegisterDate OR k.RegisterDate IS NULL THEN l.RegisterDate ELSE k.RegisterDate END'] : []),
      ];
      if (sets.length) {
        await r().input('k', sqlLib.Int, keeper.ClientID).input('l', sqlLib.Int, l.ClientID).query(`
          UPDATE k SET ${sets.join(', ')} FROM dbo.TblClient k CROSS JOIN dbo.TblClient l WHERE k.ClientID=@k AND l.ClientID=@l`);
      }
      // 4) The extra profile goes. If anything still points at it, the delete fails and the group rolls back.
      audit.deletedClients.push(byId.get(l.ClientID)!);
      await r().input('l', sqlLib.Int, l.ClientID).query(`DELETE FROM dbo.TblClient WHERE ClientID=@l`);
    }
    await tx.commit();
    audit.status = 'merged';
    result.merged += 1; result.rowsMoved += moved; result.walletsCombined += walletsCombined; result.coinsMoved += coins;
  } catch (err) {
    await tx.rollback().catch(() => {});
    audit.status = 'failed';
    audit.error = err instanceof Error ? err.message.slice(0, 300) : String(err);
    audit.moved = []; audit.deletedClients = []; audit.deletedWallets = [];
    result.failed += 1;
  }
  return audit;
}

export async function mergeDuplicatePhones(pool: ConnectionPool, opts: { expectGroups: number; expectRenames: number; onAudit?: (a: MergeAudit) => void }): Promise<MergeResult> {
  const rows = await loadRows(pool);
  const plan = buildGroups(rows);
  if (plan.mergeGroups.length !== opts.expectGroups || plan.renameOnly.length !== opts.expectRenames)
    throw new Error(`PLAN_CHANGED: dry run said ${opts.expectGroups} groups / ${opts.expectRenames} renames, now ${plan.mergeGroups.length} / ${plan.renameOnly.length}. Nothing changed.`);
  const clientCols = await refColumns(pool, '%ClientID', 'TblClient', 'ClientID');
  const walletCols = await refColumns(pool, '%ClientLoyaltyID', 'TblClientLoyalty', 'ClientLoyaltyID');
  // TblClientLoyalty.ClientID is handled by the wallet step when both profiles have a wallet;
  // when only the extra profile has one, the generic move hands it to the kept profile.
  const clientColumnNames = ((await pool.request().query(`SELECT c.name FROM sys.columns c JOIN sys.types ty ON ty.user_type_id=c.user_type_id WHERE c.object_id=OBJECT_ID('dbo.TblClient') AND c.is_computed=0 AND c.is_identity=0 AND ty.name NOT IN ('timestamp','rowversion','image','text','ntext','xml','geography','geometry','hierarchyid','sql_variant')`)).recordset as Array<{ name: string }>).map((c) => c.name);
  const result: MergeResult = { groups: plan.mergeGroups.length, merged: 0, failed: 0, renamed: 0, renameFailed: 0, rowsMoved: 0, walletsCombined: 0, coinsMoved: 0, audits: [] };
  for (const g of plan.mergeGroups) {
    const a = await mergeGroup(pool, g, clientCols, walletCols, clientColumnNames, result);
    result.audits.push(a);
    opts.onAudit?.(a);
  }
  for (const one of plan.renameOnly) {
    const local = toLocalEgyptMobile(one.Mobile);
    if (!local) continue;
    const res = await pool.request().input('id', sqlLib.Int, one.ClientID).input('old', sqlLib.NVarChar(30), one.Mobile).input('local', sqlLib.NVarChar(30), local)
      .query(`UPDATE dbo.TblClient SET Mobile=@local WHERE ClientID=@id AND LTRIM(RTRIM(Mobile))=@old`);
    if (res.rowsAffected[0] === 1) result.renamed += 1; else result.renameFailed += 1;
    opts.onAudit?.({ group: { tenant: one.Tenant, keeperId: one.ClientID, loserIds: [] }, deletedClients: [], deletedWallets: [], keeperBefore: { ClientID: one.ClientID, Mobile: one.Mobile }, keeperWalletBefore: null, moved: [], status: res.rowsAffected[0] === 1 ? 'merged' : 'failed', error: res.rowsAffected[0] === 1 ? undefined : 'MOBILE_CHANGED' });
  }
  return result;
}
