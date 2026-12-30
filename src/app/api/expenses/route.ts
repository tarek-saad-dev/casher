import type { Transaction } from 'mssql';
import { UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE, executeUnifiedEmployeeExpenseSqlDraft } from '@/lib/reports/unifiedEmployeeExpenseSqlDraft';
import { EmployeeExpensePolicyError } from '@/lib/hr/employeeExpensePolicy';
import { productTargetFeatureScope } from '@/lib/sales/productTargetReleasePolicy';
import { allocateExistingProductWithdrawal } from '@/lib/services/productTargetWithdrawalPurpose';
import { assertProductPayoutCashCanMutate } from '@/lib/services/productPayoutCashMutationGuard';
import { ProductTargetLedgerError } from '@/lib/services/productTargetLedgerService';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { isEmployeeLedgerDualWriteEnabled } from '@/lib/employeeLedgerConfig';
import { tenantIdForBranchContext } from '@/platform/masterData/tenantScope';
import { isExactEmployeeWithdrawalPosted, resolveExactEmployeeWithdrawal } from '@/lib/hr/exactEmployeeWithdrawal';
import { NextRequest, NextResponse } from 'next/server';
import { getPool, sql } from '@/lib/db';
import { withUnitOfWork } from '@/platform/public';
import { buildStaffActorContext } from '@/lib/bookingSchedulingComposition';
import { buildTreasuryWritePorts } from '@/lib/treasuryComposition';
import { createExpenseThroughTreasury } from '@/apps/treasury/application/createExpense';
import { getSession } from '@/lib/session';
import type { CreateExpensePayload } from '@/lib/types';
import { randomUUID } from 'crypto';
import {
  EmployeeLedgerDualWriteError,
  formatLedgerEntryDate,
  maybeSyncAdvanceLedgerForExpenseCashMove,
} from '@/lib/services/employeeLedgerDualWrite';
import {
  maybeScheduleAdvanceWhatsAppFromExpenseCategory,
} from '@/lib/services/employeeAdvanceWhatsAppNotify';
import { getCairoInvTimeDotStr } from '@/lib/businessDate';
import { branchErrorResponse } from '@/lib/branch/operationalGates';
import { liveCashMoveAndClause } from '@/lib/treasury/liveCashMoveSql';

