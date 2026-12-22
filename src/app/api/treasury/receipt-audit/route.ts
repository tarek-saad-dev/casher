import { splitReceiptDiagnosticSql } from '@/lib/treasury/splitReceiptDiagnostic';
import type { IResult } from 'mssql';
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

import { INLINE_RECEIPT_PAGE_SIZE, projectInlineReceiptGroup } from '@/lib/treasury/inlineReceiptGroup';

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

const PAYROLL_OPTIONAL_MS = 3500;
async function beforePayrollDeadline<T>(read: () => Promise<T>, cancel: () => void, deadline: number): Promise<T> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error('Optional payroll proof deadline');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([read(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error('Optional payroll proof deadline'));
        try { cancel(); } catch { /* cancellation never prevents the base query */ }
      }, remaining);
    })]);
  } finally { if (timer !== undefined) clearTimeout(timer); }
}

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
    const group = query.get('inlineGroup');
    const rawOffset = query.get('inlineOffset');
    const excludePairs = query.get('excludeInternalPairs');
    const offset = Number(rawOffset ?? 0);
    if ((excludePairs !== null && (group !== 'cash' || excludePairs !== '1'
          || query.has('paymentMethodKey') || query.has('paymentMethodId')))
        || (group !== null && group !== 'employee' && group !== 'cash' && group !== 'review' && group !== 'settlement')
        || (rawOffset !== null && (group === null || !/^\d{1,4}$/.test(rawOffset)
          || offset > RETROSPECTIVE_RECEIPT_LIMIT || offset % INLINE_RECEIPT_PAGE_SIZE !== 0))
        || (group && ([...query.keys()].some(key => !['inlineGroup', 'inlineOffset', 'expectedBranchId', 'dateFrom',
          'dateTo', 'newDay', 'shiftMoveId', 'userId', 'paymentMethodKey', 'paymentMethodId', 'excludeInternalPairs'].includes(key)
          || query.getAll(key).length !== 1) || (query.has('paymentMethodKey') && query.has('paymentMethodId'))))) {
      return json({ error: 'صفحة تفاصيل الوارد مش متاحة.' }, 400);
    }
    const trace = parseTraceIds(query.get('traceIds'));
    const splitPreview = query.get('splitPreview');
    if (splitPreview !== null && (splitPreview !== '1' || !trace || group !== null || query.getAll('splitPreview').length !== 1)) {
      return json({ error: 'اختار حركات محددة لمراجعة تسوية الدفع.' }, 400);
    }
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
    const deadline = Date.now() + PAYROLL_OPTIONAL_MS;
    const capabilities = { hasPayrollMirror: false,
      hasLedger: Number(schema.recordset[0]?.hasLedger) === 1,
      hasSettlement: Number(schema.recordset[0]?.hasSettlement) === 1 };
    if (trace) {
      try {
        const probe = pool.request();
        const payrollSchema = await beforePayrollDeadline<IResult<{ hasPayrollMirror: number }>>(
          () => probe.query<{ hasPayrollMirror: number }>(PAYROLL_MIRROR_SCHEMA_SQL), () => probe.cancel(), deadline,
        );
        capabilities.hasPayrollMirror = Number(payrollSchema.recordset[0]?.hasPayrollMirror) === 1;
      } catch { /* leave optional legacy evidence unavailable */ }
    }
    const where = ['cm.BranchID = @branchId'];
    const filters: Record<string, string | number> = {};
    appendTreasuryCashMoveFilters(where, filters, { dateFrom, dateTo, newDay, shiftMoveId, userId });
    if (method === 'unassigned') where.push('cm.PaymentMethodID IS NULL');
    else if (typeof method === 'number') { filters.methodId = method; where.push('cm.PaymentMethodID = @methodId'); }
    const scoped = where.join(' AND ');
    const offsets = trace && capabilities.hasLedger ? deductionOffsetReviewSql(scoped, trace.length) : '';
    const run = (optional: boolean) => {
      const command = pool.request().input('tenantId', sql.UniqueIdentifier, tenantId).input('branchId', sql.Int, branch.branchId);
      for (const [name, value] of Object.entries(filters)) {
        command.input(name, name === 'shiftMoveId' || name === 'userId' || name === 'methodId' ? sql.Int : sql.Date, value);
      }
      trace?.forEach((value, index) => command.input('traceId' + index, sql.Int, value));
      const read = () => command.query<ReceiptAuditInput>(
        retrospectiveReceiptAuditSql(scoped, { ...capabilities, hasPayrollMirror: optional, includeSettlementOrigin: group === 'review' || group === 'cash' }, trace?.length ?? 0) + (offsets ? ';\n' + offsets : ''),
      );
      return optional ? beforePayrollDeadline(read, () => command.cancel(), deadline) : read();
    };
    let result;
    if (capabilities.hasPayrollMirror) {
      try { result = await run(true); }
      catch {
        capabilities.hasPayrollMirror = false;
        result = await run(false);
      }
    } else result = await run(false);
    if (result.recordset.length > RETROSPECTIVE_RECEIPT_LIMIT) return json({ error: 'النتائج كثيرة. اختار فترة أقصر.' }, 413);
    const audit = buildReceiptAudit(result.recordset);
    if (!audit) return json({ error: 'تفاصيل الوارد لم تتطابق. أعد تحميل التقرير.' }, 409);
    if (group === 'employee' || group === 'cash' || group === 'review' || group === 'settlement') {
      const origins = new Map<number, number>();
      if (group === 'review' || group === 'cash') for (const raw of result.recordset) {
        const origin = Number((raw as ReceiptAuditInput & { SettlementHeaderId?: number }).SettlementHeaderId);
        if (Number.isSafeInteger(origin) && origin > 0) origins.set(raw.id, origin);
      }
      return json({ branchId: branch.branchId, ...projectInlineReceiptGroup(audit.rows, group, offset, origins, excludePairs === '1'),
        ...(group === 'cash' ? { hasReviewSettlements: audit.rows.some(row => row.status === 'review' && origins.has(row.id)) } : {}),
      });
    }
    let splitDiagnostic: { status: string; rows: Record<string, unknown>[]; automaticExclusion: false } | undefined;
    if (splitPreview === '1' && trace) {
      // Only exact receipt IDs returned by the existing authorized scoped trace.
      const selected = audit.rows.filter(row => row.status === 'review').map(row => row.id);
      splitDiagnostic = { status: 'unavailable', rows: [], automaticExclusion: false };
      if (selected.length > 0) {
        const diagnostic = pool.request().input('tenantId', sql.UniqueIdentifier, tenantId).input('branchId', sql.Int, branch.branchId);
        selected.forEach((value, index) => diagnostic.input('receipt' + index, sql.Int, value));
        try {
          const details = await beforePayrollDeadline<IResult<Record<string, unknown>>>(
            () => diagnostic.query(splitReceiptDiagnosticSql(selected.length)), () => diagnostic.cancel(), Date.now() + PAYROLL_OPTIONAL_MS,
          );
          splitDiagnostic = { status: 'candidate-only', rows: details.recordset, automaticExclusion: false };
        } catch { /* older schema or bounded read failure: no candidate proof */ }
      }
    }
    return json({
      branchId: branch.branchId, scope: { dateFrom, dateTo, newDay, shiftMoveId, cashierFilterApplied: userId !== null, method },
      ...audit, ...(trace ? { provenance: buildProvenance(trace, result.recordset, offsets ? (result.recordsets as unknown as Array<Record<string, unknown>[]>)[1] : [], capabilities.hasPayrollMirror) } : {}), snapshotTime: audit.snapshotTime ?? new Date().toISOString(),
      ...(splitDiagnostic ? { splitDiagnostic } : {}),
      policy: RECEIPT_AUDIT_POLICY, capabilities,
      classifiedProfitEnabled: isFinancialReportClassificationEnabled(),
    });
  } catch {
    return json({ error: 'تعذر تجهيز مراجعة الخزنة.' }, 500);
  }
}
