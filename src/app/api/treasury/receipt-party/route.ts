import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { isActiveBranchContext, requireActiveBranchContext } from '@/lib/branch';
import { listUserValidBranchAccess } from '@/lib/branch/repository';
import { getPool, sql } from '@/lib/db';
import { appendTreasuryCashMoveFilters } from '@/lib/services/treasuryCashMoveFilters';
import { isTreasuryInvoiceEvidenceRole } from '@/lib/treasury/incomeBreakdown';
import { PROFESSIONAL_CASH_IN_SCHEMA_SQL } from '@/lib/treasury/professionalCashInProofSql';
import { readScopedFundingPayer, readScopedTipBeneficiary, scopedFundingProofSql, scopedTipProofSql } from '@/lib/treasury/scopedTipProof';
import { readRecordedSettlementBeneficiary, scopedRecordedSettlementSql } from '@/lib/treasury/scopedRecordedSettlementSql';
import { readScopedSettlementBeneficiary, scopedSettlementProofSql } from '@/lib/treasury/scopedSettlementProof';
import type { BeneficiaryViewer } from '@/lib/treasury/beneficiaryDisclosure';
import { positiveDriverId } from '@/lib/treasury/positiveDriverId';
import { buildReceiptAudit, type ReceiptAuditInput } from '@/lib/treasury/retrospectiveReceiptAudit';
import { retrospectiveReceiptAuditSql } from '@/lib/treasury/retrospectiveReceiptAuditSql';
import { tenantIdForBranchContext } from '@/platform/masterData/tenantScope';

