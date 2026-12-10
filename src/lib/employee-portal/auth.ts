import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import { getPool } from '@/lib/db';
import { verifyPassword, hashPassword } from '@/lib/auth/passwordHash';
import { EMPLOYEE_SESSION_TTL_SECONDS, employeeCredentialBinding, employeeCredentialCurrent } from './credentialBinding';

const COOKIE = 'cut_employee_portal';
const TTL_SECONDS = EMPLOYEE_SESSION_TTL_SECONDS;

type Claims = { empId: number; tenantId: string; accountId: number; expires: number; binding?: string };
function secret(): string {
  const value = process.env.EMPLOYEE_PORTAL_SECRET || process.env.SESSION_SECRET;
  if (!value || (process.env.NODE_ENV === 'production' && value.length < 24)) {
    throw new Error('EMPLOYEE_PORTAL_SECRET is not configured');
  }
  return value;
}
function signature(data: string): string {
  return createHmac('sha256', secret()).update('employee-portal-v1:' + data).digest('base64url');
}
function parse(token?: string): Claims | null {
  if (!token || token.length > 4096) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const expected = Buffer.from(signature(parts[0]));
  const actual = Buffer.from(parts[1]);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  try {
    const value = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as Claims;
    if (!value || typeof value !== 'object' || (value.binding !== undefined && (typeof value.binding !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value.binding))) || !Number.isSafeInteger(value.empId) || value.empId <= 0 ||
      !Number.isSafeInteger(value.accountId) || value.accountId <= 0 ||
      typeof value.tenantId !== 'string' || !value.tenantId ||
      !Number.isSafeInteger(value.expires) || value.expires <= Math.floor(Date.now() / 1000)) return null;
    return value;
  } catch { return null; }
}
export async function loginEmployee(loginName: string, password: string): Promise<boolean> {
  const pool = await getPool();
  const result = await pool.request().input('login', loginName).query(`
    SELECT a.ID, a.EmpID, a.TenantId, a.PasswordHash, a.LockedUntil
    FROM dbo.TblEmployeePortalAccount a
    INNER JOIN dbo.TblEmp e ON e.EmpID = a.EmpID
    WHERE a.LoginName = @login AND a.IsEnabled = 1 AND e.isActive = 1 AND e.TenantId = a.TenantId
  `);
  const record = result.recordset[0] as { ID: number; EmpID: number; TenantId: string; PasswordHash: string; LockedUntil: Date | null } | undefined;
  // Verify even for a nonexistent login to minimize user enumeration timing.
  const fakeHash = 's1$AAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  const verified = await verifyPassword(password, record?.PasswordHash ?? fakeHash);
  if (!record || (record.LockedUntil && new Date(record.LockedUntil).getTime() > Date.now())) return false;
  if (!verified.ok || verified.needsUpgrade) {
    await pool.request().input('accountId', record.ID).input('tenantId', record.TenantId).input('hash', record.PasswordHash).query(`
      UPDATE dbo.TblEmployeePortalAccount
      SET FailedAttempts = CASE WHEN LockedUntil <= SYSUTCDATETIME() THEN 1 ELSE FailedAttempts + 1 END,
          LockedUntil = CASE WHEN LockedUntil <= SYSUTCDATETIME() THEN NULL
                             WHEN FailedAttempts >= 4 THEN DATEADD(MINUTE, 15, SYSUTCDATETIME()) ELSE NULL END
      WHERE ID=@accountId AND TenantId=@tenantId AND PasswordHash=@hash AND IsEnabled=1
        AND (LockedUntil IS NULL OR LockedUntil <= SYSUTCDATETIME())
    `);
    return false;
  }
  const admitted = await pool.request().input('accountId', record.ID).input('tenantId', record.TenantId).input('hash', record.PasswordHash).query(`
    UPDATE dbo.TblEmployeePortalAccount SET FailedAttempts=0,LockedUntil=NULL
    WHERE ID=@accountId AND TenantId=@tenantId AND PasswordHash=@hash AND IsEnabled=1
      AND (LockedUntil IS NULL OR LockedUntil <= SYSUTCDATETIME())
  `);
  if (admitted.rowsAffected[0] !== 1) return false;
  const claims: Claims = { empId: record.EmpID, accountId: record.ID, tenantId: record.TenantId, expires: Math.floor(Date.now() / 1000) + TTL_SECONDS, binding: employeeCredentialBinding(secret(), record.ID, record.PasswordHash) };
  const data = Buffer.from(JSON.stringify(claims)).toString('base64url');
  (await cookies()).set(COOKIE, data + '.' + signature(data), {
    httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/',
    maxAge: TTL_SECONDS,
  });
  return true;
}
type EmployeeIdentity = Omit<Claims, 'binding'> & { mustChangePassword: boolean; loginName: string };

