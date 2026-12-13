import type { ConnectionPool } from 'mssql';
import { validateBranchPublicProfile, validateBarberPublicProfile, hasPublishablePublicProfileContent } from './profileContract';

type Driver = typeof import('mssql');
type Scope = { tenantId: string; branchId: number; empId?: number };
type Actor = { userId: number; expectedRevision: number };
type Command = { action: 'draft'; profile: unknown } | { action: 'publish' | 'unpublish' };
type Result = { ok: true; revision: number; published: boolean } |
  { ok: false; code: 'invalid' | 'not_found' | 'conflict'; field?: string };

const sqlInt = (value: number) => Number.isInteger(value) && value > 0 && value <= 2147483647;
const validScope = (scope: Scope) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(scope.tenantId) &&
  sqlInt(scope.branchId) && (scope.empId === undefined || sqlInt(scope.empId));

/**
 * Candidate storage, not an active route. Call only after server-derived edit ACL
 * and tenant/branch/employee authorization. allowedServiceIds must come from the
 * existing server-side public catalog/eligibility resolver, never request data.
 * Publication must also be authorized and copy/map pins verified by staff.
 *
 * No automatic publication on save: edits revoke the previous public copy.
 * Each write and its audit row commit atomically. No implicit retries on conflicts.
 */
export async function writePublicProfile(
  pool: ConnectionPool, driver: Driver, scope: Scope, actor: Actor, command: Command,
  allowedServiceIds: ReadonlySet<number> = new Set(),
): Promise<Result> {
  if (!validScope(scope) || !sqlInt(actor.userId) || !Number.isInteger(actor.expectedRevision) ||
    actor.expectedRevision < 0 || actor.expectedRevision >= 2147483647 ||
    !['draft', 'publish', 'unpublish'].includes(command.action)) return { ok: false, code: 'invalid' };
  const barber = scope.empId !== undefined;
  let profileJson: string | null = null;
  if (command.action === 'draft') {
    const parsed = barber
      ? validateBarberPublicProfile(command.profile, allowedServiceIds)
      : validateBranchPublicProfile(command.profile);
    if (!parsed.ok) return { ok: false, code: 'invalid', field: parsed.field };
    profileJson = JSON.stringify(parsed.value);
    if (profileJson.length > 4000) return { ok: false, code: 'invalid', field: 'profile' };
  }
  const table = barber ? 'dbo.BarberPublicProfile' : 'dbo.BranchPublicProfile';
  const key = 'TenantId = @tenantId AND BranchId = @branchId' + (barber ? ' AND EmpId = @empId' : '');
  const tx = new driver.Transaction(pool);
  await tx.begin(driver.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const request = () => new driver.Request(tx)
      .input('tenantId', driver.UniqueIdentifier, scope.tenantId)
      .input('branchId', driver.Int, scope.branchId)
      .input('empId', driver.Int, scope.empId ?? null)
      .input('actor', driver.Int, actor.userId);
    const owner = await request().query(`
      SELECT 1 AS ok FROM dbo.Location l WITH (UPDLOCK, HOLDLOCK)
      INNER JOIN dbo.Tenant t ON t.TenantId = l.TenantId AND t.Status = N'active'
      WHERE l.TenantId = @tenantId AND l.LegacyBranchId = @branchId AND l.Status = N'active'
      AND EXISTS (SELECT 1 FROM dbo.TenantMembership m WHERE m.TenantId = @tenantId AND m.LegacyUserId = @actor)
      ${barber ? `AND EXISTS (
        SELECT 1 FROM dbo.TblEmp e
        INNER JOIN dbo.TblEmpBranchAssignment a ON a.EmpID = e.EmpID
        WHERE e.TenantId = @tenantId AND e.EmpID = @empId
          AND a.BranchID = @branchId AND a.IsActive = 1
      )` : ''}
    `);
    if (!owner.recordset.length) { await tx.rollback(); return { ok: false, code: 'not_found' }; }
    const current = (await request().query(`
      SELECT Revision, ProfileJson FROM ${table} WITH (UPDLOCK, HOLDLOCK) WHERE ${key}
    `)).recordset[0] as { Revision: number; ProfileJson: string } | undefined;
    if ((current?.Revision ?? 0) !== actor.expectedRevision || (!current && command.action !== 'draft')) {
      await tx.rollback(); return { ok: false, code: 'conflict' };
    }
    if (command.action === 'publish') {
      let copy: unknown;
      try { copy = JSON.parse(current!.ProfileJson); }
      catch { await tx.rollback(); return { ok: false, code: 'invalid', field: 'profile' }; }
      const parsed = barber ? validateBarberPublicProfile(copy, allowedServiceIds) : validateBranchPublicProfile(copy);
      if (!parsed.ok) { await tx.rollback(); return { ok: false, code: 'invalid', field: parsed.field }; }
      if (!hasPublishablePublicProfileContent(parsed.value)) {
        await tx.rollback(); return { ok: false, code: 'invalid', field: 'emptyProfile' };
      }
    }
    const revision = actor.expectedRevision + 1;
    const published = command.action === 'publish';
    const write = request().input('json', driver.NVarChar(4000), profileJson)
      .input('published', driver.Bit, published).input('revision', driver.Int, revision)
      .input('action', driver.NVarChar(12), command.action);
    await write.query(`
      ${current ? `UPDATE ${table} SET ProfileJson = COALESCE(@json, ProfileJson),
        Published = @published, Revision = @revision, UpdatedAtUtc = SYSUTCDATETIME(), UpdatedByUserId = @actor
        WHERE ${key};` : `INSERT INTO ${table}
        (TenantId, BranchId${barber ? ', EmpId' : ''}, ProfileJson, Published, Revision, UpdatedByUserId)
        VALUES (@tenantId, @branchId${barber ? ', @empId' : ''}, @json, @published, @revision, @actor);`}
      INSERT INTO dbo.PublicProfileRevisionAudit (TenantId, BranchId, EmpId, Revision, ActorUserId, Action)
      VALUES (@tenantId, @branchId, @empId, @revision, @actor, @action);
    `);
    await tx.commit();
    return { ok: true, revision, published };
  } catch (err) {
    await tx.rollback().catch(() => undefined);
    throw err;
  }
}

