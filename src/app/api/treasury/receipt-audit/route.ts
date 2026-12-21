import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { isActiveBranchContext, requireActiveBranchContext } from '@/lib/branch';
import { getPool, sql } from '@/lib/db';
import { isFinancialReportClassificationEnabled } from '@/lib/accounting/financialReportFlags';
import { appendTreasuryCashMoveFilters } from '@/lib/services/treasuryCashMoveFilters';
import { isTreasuryInvoiceEvidenceRole } from '@/lib/treasury/incomeBreakdown';
import { PROFESSIONAL_CASH_IN_SCHEMA_SQL } from '@/lib/treasury/professionalCashInProofSql';
import { buildReceiptAudit, RECEIPT_AUDIT_POLICY, type ReceiptAuditInput } from '@/lib/treasury/retrospectiveReceiptAudit';
import { retrospectiveReceiptAuditSql, RETROSPECTIVE_RECEIPT_LIMIT, PAYROLL_MIRROR_SCHEMA_SQL } from '@/lib/treasury/retrospectiveReceiptAuditSql';
import { tenantIdForBranchContext } from '@/platform/masterData/tenantScope';

import { deductionOffsetReviewSql } from '@/lib/treasury/deductionOffsetReviewSql';
import { parseTraceIds, buildProvenance } from '@/lib/treasury/receiptProvenance';

const json = (data: object, status = 200) => NextResponse.json(data, {
  status, headers: { 'Cache-Control': 'private, no-store' },
});
const date = (value: string | null): value is string => {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const normalized = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(normalized) && new Date(normalized).toISOString().slice(0, 10) === value;
};
const id = (value: string | null) => value === null ? null
  : /^[1-9]\d{0,9}$/.test(value) && Number(value) <= 2147483647 ? Number(value) : NaN;

export async function GET(request: NextRequest) {
  try {
    const access = await requirePageAccess('/treasury/daily');
    if (!isAuthResult(access)) return access;
    if (!isTreasuryInvoiceEvidenceRole(access)) return json({ error: 'غير مصرح بمراجعة إيصالات الخزنة.' }, 403);
    const branch = await requireActiveBranchContext();
    if (!isActiveBranchContext(branch)) return branch;
    if (!branch.canViewReports) return json({ error: 'غير مصرح بتقارير الفرع.' }, 403);

    const query = request.nextUrl.searchParams;
    if (id(query.get('expectedBranchId')) !== branch.branchId) return json({ error: 'الفرع اتغير. أعد فتح التقرير.' }, 409);
    const trace = parseTraceIds(query.get('traceIds'));
    if (trace === false) return json({ error: 'اختار من حركة واحدة إلى ٢٠ حركة مختلفة.' }, 400);
    const dateFrom = query.get('dateFrom'), dateTo = query.get('dateTo'), newDay = query.get('newDay');
    const shiftMoveId = id(query.get('shiftMoveId')), userId = id(query.get('userId'));
    const rawMethod = query.get('paymentMethodKey') ?? query.get('paymentMethodId');
    const method = rawMethod === 'unassigned' ? rawMethod : id(rawMethod);
    const validRange = date(dateFrom) && date(dateTo) && dateFrom <= dateTo && (Date.parse(dateTo) - Date.parse(dateFrom)) / 86400000 < 62;
    if ((!validRange && !(dateFrom === null && dateTo === null && date(newDay)))
      || (newDay !== null && !date(newDay)) || Number.isNaN(shiftMoveId) || Number.isNaN(userId) || Number.isNaN(method)) {
      return json({ error: 'اختار يوم عمل أو فترة كاملة لا تزيد عن ٦٢ يوم.' }, 400);
    }

    const pool = await getPool();
    const tenantId = await tenantIdForBranchContext(branch, pool);
    if (shiftMoveId !== null) {
      const scopedShift = await pool.request().input('branchId', sql.Int, branch.branchId).input('shiftMoveId', sql.Int, shiftMoveId)
        .query('SELECT TOP (1) ID FROM dbo.TblShiftMove WHERE ID = @shiftMoveId AND BranchID = @branchId;');
      if (!scopedShift.recordset.length) return json({ error: 'الوردية غير متاحة في الفرع الحالي.' }, 400);
    }
    if (typeof method === 'number') {
      const scoped = await pool.request().input('tenantId', sql.UniqueIdentifier, tenantId).input('methodId', sql.Int, method)
        .query('SELECT TOP (1) PaymentID FROM dbo.TblPaymentMethods WHERE PaymentID = @methodId AND TenantId = @tenantId;');
      if (!scoped.recordset.length) return json({ error: 'طريقة الدفع غير متاحة في نطاق الفرع.' }, 400);
    }
    const schema = await pool.request().query(PROFESSIONAL_CASH_IN_SCHEMA_SQL);
    const payrollSchema = trace ? await pool.request().query(PAYROLL_MIRROR_SCHEMA_SQL) : null;
    const capabilities = { hasPayrollMirror: Number(payrollSchema?.recordset[0]?.hasPayrollMirror) === 1,
      hasLedger: Number(schema.recordset[0]?.hasLedger) === 1,
      hasSettlement: Number(schema.recordset[0]?.hasSettlement) === 1 };
    const where = ['cm.BranchID = @branchId'];
    const filters: Record<string, string | number> = {};
    appendTreasuryCashMoveFilters(where, filters, { dateFrom, dateTo, newDay, shiftMoveId, userId });
    if (method === 'unassigned') where.push('cm.PaymentMethodID IS NULL');
    else if (typeof method === 'number') { filters.methodId = method; where.push('cm.PaymentMethodID = @methodId'); }
    const command = pool.request().input('tenantId', sql.UniqueIdentifier, tenantId).input('branchId', sql.Int, branch.branchId);
    for (const [name, value] of Object.entries(filters)) {
      command.input(name, name === 'shiftMoveId' || name === 'userId' || name === 'methodId' ? sql.Int : sql.Date, value);
    }
    const scoped = where.join(' AND ');
    if (trace) command.input('traceIds', sql.NVarChar(240), trace.join(','));
    const offsets = trace && capabilities.hasLedger ? deductionOffsetReviewSql(scoped, true) : '';
    const result = await command.query<ReceiptAuditInput>(retrospectiveReceiptAuditSql(scoped, capabilities, Boolean(trace)) + (offsets ? ';\n' + offsets : ''));
    if (result.recordset.length > RETROSPECTIVE_RECEIPT_LIMIT) return json({ error: 'النتائج كثيرة. اختار فترة أقصر.' }, 413);
    const audit = buildReceiptAudit(result.recordset);
    if (!audit) return json({ error: 'تفاصيل الوارد لم تتطابق. أعد تحميل التقرير.' }, 409);
    return json({
      branchId: branch.branchId, scope: { dateFrom, dateTo, newDay, shiftMoveId, cashierFilterApplied: userId !== null, method },
      ...audit, ...(trace ? { provenance: buildProvenance(trace, result.recordset, offsets ? (result.recordsets as unknown as Array<Record<string, unknown>[]>)[1] : [], capabilities.hasPayrollMirror) } : {}), snapshotTime: audit.snapshotTime ?? new Date().toISOString(),
      policy: RECEIPT_AUDIT_POLICY, capabilities,
      classifiedProfitEnabled: isFinancialReportClassificationEnabled(),
    });
  } catch {
    return json({ error: 'تعذر تجهيز مراجعة الخزنة.' }, 500);
  }
}