// Internal snapshot: the same credential used to admit the session must be used
// for password verification and the final compare-and-swap write.
async function getEmployeeCredentialSnapshot(): Promise<{ identity: EmployeeIdentity; passwordHash: string } | null> {
  const claims = parse((await cookies()).get(COOKIE)?.value);
  if (!claims) return null;
  const pool = await getPool();
  const result = await pool.request()
    .input('accountId', claims.accountId).input('empId', claims.empId).input('tenantId', claims.tenantId)
    .query(`SELECT a.ID, a.MustChangePassword, a.LoginName, a.PasswordHash, a.UpdatedAt, a.CreatedAt FROM dbo.TblEmployeePortalAccount a
      INNER JOIN dbo.TblEmp e ON e.EmpID=a.EmpID
      WHERE a.ID=@accountId AND a.EmpID=@empId AND a.TenantId=@tenantId
        AND e.TenantId=@tenantId AND a.IsEnabled=1 AND e.isActive=1`);
  const row = result.recordset[0];
  if (!row || !employeeCredentialCurrent({ ...claims, passwordHash: row.PasswordHash, updatedAt: row.UpdatedAt ?? null, createdAt: row.CreatedAt ?? null }, secret())) return null;
  return {
    identity: { empId: claims.empId, accountId: claims.accountId, tenantId: claims.tenantId, expires: claims.expires, mustChangePassword: Boolean(row.MustChangePassword), loginName: String(row.LoginName ?? '') },
    passwordHash: row.PasswordHash as string,
  };
}
export async function getEmployeePortalIdentity(): Promise<EmployeeIdentity | null> {
  // Never expose the credential binding or stored hash to callers.
  return (await getEmployeeCredentialSnapshot())?.identity ?? null;
}
export async function changeEmployeePassword(currentPassword: string, nextPassword: string): Promise<boolean> {
  if (nextPassword.length < 12 || nextPassword.length > 128 || currentPassword === nextPassword) return false;
  const snapshot = await getEmployeeCredentialSnapshot();
  if (!snapshot) return false;
  const { identity, passwordHash: currentHash } = snapshot;
  if (!(await verifyPassword(currentPassword, currentHash)).ok) return false;
  const db = await getPool();
  const hashed = await hashPassword(nextPassword);
  const changed = await db.request().input('accountId', identity.accountId)
    .input('empId', identity.empId).input('tenantId', identity.tenantId)
    .input('oldHash', currentHash).input('newHash', hashed)
    .query(`UPDATE dbo.TblEmployeePortalAccount
      SET PasswordHash=@newHash, MustChangePassword=0, UpdatedAt=SYSUTCDATETIME()
      WHERE ID=@accountId AND EmpID=@empId AND TenantId=@tenantId
        AND PasswordHash=@oldHash AND IsEnabled=1`);
  if (changed.rowsAffected[0] !== 1) return false;
  await logoutEmployee();
  return true;
}
export async function logoutEmployee(): Promise<void> {
  (await cookies()).delete(COOKIE);
}