const json = (data: object, status = 200) => NextResponse.json(data, { status, headers: {
  'Cache-Control': 'private, no-store', Vary: 'Cookie',
} });
// SQL UNIQUEIDENTIFIER can cross the driver boundary in upper case while
// authenticated tenant keys are canonical lower case. No other coercion.
const databaseUuid = (value: unknown): string | null =>
  typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value) ? value.toLowerCase() : null;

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

    const reportGrants = (await listUserValidBranchAccess(treasury.userId)).filter(g => g.canViewReports);
    const grants = reportGrants.map(g => g.branchId);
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
    const hasSettlement = Number(schema.recordset[0]?.hasSettlement) === 1;
    // Derive treatment from the same authoritative audit; the browser cannot choose a proof kind.
    const candidate = await scopedRequest().query<ReceiptAuditInput & { SettlementHeaderId?: number }>(retrospectiveReceiptAuditSql(
      scoped + ' AND cm.ID = @receiptId', { hasLedger: true, hasSettlement, includeSettlementOrigin: true },
    ));
    const row = buildReceiptAudit(candidate.recordset)?.rows[0];
    const originId = positiveDriverId(candidate.recordset[0]?.SettlementHeaderId);
    const recordedSettlement = hasSettlement && row?.status === 'review' && originId !== null;
    if (candidate.recordset.length !== 1 || !row || row.id !== receiptId || (row.status !== 'verified' && !recordedSettlement)
        || !Number.isSafeInteger(row.amountCents) || row.amountCents <= 0) return unproved();
    const amountCents = row.amountCents;
    const receipt = { tenantId, branchId: branch.branchId, receiptId, amountCents };
    const viewer: BeneficiaryViewer = {
      hrPageAllowed: true, treasuryEvidenceAllowed: true, treasuryReportAllowed: true, tenantId,
      activeBranchId: branch.branchId, expectedBranchId, reportGrantBranchIds: grants,
    };
    const readEmployee: Parameters<typeof readScopedTipBeneficiary>[3] = async ({ tenantId: employeeTenant, employeeId }) => {
      const employee = await pool.request().input('tenantId', sql.UniqueIdentifier, employeeTenant).input('employeeId', sql.Int, employeeId)
        .query<{ employeeId: number; tenantId: string; displayName: string }>(`
          SELECT TOP (2) EmpID AS employeeId, TenantId AS tenantId, EmpName AS displayName
          FROM dbo.TblEmp WHERE TenantId = @tenantId AND EmpID = @employeeId;`);
      const returned = employee.recordset[0];
      const tenantKey = databaseUuid(employeeTenant);
      if (employee.recordset.length !== 1 || !tenantKey || databaseUuid(returned?.tenantId) !== tenantKey
          || positiveDriverId(returned.employeeId) !== employeeId) return null;
      return { tenantId: employeeTenant, employeeId, displayName: returned.displayName };
    };
    const moneyRequest = () => scopedRequest().input('receiptCents', sql.BigInt, amountCents);
    const ledger = async (statement: string) => {
      const rows = (await moneyRequest().query<{ employeeId: unknown; ledgerId: unknown }>(statement)).recordset;
      const employeeId = positiveDriverId(rows[0]?.employeeId), ledgerId = positiveDriverId(rows[0]?.ledgerId);
      return rows.length === 1 && employeeId !== null && ledgerId !== null && ledgerId === row.evidence?.id
        ? [{ employeeId, ledgerId }] : [];
    };
    let proof: { role: 'payer' | 'beneficiary'; displayName: string } | null = null;
    let route: { from: string; to: string } | undefined;
    let financialClassification: 'under-review' | undefined;
    if (row.treatment === 'employee-tips' && row.evidence?.kind === 'ledger-credit') {
      const tip = await readScopedTipBeneficiary(viewer, receipt, () => ledger(scopedTipProofSql(scoped)), readEmployee);
      if (tip) proof = { role: 'beneficiary', displayName: tip.displayName };
    } else if (row.treatment === 'employee-funding' && row.evidence?.kind === 'ledger-credit') {
      proof = await readScopedFundingPayer(viewer, receipt, () => ledger(scopedFundingProofSql(scoped)), readEmployee);
    } else if (hasSettlement && (recordedSettlement
      || (row.treatment === 'employee-cash-settlements' && row.evidence?.kind === 'settlement'))) {
      const settlementId = recordedSettlement ? originId : row.evidence!.id;
      // This query derives only a candidate branch, never a beneficiary or title. The full
      // proof repeats receipt scope and verifies both live legs before allowing any identity.
      const source = await moneyRequest().input('settlementId', sql.BigInt, settlementId)
        .query<{ sourceBranchId: number }>(`
          SELECT TOP (2) s.SourceBranchID AS sourceBranchId
          FROM dbo.TblEmpBranchSettlement s
          WHERE s.SettlementID = @settlementId AND s.DestCashMoveID = @receiptId AND s.DestBranchID = @branchId
            AND s.IsVoided = 0 AND s.ReversalOfSettlementID IS NULL
            AND EXISTS (SELECT 1 FROM dbo.Location loc WHERE loc.LegacyBranchId = s.SourceBranchID AND loc.TenantId = @tenantId);`);
      if (source.recordset.length !== 1) return unproved();
      const sourceBranchId = positiveDriverId(source.recordset[0].sourceBranchId);
      if (sourceBranchId === null || reportGrants.filter(g => g.branchId === sourceBranchId).length !== 1
        || reportGrants.filter(g => g.branchId === branch.branchId).length !== 1) return unproved();
      const titles = new Map(reportGrants.map(g => [g.branchId, g.branchName]));
      if (recordedSettlement) {
        const booked = await readRecordedSettlementBeneficiary(viewer, receipt, { settlementId, sourceBranchId }, titles,
          async (_receipt, origin) => (await moneyRequest()
            .input('settlementId', sql.BigInt, origin.settlementId).input('sourceBranchId', sql.Int, origin.sourceBranchId)
            .query<{ employeeId: number; settlementId: number; sourceBranchId: number; sourceLedgerId: number; destLedgerId: number }>(
              scopedRecordedSettlementSql(scoped),
            )).recordset, readEmployee);
        if (booked) {
          proof = { role: booked.role, displayName: booked.displayName };
          route = { from: booked.from, to: booked.to };
          financialClassification = booked.financialClassification;
        }
      } else {
      const settlement = await readScopedSettlementBeneficiary(viewer, receipt, sourceBranchId, titles,
        async (_receipt, signedSource) => {
          const rows = (await moneyRequest().input('sourceBranchId', sql.Int, signedSource).query<{
            employeeId: number; sourceBranchId: number; settlementId: number; sourceCashId: number;
            sourceLedgerId: number; destLedgerId: number;
          }>(scopedSettlementProofSql(scoped))).recordset;
          const settlementId = positiveDriverId(rows[0]?.settlementId);
          const employeeId = positiveDriverId(rows[0]?.employeeId), sourceBranchId = positiveDriverId(rows[0]?.sourceBranchId);
          const sourceCashId = positiveDriverId(rows[0]?.sourceCashId), sourceLedgerId = positiveDriverId(rows[0]?.sourceLedgerId);
          const destLedgerId = positiveDriverId(rows[0]?.destLedgerId);
          return rows.length === 1 && settlementId !== null && settlementId === row.evidence?.id && employeeId !== null
            && sourceBranchId !== null && sourceCashId !== null && sourceLedgerId !== null && destLedgerId !== null
            ? [{ settlementId, employeeId, sourceBranchId, sourceCashId, sourceLedgerId, destLedgerId }] : [];
        }, readEmployee);
      if (settlement) {
        proof = { role: settlement.role, displayName: settlement.displayName };
        route = { from: settlement.from, to: settlement.to };
      }
      }
    }
    return proof ? json({ kind: 'proven', branchId: branch.branchId, receiptId, rows: [{
      reference: '#' + receiptId, amount: amountCents / 100,
      party: proof, ...(route ? { route } : {}), ...(financialClassification ? { financialClassification } : {}),
    }] }) : unproved();
  } catch {
    return unproved();
  }
}
