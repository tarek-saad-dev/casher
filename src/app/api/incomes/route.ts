import { UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE } from '@/lib/reports/unifiedEmployeeExpenseDraftPolicy';
import {lockMappedIncomeBranchDraft,prepareMappedEmployeeIncomeDraft,completeMappedEmployeeIncomeDraft} from '@/lib/reports/unifiedEmployeeMappedIncomeDraft';
import { NextRequest, NextResponse } from 'next/server';
import { getPool, sql } from '@/lib/db';
import { getSession } from '@/lib/session';
import { withUnitOfWork } from '@/platform/public';
import { buildStaffActorContext } from '@/lib/bookingSchedulingComposition';
import { buildTreasuryWritePorts } from '@/lib/treasuryComposition';
import { createIncomeThroughTreasury } from '@/apps/treasury/application/createIncome';
import { findRegistryByKey, TreasuryIdempotencyConflictError } from '@/apps/treasury/internal/idempotencyStore';
import { randomUUID } from 'crypto';
import { isActiveBranchContext, requireActiveBranchContext } from '@/lib/branch';
import { branchErrorResponse } from '@/lib/branch/operationalGates';
import { liveCashMovePredicate } from '@/lib/treasury/liveCashMoveSql';
import { isFinancialReportClassificationEnabled } from '@/lib/accounting/financialReportFlags';
import {
  buildCashMoveReportClassification,
} from '@/lib/accounting/financialReportClassification';
import {
  maybeBuildClassificationPayloadForDateRange,
  mergeIncomeOnlyClassification,
} from '@/lib/accounting/financialReportClassificationService';
import {
  EmployeeLedgerDualWriteError,
} from '@/lib/services/employeeLedgerDualWrite';
import { syncEmployeeFundingFromCashMove } from '@/lib/services/employeeLedgerFundingSyncService';
import { maybeScheduleFundingWhatsAppFromIncomeCategory } from '@/lib/services/employeeAdvanceWhatsAppNotify';
import { verifiedEmployeeTipSql } from '@/lib/accounting/verifiedEmployeeTipsSql';
import { parseStoreIncomeKind, storeIncomeCategoryName } from '@/lib/accounting/storeIncome';
import { CLEARING_METHOD_NAME, resolveSplitPaymentConfig } from '@/lib/clearingMethod';
import {
  ensureStoreIncomeCategory,
  findDuplicateStoreIncome,
} from '@/lib/services/storeIncomeService';