/** Raw admin/storage row only; never serialize this object to an anonymous caller.
 * Call after existing ACL/public-booking admission and use profileContract projection.
 * No cache is introduced; callers must invalidate their existing public caches.
 */
export async function readPublicProfile(
  pool: ConnectionPool, driver: Driver, scope: Scope,
): Promise<{ tenantId: string; branchId: number; empId?: number; published: boolean; revision: number; profile: unknown } | null> {
  if (!validScope(scope)) return null;
  const barber = scope.empId !== undefined;
  const result = await pool.request()
    .input('tenantId', driver.UniqueIdentifier, scope.tenantId)
    .input('branchId', driver.Int, scope.branchId)
    .input('empId', driver.Int, scope.empId ?? null)
    .query(`
      SELECT p.Revision, p.Published, p.ProfileJson
      FROM ${barber ? 'dbo.BarberPublicProfile' : 'dbo.BranchPublicProfile'} p
      INNER JOIN dbo.Location l ON l.TenantId = p.TenantId AND l.LegacyBranchId = p.BranchId AND l.Status = N'active'
      INNER JOIN dbo.Tenant t ON t.TenantId = p.TenantId AND t.Status = N'active'
      WHERE p.TenantId = @tenantId AND p.BranchId = @branchId
      ${barber ? `AND p.EmpId = @empId AND EXISTS (
        SELECT 1 FROM dbo.TblEmp e INNER JOIN dbo.TblEmpBranchAssignment a ON a.EmpID = e.EmpID
        WHERE e.TenantId = p.TenantId AND e.EmpID = p.EmpId AND a.BranchID = p.BranchId AND a.IsActive = 1
      )` : ''}
    `);
  const row = result.recordset[0];
  if (!row) return null;
  let profile: unknown;
  try { profile = JSON.parse(row.ProfileJson); } catch { return null; }
  return { ...scope, published: row.Published === true, revision: Number(row.Revision), profile };
}
