import { createHash } from 'node:crypto';
import { getPool, sql } from '@/lib/db';
import { resolveLegacyBranchTenantId } from '@/platform/masterData/tenantScope';
import { normalizeEmployeeOverride, type EmployeeMonthlyOverride, type PartnersOverridesMap } from './partnersEmployeeOverrides';

export function canonicalMonth(rows: Record<number, EmployeeMonthlyOverride>): string {
  const normalized: Record<number, EmployeeMonthlyOverride> = {};
  for (const [id, value] of Object.entries(rows)) {
    if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) throw new Error('Invalid override employee ID');
    const row = normalizeEmployeeOverride(value);
    if (!row) throw new Error('Invalid override employee payload');
    normalized[Number(id)] = row;
  }
  return JSON.stringify(normalized);
}
export const monthHash = (payload: string) => createHash('sha256').update(payload).digest('hex');
export const emptyRevision = monthHash('{}');
export function decodeMonth(payload: string, revision: string): Record<number, EmployeeMonthlyOverride> {
  if (monthHash(payload) !== revision) throw new Error('Partner SQL financial state checksum mismatch');
  const rows = JSON.parse(payload);
  if (!rows || typeof rows !== 'object' || Array.isArray(rows) || canonicalMonth(rows) !== payload) {
    throw new Error('Invalid canonical partner SQL financial state');
  }
  return rows;
}
type MonthRow = { MonthKey: string; Payload: string; Revision: string };
type Executor = { request: () => ReturnType<Awaited<ReturnType<typeof getPool>>['request']> };

export async function assertSqlPartnersCutover(ex: Executor) {
  const r = await ex.request().query('SELECT SourceHash, ImportedMonths, BackupReference FROM dbo.PartnerOverrideCutover WHERE Id=1');
  if (r.recordset.length !== 1) throw new Error('Partner SQL financial cutover not verified');
  return r.recordset[0] as { SourceHash: string; ImportedMonths: number; BackupReference: string };
}

async function readBranch(ex: Executor, tenantId: string, branchId: number): Promise<PartnersOverridesMap> {
  const r = await ex.request().input('tenant', sql.UniqueIdentifier, tenantId).input('branch', sql.Int, branchId).query(`
    SELECT m.MonthKey,m.Payload,m.Revision,a.AfterRevision AS AuditRevision,a.AfterPayload AS AuditPayload
    FROM dbo.PartnerOverrideMonth m
    OUTER APPLY (SELECT TOP(1) AfterRevision,AfterPayload FROM dbo.PartnerOverrideAudit a
      WHERE a.TenantId=m.TenantId AND a.BranchId=m.BranchId AND a.MonthKey=m.MonthKey ORDER BY a.AuditId DESC) a
    WHERE m.TenantId=@tenant AND m.BranchId=@branch ORDER BY m.MonthKey`);
  const result: PartnersOverridesMap = {};
  for (const row of r.recordset as (MonthRow & {AuditRevision:string|null;AuditPayload:string|null})[]) {
    if (row.AuditRevision !== row.Revision || row.AuditPayload !== row.Payload) {
      throw new Error('Partner SQL financial state differs from latest audit');
    }
    const decoded = decodeMonth(row.Payload, row.Revision);
    if (Object.keys(decoded).length) result[row.MonthKey] = decoded;
  }
  return result;
}

export async function loadSqlPartnersOverrides(branchId: number): Promise<PartnersOverridesMap> {
  const pool = await getPool();
  await assertSqlPartnersCutover(pool);
  const tenantId = await resolveLegacyBranchTenantId(branchId, pool);
  return readBranch(pool, tenantId, branchId);
}

export async function saveSqlPartnersOverrides(
  branchId: number, month: string, rows: Record<number, EmployeeMonthlyOverride>, expected: string, actorUserId?: number,
): Promise<PartnersOverridesMap | null> {
  const pool = await getPool();
  const tx = new sql.Transaction(pool);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const result = await saveSqlPartnersOverridesInTransaction(tx, branchId, month, rows, expected, actorUserId);
    if (result === null) { await tx.rollback(); return null; }
    await tx.commit();
    return result;
  } catch (error) {
    await tx.rollback().catch(() => {});
    throw error;
  }
}

/** Caller owns the SERIALIZABLE transaction; also used by rollback-only staging smoke. */
export async function saveSqlPartnersOverridesInTransaction(
  tx: InstanceType<typeof sql.Transaction>, branchId: number, month: string,
  rows: Record<number, EmployeeMonthlyOverride>, expected: string, actorUserId?: number,
): Promise<PartnersOverridesMap | null> {
    if (!/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month) || !Number.isInteger(actorUserId) || Number(actorUserId) <= 0) throw new Error('Invalid financial audit scope or actor');
    const payload = canonicalMonth(rows);
    const revision = monthHash(payload);
    await assertSqlPartnersCutover(tx);
    const tenantId = await resolveLegacyBranchTenantId(branchId, tx);
    const scoped = () => tx.request().input('tenant', sql.UniqueIdentifier, tenantId).input('branch', sql.Int, branchId).input('month', sql.Char(7), month);
    const current = await scoped().query(`SELECT Payload,Revision FROM dbo.PartnerOverrideMonth WITH (UPDLOCK,HOLDLOCK)
      WHERE TenantId=@tenant AND BranchId=@branch AND MonthKey=@month`);
    const old = current.recordset[0] as MonthRow | undefined;
    const before = old?.Payload ?? '{}';
    const beforeRevision = old?.Revision ?? emptyRevision;
    decodeMonth(before, beforeRevision);
    if (old) {
      const latest = (await scoped().query(`SELECT TOP(1) AfterRevision,AfterPayload FROM dbo.PartnerOverrideAudit
        WHERE TenantId=@tenant AND BranchId=@branch AND MonthKey=@month ORDER BY AuditId DESC`)).recordset[0];
      if (latest?.AfterRevision !== beforeRevision || latest?.AfterPayload !== before) throw new Error('Partner SQL financial state differs from latest audit');
    }
    if (beforeRevision !== expected) return null;
    if (beforeRevision !== revision) {
      await scoped().input('payload', sql.NVarChar(sql.MAX), payload).input('revision', sql.Char(64), revision)
        .input('before', sql.NVarChar(sql.MAX), before).input('beforeRevision', sql.Char(64), beforeRevision)
        .input('actor', sql.Int, actorUserId!).query(`
          IF EXISTS(SELECT 1 FROM dbo.PartnerOverrideMonth WHERE TenantId=@tenant AND BranchId=@branch AND MonthKey=@month)
            UPDATE dbo.PartnerOverrideMonth SET Payload=@payload,Revision=@revision,UpdatedAtUtc=SYSUTCDATETIME()
              WHERE TenantId=@tenant AND BranchId=@branch AND MonthKey=@month;
          ELSE
            INSERT dbo.PartnerOverrideMonth(TenantId,BranchId,MonthKey,Payload,Revision) VALUES(@tenant,@branch,@month,@payload,@revision);
          INSERT dbo.PartnerOverrideAudit(TenantId,BranchId,MonthKey,BeforePayload,AfterPayload,BeforeRevision,AfterRevision,ActorUserId,ActionCode,Reason)
            VALUES(@tenant,@branch,@month,@before,@payload,@beforeRevision,@revision,@actor,'SAVE',N'Manual partner report adjustment');`);
    }
    const result = await readBranch(tx, tenantId, branchId);
    if (monthHash(canonicalMonth(result[month] ?? {})) !== revision) throw new Error('Partner SQL financial read-back mismatch');
    return result;
}
