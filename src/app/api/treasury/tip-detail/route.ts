import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { isActiveBranchContext, requireActiveBranchContext } from '@/lib/branch';
import { listUserValidBranchAccess } from '@/lib/branch/repository';
import { getPool, sql } from '@/lib/db';
import { appendTreasuryCashMoveFilters } from '@/lib/services/treasuryCashMoveFilters';
import { isTreasuryInvoiceEvidenceRole } from '@/lib/treasury/incomeBreakdown';
import { PROFESSIONAL_CASH_IN_SCHEMA_SQL } from '@/lib/treasury/professionalCashInProofSql';
import { readScopedTipBeneficiary, scopedTipProofSql } from '@/lib/treasury/scopedTipProof';
import { tenantIdForBranchContext } from '@/platform/masterData/tenantScope';

const json = (data: object, status = 200) => NextResponse.json(data, { status, headers: {
  'Cache-Control': 'private, no-store', Vary: 'Cookie',
} });
const denied = () => json({ kind: 'denied' }, 403);
const unproved = () => json({ kind: 'unproved' });
const id = (s: string | null) => s && /^[1-9]\d{0,9}$/.test(s) && Number(s) <= 2147483647 ? Number(s) : null;
const asDate = (s: string | null) => {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const ms = Date.parse(s + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === s ? ms : null;
};

export async function GET(request: NextRequest) {
  try {
    const treasury = await requirePageAccess('/treasury/daily');
    if (!isAuthResult(treasury) || !isTreasuryInvoiceEvidenceRole(treasury)) return denied();
    const hr = await requirePageAccess('/admin/hr');
    if (!isAuthResult(hr) || treasury.userId !== hr.userId || treasury.tenantId !== hr.tenantId) return denied();
    const branch = await requireActiveBranchContext();
    if (!isActiveBranchContext(branch) || !branch.canViewReports || treasury.activeBranchId !== branch.branchId
        || hr.activeBranchId !== branch.branchId) return denied();

    const q = request.nextUrl.searchParams;
    const keys = ['expectedBranchId', 'receiptId', 'newDay', 'dateFrom', 'dateTo', 'shiftMoveId', 'userId', 'paymentMethodKey'];
    if ([...q.keys()].some(k => !keys.includes(k) || q.getAll(k).length !== 1)) return denied();
    const expectedBranchId = id(q.get('expectedBranchId'));
    const receiptId = id(q.get('receiptId'));
    const newDay = q.get('newDay'), dateFrom = q.get('dateFrom'), dateTo = q.get('dateTo');
    const from = asDate(dateFrom), to = asDate(dateTo);
    const shiftMoveId = id(q.get('shiftMoveId')), userId = id(q.get('userId'));
    const methodKey = q.get('paymentMethodKey'), method = id(methodKey);
    if (expectedBranchId !== branch.branchId || !receiptId || (methodKey !== 'unassigned' && !method)
      || (q.has('shiftMoveId') && !shiftMoveId) || (q.has('userId') && !userId)
      || (newDay !== null ? asDate(newDay) == null || dateFrom !== null || dateTo !== null
        : from === null || to === null || to < from || to - from >= 62 * 86_400_000)) return denied();

    const grants = (await listUserValidBranchAccess(treasury.userId)).filter(g => g.canViewReports).map(g => g.branchId);
    if (!grants.includes(branch.branchId)) return denied();
    const pool = await getPool();
    const tenantId = await tenantIdForBranchContext(branch, pool);
    if (!tenantId || treasury.tenantId !== tenantId) return denied();
    const caps = await pool.request().query(`
      SELECT CASE WHEN COL_LENGTH(N'dbo.TblCashMove', N'IsReversed') IS NOT NULL
        AND COL_LENGTH(N'dbo.TblCashMove', N'ReversalOfCashMoveId') IS NOT NULL THEN 1 ELSE 0 END AS hasReversal;`);
    if (Number(caps.recordset[0]?.hasReversal) !== 1) return unproved();
    const schema = await pool.request().query(PROFESSIONAL_CASH_IN_SCHEMA_SQL);
    if (Number(schema.recordset[0]?.hasLedger) !== 1) return unproved();

    const where = ['cm.BranchID = @branchId', "cm.inOut = N'in'", 'ISNULL(cm.IsReversed, 0) = 0', 'cm.ReversalOfCashMoveId IS NULL'];
    const filters: Record<string, number | string> = {};
    appendTreasuryCashMoveFilters(where, filters, { dateFrom, dateTo, newDay, shiftMoveId, userId });
    if (method !== null) {
      filters.methodId = method;
      where.push('cm.PaymentMethodID = @methodId');
      where.push('EXISTS (SELECT 1 FROM dbo.TblPaymentMethods pm WHERE pm.PaymentID = @methodId AND pm.TenantId = @tenantId)');
    } else where.push('cm.PaymentMethodID IS NULL');
    const scoped = where.join(' AND ');
    const scopedRequest = () => {
      const command = pool.request().input('tenantId', sql.UniqueIdentifier, tenantId)
        .input('branchId', sql.Int, branch.branchId).input('receiptId', sql.Int, receiptId);
      for (const [key, value] of Object.entries(filters)) command.input(key, typeof value === 'number' ? sql.Int : sql.Date, value);
      return command;
    };
    const candidate = await scopedRequest().query<{ amount: number }>(`
      SELECT TOP (2) cm.GrandTolal AS amount FROM dbo.TblCashMove cm
      LEFT JOIN dbo.TblShiftMove sm ON sm.ID = cm.ShiftMoveID
      WHERE (${scoped}) AND cm.ID = @receiptId;`);
    const amountCents = Math.round(Number(candidate.recordset[0]?.amount) * 100);
    if (candidate.recordset.length !== 1 || !Number.isSafeInteger(amountCents) || amountCents <= 0) return unproved();
    const proof = await readScopedTipBeneficiary({
      hrPageAllowed: true, treasuryEvidenceAllowed: true, treasuryReportAllowed: true, tenantId,
      activeBranchId: branch.branchId, expectedBranchId, reportGrantBranchIds: grants,
    }, { tenantId, branchId: branch.branchId, receiptId, amountCents },
    async () => (await scopedRequest().input('receiptCents', sql.BigInt, amountCents).query<{ employeeId: number; ledgerId: number }>(scopedTipProofSql(scoped))).recordset,
    async ({ tenantId: employeeTenant, employeeId }) => {
      const employee = await pool.request().input('tenantId', sql.UniqueIdentifier, employeeTenant).input('employeeId', sql.Int, employeeId)
        .query<{ employeeId: number; tenantId: string; displayName: string }>(`
          SELECT TOP (2) EmpID AS employeeId, TenantId AS tenantId, EmpName AS displayName
          FROM dbo.TblEmp WHERE TenantId = @tenantId AND EmpID = @employeeId;`);
      return employee.recordset.length === 1 ? employee.recordset[0] : null;
    });
    return proof ? json({ kind: 'proven', branchId: branch.branchId, receiptId, rows: [{
      reference: '#' + receiptId, amount: amountCents / 100,
      party: { role: 'beneficiary', displayName: proof.displayName },
    }] }) : unproved();
  } catch {
    return unproved();
  }
}
