import type { ConnectionPool } from 'mssql';

type Driver = typeof import('mssql');
const visibleBranch = `
  INNER JOIN dbo.Location l ON l.TenantId = p.TenantId AND l.LegacyBranchId = p.BranchId AND l.Status = N'active'
  INNER JOIN dbo.Tenant t ON t.TenantId = p.TenantId AND t.Status = N'active'
  INNER JOIN dbo.TblBranch b ON b.BranchID = p.BranchId
  WHERE p.TenantId = @tenantId AND p.Published = 1
    AND b.IsActive = 1 AND b.LifecycleStatus = N'PUBLIC_LIVE' AND b.PublicBookingEnabled = 1
    AND EXISTS (SELECT 1 FROM dbo.QueueBookingSettings q WHERE q.BranchID = b.BranchID AND q.BookingEnabled = 1)
`;


/** Internal SQL adapters. Only called with a bounded, admitted tenant and IDs. */
export async function loadPublishedBranchRows(pool: ConnectionPool, driver: Driver, tenantId: string, ids: number[]) {
    if (!ids.length || ids.length > 200) return [];
    const request = pool.request().input('tenantId', driver.UniqueIdentifier, tenantId);
    ids.forEach((id,i) => request.input('id'+i, driver.Int, id));
    const result = await request.query(`
      SELECT p.TenantId, p.BranchId, p.ProfileJson, p.Published, p.Revision
      FROM dbo.BranchPublicProfile p
      ${visibleBranch}
      AND p.BranchId IN (${ids.map((_,i)=>'@id'+i).join(',')})
    `);
    return result.recordset as Record<string, unknown>[];
}

export async function loadPublishedBarberRows(pool: ConnectionPool, driver: Driver, tenantId: string, ids: number[], day: string) {
    if (!ids.length || ids.length > 200) return [];
    const request = pool.request().input('tenantId', driver.UniqueIdentifier, tenantId)
      .input('day', driver.Date, new Date(day+'T00:00:00Z'));
    ids.forEach((id,i)=>request.input('id'+i,driver.Int,id));
    // All rows are current, public, active assignments of the already-admitted tenant.
    // Filter against the exact branches on the existing wire too (including date filter).
    const result = await request.query(`
      SELECT TOP (1001) p.TenantId, p.BranchId, p.EmpId, b.BranchCode,
        p.ProfileJson, p.Published, p.Revision, e.EmpName, e.Job, e.isActive
      FROM dbo.BarberPublicProfile p
      INNER JOIN dbo.TblEmp e ON e.TenantId = p.TenantId AND e.EmpID = p.EmpId
      ${visibleBranch}
      AND p.EmpId IN (${ids.map((_,i)=>'@id'+i).join(',')})
      AND ISNULL(e.isActive,1) = 1 AND EXISTS (
        SELECT 1 FROM dbo.TblEmpBranchAssignment a
        WHERE a.EmpID = e.EmpID AND a.BranchID = p.BranchId AND a.IsActive = 1
          AND a.CanReceiveBookings = 1 AND a.EffectiveFrom <= @day
          AND (a.EffectiveTo IS NULL OR a.EffectiveTo >= @day)
      )
    `);
    return result.recordset as Record<string, unknown>[];
}