// GET /api/expenses — List expenses with optional filters
export async function GET(req: NextRequest) {
  try {
    const { requireAuthenticatedBranchContext } = await import(
      '@/lib/branch/operationalGates'
    );
    const { isActiveBranchContext } = await import('@/lib/branch/context');
    const branch = await requireAuthenticatedBranchContext();
    if (!isActiveBranchContext(branch)) return branch;

    const db = await getPool();
    const url = new URL(req.url);
    const dateFrom = url.searchParams.get('dateFrom');
    const dateTo = url.searchParams.get('dateTo');
    const catId = url.searchParams.get('catId');
    const shiftId = url.searchParams.get('shiftId');
    const today = url.searchParams.get('today'); // "1" = today only
    const paymentMethodId = url.searchParams.get('paymentMethodId');

    // PHASE1D: never trust browser branchId — always filter by the session's active branch
    const liveClause = await liveCashMoveAndClause(db, 'cm');
    let whereClause = `WHERE cm.invType = N'مصروفات' AND cm.inOut = N'out' AND cm.BranchID = @branchId${liveClause}`;
    const request = db.request();
    request.input('branchId', sql.Int, branch.branchId);

    if (today === '1') {
      // Use the current open business day date for the active branch
      whereClause +=
        ' AND cm.invDate = (SELECT TOP 1 NewDay FROM [dbo].[TblNewDay] WHERE Status = 1 AND BranchID = @branchId ORDER BY ID DESC)';
    } else {
      if (dateFrom) {
        whereClause += ' AND cm.invDate >= @dateFrom';
        request.input('dateFrom', sql.Date, dateFrom);
      }
      if (dateTo) {
        whereClause += ' AND cm.invDate <= @dateTo';
        request.input('dateTo', sql.Date, dateTo);
      }
    }

    if (catId) {
      whereClause += ' AND cm.ExpINID = @catId';
      request.input('catId', sql.Int, parseInt(catId));
    }

    if (shiftId) {
      whereClause += ' AND cm.ShiftMoveID = @shiftId';
      request.input('shiftId', sql.Int, parseInt(shiftId));
    }

    if (paymentMethodId && paymentMethodId !== 'all') {
      whereClause += ' AND cm.PaymentMethodID = @paymentMethodId';
      request.input('paymentMethodId', sql.Int, parseInt(paymentMethodId));
    }

    const result = await request.query(`
      SELECT
        cm.ID,
        cm.invID,
        cm.invDate,
        cm.invTime,
        cm.ExpINID,
        ISNULL(cat.CatName, N'—') AS CatName,
        cm.GrandTolal,
        cm.Notes,
        cm.ShiftMoveID,
        cm.PaymentMethodID,
        pm.PaymentMethod,
        u.UserName
      FROM [dbo].[TblCashMove] cm
      LEFT JOIN [dbo].[TblExpINCat] cat ON cm.ExpINID = cat.ExpINID
      LEFT JOIN [dbo].[TblPaymentMethods] pm ON cm.PaymentMethodID = pm.PaymentID
      LEFT JOIN [dbo].[TblShiftMove] sm ON cm.ShiftMoveID = sm.ID
      LEFT JOIN [dbo].[TblUser] u ON sm.UserID = u.UserID
      ${whereClause}
      ORDER BY cm.ID DESC
    `);

    return NextResponse.json(result.recordset);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/expenses] GET error:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// POST /api/expenses — Create a new expense (single TblCashMove row)
export async function POST(req: NextRequest) {
  const requestId = randomUUID();
  const startTime = Date.now();
  const log = (step: string, data?: unknown) => {
    console.info('[expenses]', {
      requestId,
      step,
      elapsedMs: Date.now() - startTime,
      ...(data ? { data } : {}),
    });
  };

  try {
    const body: CreateExpensePayload & { idempotencyKey?: unknown; employeeWithdrawal?: { employeeId?: number; expectedBranchId?: number; purpose?: unknown; creditPostingId?: unknown } } = await req.json();
    const explicit = Object.hasOwn(body, 'employeeWithdrawal');
    const employeeScope = body.employeeWithdrawal;
    const validId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 2147483647;
    if (explicit && (!validId(employeeScope?.employeeId) || !validId(employeeScope?.expectedBranchId))) {
      return NextResponse.json({ error: 'اختار الموظف والفرع المطلوبين.' }, { status: 400 });
    }
    const productIntent=employeeScope?.purpose==='product';
    if(employeeScope&&(employeeScope.purpose!==undefined&&employeeScope.purpose!=='ordinary'&&!productIntent
      || productIntent&&!validId(employeeScope.creditPostingId)
      || !productIntent&&employeeScope.creditPostingId!==undefined)){
      return NextResponse.json({error:'الغرض من سحب الموظف غير صالح.'},{status:400});
    }
    if (UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE && productIntent) {
      return NextResponse.json({error:'سجل مصروف الموظف من الحساب الموحد بدون تحديد غرض.'},{status:409});
    }
    if(productIntent&&(process.env.PRODUCT_TARGET_LEDGER_ENABLED!=='true'||process.env.PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED!=='true')){
      return NextResponse.json({error:'صرف تارجت المنتجات غير مفعل.'},{status:409});
    }
    log('request-received', { amount: body.amount, expINID: body.expINID, paymentMethodId: body.paymentMethodId });

    if (explicit && (typeof body.idempotencyKey !== 'string' || body.idempotencyKey.length !== 36
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.idempotencyKey)
      || typeof body.amount !== 'number' || !Number.isSafeInteger(Math.round(body.amount * 100))
      || Math.abs(body.amount - Math.round(body.amount * 100) / 100) > 1e-6)) {
      return NextResponse.json({ error: 'مبلغ السحب أو معرّف المحاولة غير صالح.' }, { status: 400 });
    }

    // ──── Validation (read-only, before transaction) ────
    if (!body.expINID || body.expINID <= 0) {
      log('validation-failed', { field: 'expINID', reason: 'missing or non-positive' });
      return NextResponse.json({ error: 'يجب اختيار فئة المصروف' }, { status: 400 });
    }
    if (!body.amount || body.amount <= 0) {
      log('validation-failed', { field: 'amount', reason: 'missing or non-positive' });
      return NextResponse.json({ error: 'يجب إدخال مبلغ صحيح أكبر من صفر' }, { status: 400 });
    }
    if (!body.paymentMethodId) {
      log('validation-failed', { field: 'paymentMethodId', reason: 'missing' });
      return NextResponse.json({ error: 'يجب اختيار طريقة الدفع' }, { status: 400 });
    }

    // ──── Session enforcement ────
    const sessionUser = await getSession();
    if (!sessionUser) {
      log('auth-failed', { reason: 'no session' });
      return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 });
    }
    const userID = sessionUser.UserID;
    log('session-ok', { userID });

    const db = await getPool();
    log('db-connected');

    // ──── Enforce active branch business day + user shift (Phase 1C) ────
    log('before-active-day-lookup');
    const { resolveBranchDayAndShiftForWrite } = await import(
      '@/lib/branch/operationalGates'
    );
    const gated = await resolveBranchDayAndShiftForWrite(userID,{requireSignedTenantAdmission:true});
    if (!gated.ok) return gated.response;
    const { finalizeCurrentFinancialWrite } = await import('@/lib/branch/financialOwnershipPolicy');
    const owned = finalizeCurrentFinancialWrite('expense.create', gated, body);
    if (!owned.ok) return owned.response;
    if (!gated.shift || owned.ownership.shiftMoveId == null) {
      log('rejected', { reason: 'no active shift for user', userID });
      return NextResponse.json({ error: 'لا يوجد وردية مفتوحة لهذا المستخدم — لا يمكن تسجيل مصروف' }, { status: 400 });
    }
    const activeDay = { ID: owned.ownership.businessDayId!, NewDay: owned.ownership.businessDate! };
    const invDate = owned.ownership.businessDate!;
    const shiftMoveID = owned.ownership.shiftMoveId;
    log('active-day-resolved', { dayId: activeDay.ID, invDate, branchId: gated.branch.branchId });
    log('active-shift-resolved', { shiftMoveID, userID: gated.shift.userId });

    let employeeTenant: string | null = null;
    if (employeeScope && explicit) {
      const expenses = await requirePageAccess('/expenses');
      const hr = await requirePageAccess('/admin/hr');
      if (!isAuthResult(expenses) || !isAuthResult(hr) || expenses.userId !== userID || hr.userId !== userID
        || hr.tenantId !== expenses.tenantId || employeeScope.expectedBranchId !== gated.branch.branchId) {
        return NextResponse.json({ error: 'صلاحية الموظف أو الفرع غير متاحة.' }, { status: 403 });
      }
      employeeTenant = await tenantIdForBranchContext(gated.branch, db);
      if (productIntent && !productTargetFeatureScope({tenantId:employeeTenant,branchId:gated.branch.branchId})) {
        return NextResponse.json({ error: 'تارجت المنتجات غير متاح لهذا الفرع.' }, { status: 409 });
      }
      if (!isEmployeeLedgerDualWriteEnabled() || employeeTenant !== expenses.tenantId) {
        return NextResponse.json({ error: 'ربط دفتر الموظف غير متاح. لم يتم تسجيل أي مصروف.' }, { status: 409 });
      }
    }

    // ──── Validate category belongs to مصروفات ────
    log('before-category-lookup');
    const catResult = await db.request()
      .input('expINID', sql.Int, body.expINID)
      .query(`
        SELECT ExpINID, CatName FROM [dbo].[TblExpINCat]
        WHERE ExpINID = @expINID AND ExpINType = N'مصروفات'
      `);
    log('after-category-lookup');
    if (catResult.recordset.length === 0) {
      log('rejected', { reason: 'invalid expense category', expINID: body.expINID });
      return NextResponse.json({ error: 'فئة المصروف غير صالحة' }, { status: 400 });
    }
    const catName = catResult.recordset[0].CatName;
    log('category-resolved', { catName, expINID: body.expINID });

    // ──── Prepare values ────
    const amount = Math.max(0, body.amount);
    const invTime = getCairoInvTimeDotStr();
    const notesText = body.notes || catName;

    const actor = await buildStaffActorContext(userID, sessionUser.TenantId);
    const treasuryPorts = await buildTreasuryWritePorts(actor);
    const idempotencyKey =
      typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim()
        ? body.idempotencyKey.trim()
        : `expense:${owned.ownership.branchId}:${requestId}`;

    try {
      const postCanonicalExpense = async (transaction: Transaction) => {
        if (employeeTenant && employeeScope) {
          const mapping = await resolveExactEmployeeWithdrawal(new sql.Request(transaction), employeeTenant, employeeScope.employeeId!, true);
          if (!mapping || mapping.categoryId !== body.expINID) throw new Error('EMPLOYEE_WITHDRAWAL_LINK_REQUIRED');
        }
        const result = await createExpenseThroughTreasury(transaction, treasuryPorts, {
          locationId: owned.ownership.branchId,
          expectedCurrent:{businessDayId:activeDay.ID,businessDate:invDate,shiftInstanceId:shiftMoveID},
          amount,
          categoryId: body.expINID,
          paymentMethodId: body.paymentMethodId,
          notes: notesText,
          idempotencyKey,
          invTime,
          ...(employeeTenant&&employeeScope?{employeePurpose:{employeeId:employeeScope.employeeId!,branchId:gated.branch.branchId,actorUserId:userID,
            purpose:productIntent?{kind:'product' as const,creditPostingId:employeeScope.creditPostingId as number,requestId:idempotencyKey}:{kind:'ordinary' as const}}}:{}),
        });

        if(result.idempotentReplay&&!productIntent){
          try{await assertProductPayoutCashCanMutate(transaction,result.cashMoveId,true);}
          catch(error){if((error as {statusCode?:number}).statusCode===409)throw Object.assign(new Error('الغرض الأصلي للسحب مرتبط بتارجت المنتجات.'),{statusCode:409});throw error;}
        }
        const ledgerResult = employeeTenant && result.idempotentReplay ? { ledgerDualWrite: true, outcome: undefined } : await maybeSyncAdvanceLedgerForExpenseCashMove(db, transaction, {
          cashMoveId: result.cashMoveId,
          expINID: body.expINID,
          entryDate: formatLedgerEntryDate(invDate),
          amount,
          createdByUserId: userID,
        });

        // A stale generic client cannot use a mapped employee expense to escape the
        // source waterfall. The entire tentative cash/ledger mutation rolls back.
        if (UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE && !explicit && ledgerResult.ledgerDualWrite) {
          throw new Error('EMPLOYEE_WITHDRAWAL_LINK_REQUIRED');
        }
        if (employeeTenant && employeeScope && (!ledgerResult.ledgerDualWrite || !await isExactEmployeeWithdrawalPosted(new sql.Request(transaction), {
          tenantId: employeeTenant, branchId: gated.branch.branchId, employeeId: employeeScope.employeeId!, amount,
          categoryId: body.expINID, methodId: body.paymentMethodId, cashMoveId: result.cashMoveId,
        }))) throw new Error('EMPLOYEE_WITHDRAWAL_LINK_REQUIRED');

        let productTargetAllocatedMinor=0;
        if(employeeTenant&&employeeScope&&productIntent){
          const linked=await allocateExistingProductWithdrawal(transaction,{tenantId:employeeTenant,branchId:gated.branch.branchId,actorUserId:userID},{
            employeeId:employeeScope.employeeId!,payrollMonth:invDate.slice(0,7),cashMoveId:result.cashMoveId,amountMinor:Math.round(amount*100),
            creditPostingId:employeeScope.creditPostingId as number,requestId:idempotencyKey,idempotentReplay:result.idempotentReplay,
          });
          productTargetAllocatedMinor=linked.allocation.AmountMinor;
        }

        const invRes = await new sql.Request(transaction)
          .input('id', sql.Int, result.cashMoveId)
          .query(`SELECT invID FROM dbo.TblCashMove WHERE ID = @id`);

        return {
          cashMoveId: result.cashMoveId,
          invID: invRes.recordset[0]?.invID as number,
          ledgerResult,
          idempotentReplay: result.idempotentReplay,
          productTargetAllocatedMinor,
        };
      };
      // Draft route wiring deliberately OFF; all existing write paths continue
      // unchanged. The initial adapter is restricted to explicit ordinary employee
      // expenses until the other writers and product claim lifecycle are proved.
      const created = UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE && employeeTenant && employeeScope && explicit && !productIntent
        ? await executeUnifiedEmployeeExpenseSqlDraft({
            db,actorUserId:userID,signedTenantId:employeeTenant,signedActiveBranchId:gated.branch.branchId,
            intent:{
              scope:{tenantId:employeeTenant,employeeId:employeeScope.employeeId!,branchId:gated.branch.branchId,payrollMonth:invDate.slice(0,7)},
              requestId:idempotencyKey,amountMinor:Math.round(amount*100),paymentMethodId:body.paymentMethodId,
              categoryId:body.expINID,businessDayId:activeDay.ID,shiftMoveId:shiftMoveID,notes:notesText,
            },
            authorizeSignedScope:async()=>{
              const expenses=await requirePageAccess('/expenses');
              const hr=await requirePageAccess('/admin/hr');
              if(!isAuthResult(expenses)||!isAuthResult(hr)||expenses.userId!==userID||hr.userId!==userID||
                expenses.tenantId!==employeeTenant||hr.tenantId!==employeeTenant||employeeScope.expectedBranchId!==gated.branch.branchId)
                throw Object.assign(new Error('صلاحية الموظف أو الفرع غير متاحة.'),{statusCode:409});
            },
            verifyOperationalContext:async(tx)=>{
              const ctx=await treasuryPorts.calendar.resolveFinancialWriteContext(tx,treasuryPorts.actor,{locationId:gated.branch.branchId,expectedCurrent:{businessDayId:activeDay.ID,businessDate:invDate,shiftInstanceId:shiftMoveID}});
              if(ctx.scope!=='SHIFT'||ctx.shiftInstanceId!==shiftMoveID||ctx.businessDayId!==activeDay.ID||ctx.businessDate!==invDate)
                throw Object.assign(new Error('تغيرت ملكية اليوم أو الوردية قبل تسجيل المصروف.'),{statusCode:409});
            },
            postCanonicalExpense,
            replayResult:receipt=>({cashMoveId:receipt.cashMoveId,invID:receipt.invID,ledgerResult:{ledgerDualWrite:true,outcome:undefined},
              idempotentReplay:true,productTargetAllocatedMinor:0}),
          })
        : await withUnitOfWork(({ transaction }) => postCanonicalExpense(transaction));

      const advanceWa = productIntent || employeeTenant && created.idempotentReplay ? { scheduled: false } : await maybeScheduleAdvanceWhatsAppFromExpenseCategory({
        branchId: gated.branch.branchId,
        expINID: body.expINID,
        invID: created.invID,
        amount,
        paymentMethodId: body.paymentMethodId,
        notes: notesText,
      });

      return NextResponse.json({
        invID: created.invID,
        cashMoveId: created.cashMoveId,
        catName,
        amount,
        duplicate: created.idempotentReplay,
        ledgerDualWrite: created.ledgerResult.ledgerDualWrite,
        productTargetAllocatedMinor:created.productTargetAllocatedMinor,
        ledgerSync: created.ledgerResult.outcome ?? null,
        advanceWhatsApp: advanceWa.scheduled,
      }, { status: created.idempotentReplay ? 200 : 201 });
    } catch (err) {
      if(err instanceof EmployeeExpensePolicyError) return NextResponse.json({error:err.message},{status:err.statusCode});
      if (err instanceof Error && err.message === 'EMPLOYEE_WITHDRAWAL_LINK_REQUIRED') {
        return NextResponse.json({ error: 'تعذر إثبات ربط المصروف بهذا الموظف. لم يتم تسجيل حركة جديدة.' }, { status: 409 });
      }
      if(err instanceof ProductTargetLedgerError||(err as {statusCode?:number})?.statusCode===409){
        return NextResponse.json({error:err instanceof Error?err.message:'تعذر إثبات الغرض من السحب.'},{status:409});
      }
      if (err instanceof EmployeeLedgerDualWriteError) {
        log('ledger-dual-write-error', { error: err.message });
        return NextResponse.json({ error: err.message, requestId }, { status: 503 });
      }
      log('transaction-error', {
        error: err instanceof Error ? err.message : String(err),
        code: (err as any)?.code,
        number: (err as any)?.number,
      });

      const errCode = (err as any)?.code;
      const errStatus = (err as any)?.statusCode;
      const errNumber = (err as any)?.number;
      if (errCode === 'TREASURY_BUSY' || errStatus === 503) {
        return NextResponse.json(
          { success: false, code: 'TREASURY_BUSY', message: (err as Error).message, requestId },
          { status: 503 }
        );
      }
      if (errNumber === 1222 || errNumber === 1205) {
        return NextResponse.json(
          { success: false, code: errNumber === 1205 ? 'DEADLOCK' : 'LOCK_TIMEOUT', message: 'الخزينة مشغولة بعملية أخرى حاليًا. حاول مرة أخرى بعد لحظات.', requestId },
          { status: 503 }
        );
      }
      const mapped = branchErrorResponse(err);
      if (mapped) return mapped;
      throw err;
    }
  } catch (err: unknown) {
    const mapped = branchErrorResponse(err);
    if (mapped) return mapped;
    const message = err instanceof Error ? err.message : 'Unknown error';
    log('unhandled-error', { error: message });
    console.error(`[expenses] ❌ POST /api/expenses FAILED: ${message}`);
    return NextResponse.json({ error: 'حدث خطأ غير متوقع', requestId }, { status: 500 });
  }
}

// Helper: N() is just identity but clarifies intent for NVarChar literals
function N(s: string) { return s; }