// ─────────────────────── GET /api/incomes ───────────────────────
// Query params: fromDate, toDate, expInId?, paymentMethodId?, shiftMoveId?, search?
export async function GET(req: NextRequest) {
  try {
    // PHASE1D: never trust browser branchId — always filter by the session's active branch
    const branch = await requireActiveBranchContext();
    if (!isActiveBranchContext(branch)) return branch;

    const db = await getPool();
    const url = new URL(req.url);
    const fromDate = url.searchParams.get('fromDate');
    const toDate   = url.searchParams.get('toDate');
    const expInId  = url.searchParams.get('expInId');
    const pmId     = url.searchParams.get('paymentMethodId');
    const shiftId  = url.searchParams.get('shiftMoveId');
    const search   = url.searchParams.get('search');

    // Default: today
    const today = new Date().toISOString().split('T')[0];
    const from  = fromDate || today;
    const to    = toDate   || today;

    const req1 = db.request()
      .input('branchId',        sql.Int,           branch.branchId)
      .input('fromDate',        sql.Date,          from)
      .input('toDate',          sql.Date,          to)
      .input('expInId',         sql.Int,           expInId         ? parseInt(expInId)  : null)
      .input('paymentMethodId', sql.Int,           pmId            ? parseInt(pmId)     : null)
      .input('shiftMoveId',     sql.Int,           shiftId         ? parseInt(shiftId)  : null)
      .input('search',          sql.NVarChar(200), search || null);

    const itemsResult = await req1.query(`
      SELECT
        CM.ID,
        CM.invID,
        CM.invDate,
        CM.invTime,
        CM.ExpINID,
        ISNULL(CAT.CatName, N'غير مصنف') AS CategoryName,
        CM.GrandTolal AS Amount,
        CM.Notes,
        CM.PaymentMethodID,
        ISNULL(PM.PaymentMethod, N'غير محدد') AS PaymentMethod,
        CM.ShiftMoveID,
        SM.NewDay,
        SM.StartDate,
        SM.StartTime,
        SM.EndDate,
        SM.EndTime,
        SM.Status AS ShiftStatus,
        U.UserID,
        U.UserName,
        S.ShiftID,
        S.ShiftName,
        ISNULL(CM.IsPayrollDeduction, 0) AS IsPayrollDeduction,
        ISNULL(CM.IsEmployeePayrollIncome, 0) AS IsEmployeePayrollIncome,
        CM.EmpID,
        map.TxnKind,
        map.EmpID AS EmpIdFromMap,
        ${isFinancialReportClassificationEnabled() ? `CASE WHEN ${verifiedEmployeeTipSql('CM', 'CAT')} THEN 1 ELSE 0 END` : '0'} AS VerifiedEmployeeTip
      FROM dbo.TblCashMove CM
      LEFT JOIN dbo.TblExpINCat CAT        ON CM.ExpINID        = CAT.ExpINID
      LEFT JOIN dbo.TblPaymentMethods PM   ON CM.PaymentMethodID = PM.PaymentID
      LEFT JOIN dbo.TblShiftMove SM        ON CM.ShiftMoveID    = SM.ID
      LEFT JOIN dbo.TblUser U              ON SM.UserID         = U.UserID
      LEFT JOIN dbo.TblShift S             ON SM.ShiftID        = S.ShiftID
      OUTER APPLY (
        SELECT TOP 1 m.TxnKind, m.EmpID
        FROM dbo.TblExpCatEmpMap m
        WHERE m.ExpINID = CM.ExpINID AND m.IsActive = 1
        ORDER BY m.ID DESC
      ) map
      WHERE CM.invType = N'ايرادات'
        AND ${liveCashMovePredicate('CM')}
        AND CM.BranchID = @branchId
        AND CM.invDate >= @fromDate
        AND CM.invDate <= @toDate
        AND (@expInId         IS NULL OR CM.ExpINID        = @expInId)
        AND (@paymentMethodId IS NULL OR CM.PaymentMethodID = @paymentMethodId)
        AND (@shiftMoveId     IS NULL OR CM.ShiftMoveID    = @shiftMoveId)
        AND (
          @search IS NULL
          OR CM.Notes            LIKE N'%' + @search + N'%'
          OR CAT.CatName         LIKE N'%' + @search + N'%'
          OR PM.PaymentMethod    LIKE N'%' + @search + N'%'
        )
      ORDER BY CM.invDate DESC, CM.ID DESC
    `);

    // ── Summary ──
    const req2 = db.request()
      .input('branchId', sql.Int, branch.branchId)
      .input('fromDate', sql.Date, from)
      .input('toDate',   sql.Date, to);
    const summaryResult = await req2.query(`
      SELECT
        ISNULL(SUM(GrandTolal), 0)  AS TotalIncome,
        COUNT(*)                    AS IncomeCount,
        ISNULL(AVG(GrandTolal), 0)  AS AverageIncome,
        MIN(invDate)                AS FirstIncomeDate,
        MAX(invDate)                AS LastIncomeDate
      FROM dbo.TblCashMove
      WHERE invType = N'ايرادات'
        AND ${liveCashMovePredicate()}
        AND BranchID = @branchId
        AND invDate >= @fromDate
        AND invDate <= @toDate
    `);

    // ── By Payment Method ──
    const req3 = db.request()
      .input('branchId', sql.Int, branch.branchId)
      .input('fromDate', sql.Date, from)
      .input('toDate',   sql.Date, to);
    const byPmResult = await req3.query(`
      SELECT
        CM.PaymentMethodID,
        ISNULL(PM.PaymentMethod, N'غير محدد') AS PaymentMethod,
        COUNT(*)                              AS IncomeCount,
        ISNULL(SUM(CM.GrandTolal), 0)        AS TotalIncome
      FROM dbo.TblCashMove CM
      LEFT JOIN dbo.TblPaymentMethods PM ON CM.PaymentMethodID = PM.PaymentID
      WHERE CM.invType = N'ايرادات'
        AND ${liveCashMovePredicate('CM')}
        AND CM.BranchID = @branchId
        AND CM.invDate >= @fromDate
        AND CM.invDate <= @toDate
      GROUP BY CM.PaymentMethodID, PM.PaymentMethod
      ORDER BY TotalIncome DESC
    `);

    // ── By Category ──
    const req4 = db.request()
      .input('branchId', sql.Int, branch.branchId)
      .input('fromDate', sql.Date, from)
      .input('toDate',   sql.Date, to);
    const byCatResult = await req4.query(`
      SELECT
        CM.ExpINID,
        ISNULL(CAT.CatName, N'غير مصنف') AS CategoryName,
        COUNT(*)                          AS IncomeCount,
        ISNULL(SUM(CM.GrandTolal), 0)    AS TotalIncome
      FROM dbo.TblCashMove CM
      LEFT JOIN dbo.TblExpINCat CAT ON CM.ExpINID = CAT.ExpINID
      WHERE CM.invType = N'ايرادات'
        AND ${liveCashMovePredicate('CM')}
        AND CM.BranchID = @branchId
        AND CM.invDate >= @fromDate
        AND CM.invDate <= @toDate
      GROUP BY CM.ExpINID, CAT.CatName
      ORDER BY TotalIncome DESC
    `);

    // ── By Shift ──
    const req5 = db.request()
      .input('branchId', sql.Int, branch.branchId)
      .input('fromDate', sql.Date, from)
      .input('toDate',   sql.Date, to);
    const byShiftResult = await req5.query(`
      SELECT
        CM.ShiftMoveID,
        SM.NewDay,
        S.ShiftName,
        U.UserName,
        COUNT(*)                       AS IncomeCount,
        ISNULL(SUM(CM.GrandTolal), 0) AS TotalIncome
      FROM dbo.TblCashMove CM
      LEFT JOIN dbo.TblShiftMove SM ON CM.ShiftMoveID = SM.ID
      LEFT JOIN dbo.TblShift S      ON SM.ShiftID     = S.ShiftID
      LEFT JOIN dbo.TblUser U       ON SM.UserID      = U.UserID
      WHERE CM.invType = N'ايرادات'
        AND ${liveCashMovePredicate('CM')}
        AND CM.BranchID = @branchId
        AND CM.invDate >= @fromDate
        AND CM.invDate <= @toDate
      GROUP BY CM.ShiftMoveID, SM.NewDay, S.ShiftName, U.UserName
      ORDER BY TotalIncome DESC
    `);

    const summaryRow = summaryResult.recordset[0] ?? {
      TotalIncome: 0,
      IncomeCount: 0,
      AverageIncome: 0,
      FirstIncomeDate: null,
      LastIncomeDate: null,
    };

    const classificationEnabled = isFinancialReportClassificationEnabled();
    const items = itemsResult.recordset.map((row: Record<string, unknown>) => {
      const { VerifiedEmployeeTip, ...base } = row;
      if (!classificationEnabled) return base;

      const reportClassification = buildCashMoveReportClassification({
        invType: 'ايرادات',
        inOut: 'in',
        amount: Number(row.Amount ?? 0),
        categoryName: String(row.CategoryName ?? ''),
        isPayrollDeduction: Boolean(row.IsPayrollDeduction),
        isEmployeePayrollIncome: Boolean(row.IsEmployeePayrollIncome),
        txnKind: row.TxnKind != null ? String(row.TxnKind) : null,
        empIdFromMap: row.EmpIdFromMap != null ? Number(row.EmpIdFromMap) : null,
        empId: row.EmpID != null ? Number(row.EmpID) : null,
        verifiedEmployeeTip: Boolean(VerifiedEmployeeTip),
      });

      return { ...base, reportClassification };
    });

    let classification: Awaited<ReturnType<typeof maybeBuildClassificationPayloadForDateRange>> = {
      classificationEnabled: false,
    };

    if (classificationEnabled) {
      classification = mergeIncomeOnlyClassification(
        await maybeBuildClassificationPayloadForDateRange({
          startDate: from,
          endDate: to,
          invTypeFilter: 'income',
          legacyTotals: {
            totalIncome: Number(summaryRow.TotalIncome ?? 0),
            incomeCount: Number(summaryRow.IncomeCount ?? 0),
          },
        }),
      );
    }

    return NextResponse.json({
      items,
      summary: summaryRow,
      byPaymentMethod: byPmResult.recordset,
      byCategory:    byCatResult.recordset,
      byShift:       byShiftResult.recordset,
      ...classification,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/incomes] GET error:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

function positiveSqlId(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 && id <= 2147483647 ? id : null;
}

function exactIncomeAmount(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const amount = Number(value);
  const cents = Math.round(amount * 100);
  return Number.isSafeInteger(cents) && cents > 0 && cents <= 9999999999 &&
    Math.abs(amount * 100 - cents) < 1e-6 ? cents / 100 : null;
}

class IncomeCreateValidationError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

// ─────────────────────── POST /api/incomes ───────────────────────
export async function POST(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 });

    const body = await req.json();
    const { notes } = body;
    const amountNum = exactIncomeAmount(body.amount);
    const paymentMethodId = positiveSqlId(body.paymentMethodId);
    const storeIncomeKind = parseStoreIncomeKind(body.storeIncomeKind);
    let expInId = positiveSqlId(body.expInId);

    // ── Client-side validation ──
    if (amountNum === null) return NextResponse.json({ error: 'قيمة الإيراد يجب أن تكون موجبة بالجنيه والقرش' }, { status: 400 });
    if (!storeIncomeKind && !expInId) {
      return NextResponse.json({ error: 'يجب اختيار تصنيف الإيراد' }, { status: 400 });
    }
    if (!paymentMethodId) return NextResponse.json({ error: 'يجب اختيار طريقة الدفع' }, { status: 400 });

    const { resolveBranchDayAndShiftForWrite } = await import('@/lib/branch/operationalGates');
    const { finalizeCurrentFinancialWrite } = await import('@/lib/branch/financialOwnershipPolicy');
    const gated = await resolveBranchDayAndShiftForWrite(session.UserID, { requireSignedTenantAdmission: true });
    if (!gated.ok) return gated.response;
    const admittedTenant = gated.branch.tenantId;
    if (!admittedTenant || admittedTenant.toLowerCase() !== session.TenantId?.toLowerCase()) {
      return NextResponse.json({ error: 'يلزم إعادة تسجيل الدخول', code: 'INCOME_SCOPE_CHANGED' }, { status: 403 });
    }
    const owned = finalizeCurrentFinancialWrite('income.create', gated, body);
    if (!owned.ok) return owned.response;
    const branchId = owned.ownership.branchId;
    const invDate = owned.ownership.businessDate!;
    if ((body.expectedBranchId != null && positiveSqlId(body.expectedBranchId) !== branchId) ||
        (body.expectedShiftMoveId != null && positiveSqlId(body.expectedShiftMoveId) !== owned.ownership.shiftMoveId) ||
        (body.invDate != null && body.invDate !== invDate)) {
      return NextResponse.json({error:'فرع أو وردية أو يوم التسجيل تغيّر. حدّث الصفحة وراجع سجل الإيرادات أولاً.',code:'INCOME_SCOPE_CHANGED'}, { status:409 });
    }

    const actor = await buildStaffActorContext(session.UserID, session.TenantId);
    const treasuryPorts = await buildTreasuryWritePorts(actor);
    if (treasuryPorts.tenantId.toLowerCase() !== admittedTenant.toLowerCase()) {
      return NextResponse.json({ error: 'يلزم إعادة تسجيل الدخول', code: 'INCOME_SCOPE_CHANGED' }, { status: 403 });
    }
    const notesText = typeof notes === 'string' ? notes.trim() : '';
    const explicitRequestKey = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
    if (explicitRequestKey.length > 256 || (body.idempotencyKey != null && typeof body.idempotencyKey !== 'string')) {
      return NextResponse.json({ error: 'معرّف طلب الإيراد غير صالح' }, { status: 400 });
    }
    const idempotencyKey = explicitRequestKey || (storeIncomeKind
      ? `store-income:${branchId}:${invDate}:${storeIncomeKind}:${amountNum}:${paymentMethodId}`
      : `income:${branchId}:${randomUUID()}`);
    const ambiguousReceipt = 'يوجد إيراد بنفس البيانات بدون معرّف طلب مستقل. راجع سجل الإيرادات قبل إعادة التسجيل.';

    const captureSources=UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE&&invDate.slice(0,7)>='2026-12'&&!storeIncomeKind;
    const created = await withUnitOfWork(async ({ transaction }) => {
      if(captureSources)await lockMappedIncomeBranchDraft(transaction,treasuryPorts.tenantId,branchId);
      // Resolve and lock request identity before checking a store category,
      // so a replay doesn't reactivate a category or mutate its mappings.
      const prior = explicitRequestKey ? await findRegistryByKey(transaction, treasuryPorts.tenantId, idempotencyKey) : null;
      const mapped=captureSources&&!prior?await prepareMappedEmployeeIncomeDraft(transaction,{tenantId:treasuryPorts.tenantId,branchId,categoryId:Number(expInId),businessDate:invDate}):null;
      let clearingMethodId: number;
      try {
        const configured = await new sql.Request(transaction).query(`
          SELECT Value FROM dbo.TblSettingValues WITH (HOLDLOCK) WHERE Name=N'SplitClearingMethodID'`);
        const exactConfigured = positiveSqlId(configured.recordset[0]?.Value);
        clearingMethodId = (await resolveSplitPaymentConfig(transaction)).clearingMethodId;
        if(configured.recordset.length!==1 || exactConfigured!==clearingMethodId) throw Error('Invalid clearing config');
      } catch { throw new IncomeCreateValidationError('تعذر إثبات حساب تسوية طرق الدفع؛ راجع الإعدادات',409); }
      const method = await new sql.Request(transaction)
        .input('pm', sql.Int, paymentMethodId)
        .input('tenant',sql.UniqueIdentifier,treasuryPorts.tenantId)
        .input('clearingName',sql.NVarChar(200),CLEARING_METHOD_NAME)
        .query(`SELECT PaymentID FROM dbo.TblPaymentMethods WITH (UPDLOCK,HOLDLOCK)
          WHERE PaymentID=@pm AND TenantId=@tenant
            AND ISNULL(LTRIM(RTRIM(PaymentMethod)),N'')<>N''
            AND LTRIM(RTRIM(PaymentMethod))<>@clearingName`);
      if (method.recordset.length!==1 || paymentMethodId===clearingMethodId) {
        throw new IncomeCreateValidationError('اختار طريقة دفع حقيقية داخل المنشأة');
      }

      let storeCategoryName: string | null = null;
      if (storeIncomeKind) {
        if(prior) {
          storeCategoryName = storeIncomeCategoryName(storeIncomeKind);
          const priorCategory = await new sql.Request(transaction)
            .input('id',sql.Int,prior.CashMoveId)
            .input('tenant',sql.UniqueIdentifier,treasuryPorts.tenantId)
            .input('catName',sql.NVarChar(200),storeCategoryName)
            .query(`SELECT cat.ExpINID AS categoryId
              FROM dbo.TblCashMove c INNER JOIN dbo.TblExpINCat cat ON cat.ExpINID=c.ExpINID
              WHERE c.ID=@id AND cat.TenantId=@tenant AND cat.CatName=@catName AND cat.ExpINType=N'ايرادات'`);
          if(priorCategory.recordset.length!==1) throw new TreasuryIdempotencyConflictError('معرّف الطلب مرتبط بتصنيف إيراد مختلف');
          expInId = Number(priorCategory.recordset[0].categoryId);
        } else {
          const ensured = await ensureStoreIncomeCategory(transaction,storeIncomeKind,session.TenantId);
          expInId = ensured.expInId;
          storeCategoryName = ensured.categoryName;
        }

        // Equal amount/date/method is not reliable identity. Only retain the
        // conservative legacy ambiguity guard when the caller has no request ID.
        if (!explicitRequestKey) {
          const dup = await findDuplicateStoreIncome(transaction, {
            branchId, invDate, expInId: Number(expInId),
            amount: amountNum, paymentMethodId: Number(paymentMethodId),
          });
          if (dup) throw new TreasuryIdempotencyConflictError(ambiguousReceipt);
        }
      }

      const category = await new sql.Request(transaction)
        .input('cat',sql.Int,Number(expInId)).input('tenant',sql.UniqueIdentifier,treasuryPorts.tenantId)
        .query(`SELECT ExpINID FROM dbo.TblExpINCat WITH (UPDLOCK,HOLDLOCK)
          WHERE ExpINID=@cat AND TenantId=@tenant AND ExpINType=N'ايرادات'
            AND ISNULL(LTRIM(RTRIM(CatName)),N'') COLLATE Latin1_General_100_BIN2 <> N'معادلة'`);
      if(category.recordset.length!==1) throw new IncomeCreateValidationError('تصنيف الإيراد غير موجود ضمن إيرادات المنشأة');

      const effectiveNotes = notesText || (storeIncomeKind ? (storeCategoryName ?? 'إيراد للمحل') : null);
      if (prior) {
        // Existing treasury fingerprints prove monetary command identity but
        // not notes. Reject stale/changed/reversed receipts instead of calling
        // them successful retries, without changing historical fingerprints.
          const current = await new sql.Request(transaction)
            .input('id', sql.Int, prior.CashMoveId)
            .input('branchId', sql.Int, branchId)
            .input('businessDayId', sql.Int, owned.ownership.businessDayId)
            .input('shiftMoveId', sql.Int, owned.ownership.shiftMoveId)
            .input('date', sql.Date, invDate)
            .input('categoryId', sql.Int, Number(expInId))
            .input('amount', sql.Decimal(10,2), amountNum)
            .input('paymentMethodId', sql.Int, Number(paymentMethodId))
            .query(`
              SELECT Notes FROM dbo.TblCashMove WITH (UPDLOCK,HOLDLOCK)
              WHERE ID=@id AND BranchID=@branchId AND BusinessDayID=@businessDayId
                AND ShiftMoveID=@shiftMoveId AND invDate=@date
                AND invType=N'ايرادات' AND inOut=N'in'
                AND ExpINID=@categoryId AND GrandTolal=@amount AND PaymentMethodID=@paymentMethodId
                AND ISNULL(IsReversed,0)=0 AND ReversalOfCashMoveId IS NULL
            `);
          if(prior.Kind!=='post' || current.recordset.length!==1 ||
              String(current.recordset[0].Notes??'').trim()!==String(effectiveNotes??'').trim()) {
            throw new TreasuryIdempotencyConflictError('معرّف الطلب مرتبط بإيراد مختلف أو تم عكسه؛ استخدم معرّفًا جديدًا فقط لإيراد جديد.');
          }
      }

      const result = await createIncomeThroughTreasury(transaction, treasuryPorts, {
        locationId: branchId,
        expectedCurrent:{businessDayId:owned.ownership.businessDayId!,businessDate:invDate,shiftInstanceId:owned.ownership.shiftMoveId!},
        amount: amountNum,
        categoryId: Number(expInId),
        paymentMethodId: Number(paymentMethodId),
        notes: effectiveNotes,
        idempotencyKey,
      });

      if (storeIncomeKind && !explicitRequestKey && result.idempotentReplay) {
        throw new TreasuryIdempotencyConflictError(ambiguousReceipt);
      }

      let fundingSync: { ledgerDualWrite: boolean; outcome: string } = {
        ledgerDualWrite: false,
        outcome: 'skipped_store_income',
      };
      if (result.idempotentReplay) {
        fundingSync = { ledgerDualWrite:false, outcome:'skipped_idempotent_replay' };
      } else if (!storeIncomeKind) {
        fundingSync = await syncEmployeeFundingFromCashMove(transaction, result.cashMoveId, {
          createdByUserId: session.UserID,
          draftFreshMappedIncome:Boolean(mapped),
        });
        if(captureSources)await completeMappedEmployeeIncomeDraft(transaction,mapped,{cashMoveId:result.cashMoveId,amount:amountNum,actorUserId:session.UserID,replay:false,outcome:fundingSync.outcome});
      }

      const rowRes = await new sql.Request(transaction)
        .input('id', sql.Int, result.cashMoveId)
        .query(`
          SELECT
            ID, invID, invDate, invTime, ExpINID, GrandTolal AS Amount, Notes,
            ShiftMoveID, PaymentMethodID, EmpID
          FROM dbo.TblCashMove WHERE ID = @id
        `);

      if (result.idempotentReplay) {
        const cashEmployeeId = rowRes.recordset[0]?.EmpID;
        if(!rowRes.recordset[0] || (storeIncomeKind && cashEmployeeId != null)) {
          throw new TreasuryIdempotencyConflictError('إيراد سابق يحتاج مراجعة الربط بدفتر الموظفين');
        }
        if(!storeIncomeKind) {
          // The originally committed funding link, not today's category map,
          // governs a retry. Refuse inconsistent evidence; never auto-repair.
          const links = await new sql.Request(transaction)
            .input('cash',sql.Int,result.cashMoveId).input('emp',sql.Int,cashEmployeeId??null)
            .input('tenant',sql.UniqueIdentifier,treasuryPorts.tenantId)
            .input('branch',sql.Int,branchId).input('date',sql.Date,invDate)
            .input('month',sql.NVarChar(7),invDate.slice(0,7)).input('amount',sql.Decimal(12,2),amountNum)
            .query(`SELECT CASE WHEN l.CashMoveID=@cash AND l.RefType=N'TblCashMove' AND l.RefID=@cash
                 AND l.EmpID=@emp AND l.BranchID=@branch AND l.EntryDate=@date AND l.PayrollMonth=@month
                 AND l.EntryDirection=N'credit' AND l.Amount=@amount
                 AND EXISTS(SELECT 1 FROM dbo.TblEmp e WHERE e.EmpID=l.EmpID AND e.TenantId=@tenant)
                 THEN 1 ELSE 0 END AS exactLink
                 FROM dbo.TblEmpLedgerEntry l WITH (UPDLOCK,HOLDLOCK)
                 WHERE l.EntryReason=N'employee_funding' AND ISNULL(l.IsVoided,0)=0
                   AND (l.CashMoveID=@cash OR (l.RefType=N'TblCashMove' AND l.RefID=@cash))`);
          if(cashEmployeeId==null ? links.recordset.length!==0 :
              links.recordset.length!==1 || links.recordset[0].exactLink!==1) {
            throw new TreasuryIdempotencyConflictError('قيد تمويل سابق غير متطابق؛ المراجعة مطلوبة قبل أي تصحيح');
          }
        }
      }

      return {
        inserted: rowRes.recordset[0],
        fundingSync,
        idempotentReplay: result.idempotentReplay,
        duplicate: false,
        resolvedExpInId: Number(expInId),
      };
    },{serializable:captureSources});

    const fundingWa = storeIncomeKind || created.idempotentReplay
      ? { scheduled: false }
      : await maybeScheduleFundingWhatsAppFromIncomeCategory({
          expINID: created.resolvedExpInId,
          invID: Number(created.inserted.invID),
          amount: amountNum,
          paymentMethodId: Number(paymentMethodId),
          notes: notesText || undefined,
        });

    return NextResponse.json({
      ...created.inserted,
      storeIncomeKind: storeIncomeKind ?? undefined,
      duplicate: created.duplicate || undefined,
      ledgerDualWrite: created.fundingSync.ledgerDualWrite,
      ledgerSync: created.fundingSync.outcome,
      advanceWhatsApp: fundingWa.scheduled,
      idempotentReplay: created.idempotentReplay,
    }, { status: created.idempotentReplay || created.duplicate ? 200 : 201 });
  } catch (err: unknown) {
    if (err instanceof IncomeCreateValidationError) {
      return NextResponse.json({error:err.message}, {status:err.status});
    }
    if (err instanceof TreasuryIdempotencyConflictError) {
      return NextResponse.json({ error: err.message, code: 'INCOME_REQUEST_CONFLICT' }, { status: 409 });
    }
    if (err instanceof EmployeeLedgerDualWriteError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    const mapped = branchErrorResponse(err);
    if (mapped) return mapped;
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/incomes] POST error:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
