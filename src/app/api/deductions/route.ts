import { isFinancialReportClassificationEnabled } from '@/lib/accounting/financialReportFlags';
import { DEDUCTION_REPLAY_SQL } from '@/lib/treasury/deductionReplaySql';
import { deductionCommandHash, parseDeductionRequestKey } from '@/lib/treasury/deductionReplay';
import { NextRequest, NextResponse } from 'next/server';
import { liveCashMovePredicate } from '@/lib/treasury/liveCashMoveSql';
import { getPool, sql, allocateInvID } from '@/lib/db';
import { getSession } from '@/lib/session';
import { isActiveBranchContext, requireActiveBranchContext } from '@/lib/branch';
import {
  EmployeeLedgerDualWriteError,
  formatLedgerEntryDate,
  syncAdvanceLedgerForDeductionCashMove,
} from '@/lib/services/employeeLedgerDualWrite';
import { getCairoInvTimeDotStr } from '@/lib/businessDate';
import { branchErrorResponse, resolveBranchDayAndShiftForWrite, lockOperationalWrite } from '@/lib/branch/operationalGates';
import { ensureTenantFinanceCategory } from '@/platform/masterData/financeCategories';
import { tenantIdForBranchContext } from '@/platform/masterData/tenantScope';

// GET /api/deductions — List employee deductions with optional filters
export async function GET(req: NextRequest) {
  try {
    // PHASE1D: never trust browser branchId — always filter by the session's active branch
    const branch = await requireActiveBranchContext();
    if (!isActiveBranchContext(branch)) return branch;

    const db = await getPool();
    const url = new URL(req.url);
    const dateFrom = url.searchParams.get('dateFrom');
    const dateTo = url.searchParams.get('dateTo');
    const employeeId = url.searchParams.get('employeeId');
    const today = url.searchParams.get('today'); // "1" = today only
    const paymentMethodId = url.searchParams.get('paymentMethodId');

    let whereClause = `WHERE cm.invType = N'مصروفات' AND cm.inOut = N'out' AND ${liveCashMovePredicate('cm')} AND cat.CatName LIKE N'%سلف%' AND cm.BranchID = @branchId`;
    const request = db.request();
    request.input('branchId', sql.Int, branch.branchId);

    if (today === '1') {
      // Use the current open business day date for the active branch
      whereClause += ` AND cm.invDate = (SELECT TOP 1 NewDay FROM [dbo].[TblNewDay] WHERE Status = 1 AND BranchID = @branchId ORDER BY ID DESC)`;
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

    if (employeeId) {
      whereClause += ' AND EXISTS (SELECT 1 FROM dbo.TblExpCatEmpMap m WHERE m.ExpINID = cm.ExpINID AND m.EmpID = @employeeId AND m.TxnKind = N\'advance\')';
      request.input('employeeId', sql.Int, parseInt(employeeId));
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
        u.UserName,
        emp.EmpID,
        emp.EmpName,
        cm.EditHistory
      FROM [dbo].[TblCashMove] cm
      LEFT JOIN [dbo].[TblExpINCat] cat ON cm.ExpINID = cat.ExpINID
      LEFT JOIN [dbo].[TblPaymentMethods] pm ON cm.PaymentMethodID = pm.PaymentID
      LEFT JOIN [dbo].[TblShiftMove] sm ON cm.ShiftMoveID = sm.ID
      LEFT JOIN [dbo].[TblUser] u ON sm.UserID = u.UserID
      LEFT JOIN [dbo].[TblExpCatEmpMap] map ON cm.ExpINID = map.ExpINID AND map.TxnKind = N'advance'
      LEFT JOIN [dbo].[TblEmp] emp ON map.EmpID = emp.EmpID
        AND emp.TenantId IN (SELECT tloc.TenantId FROM dbo.Location tloc WHERE tloc.LegacyBranchId = @branchId)
      ${whereClause}
      ORDER BY cm.ID DESC
    `);

    return NextResponse.json(result.recordset);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/deductions] GET error:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// POST /api/deductions — Create a new deduction (employee loan + corresponding income)
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();

    // ──── Validation ────
    if (!body.employeeId || body.employeeId <= 0) {
      return NextResponse.json({ error: 'يجب اختيار الموظف' }, { status: 400 });
    }
    if (!body.amount || body.amount <= 0) {
      return NextResponse.json({ error: 'يجب إدخال مبلغ صحيح أكبر من صفر' }, { status: 400 });
    }
    if (!body.paymentMethodId) {
      return NextResponse.json({ error: 'يجب اختيار طريقة الدفع' }, { status: 400 });
    }

    // ──── Session enforcement ────
    const sessionUser = await getSession();
    if (!sessionUser) {
      return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 });
    }
    const userID = sessionUser.UserID;

    const captureTypedOffset = process.env.TREASURY_DEDUCTION_OFFSET_CAPTURE_ENABLED === 'true';
    if (captureTypedOffset && (!isFinancialReportClassificationEnabled() ||
      process.env.TREASURY_DEDUCTION_OFFSET_CLASSIFICATION_ENABLED !== 'true')) {
      return NextResponse.json({ error:'التقاط تسويات الخصم متوقف لحد ما يبقى قارئ الإثبات جاهز.',
        code:'DEDUCTION_CAPTURE_READER_DISABLED' }, { status:503 });
    }
    const db = await getPool();
    console.log(`[deductions] ──── SAVE DEDUCTION START ──── UserID=${userID}, EmployeeID=${body.employeeId}`);

    // ──── Enforce active branch business day + user shift (Phase 1C) ────
    const gated = await resolveBranchDayAndShiftForWrite(userID);
    if (!gated.ok) return gated.response;
    const { finalizeCurrentFinancialWrite } = await import('@/lib/branch/financialOwnershipPolicy');
    const owned = finalizeCurrentFinancialWrite('deduction.create', gated, body);
    if (!owned.ok) return owned.response;
    if (!gated.shift || owned.ownership.shiftMoveId == null) {
      console.error(`[deductions]   ❌ REJECTED: no active shift for UserID=${userID}`);
      return NextResponse.json({ error: 'لا يوجد وردية مفتوحة لهذا المستخدم — لا يمكن تسجيل خصم' }, { status: 400 });
    }
    const activeDay = { ID: owned.ownership.businessDayId!, NewDay: owned.ownership.businessDate! };
    const invDate = owned.ownership.businessDate!;
    const shiftMoveID = owned.ownership.shiftMoveId;
    console.log(`[deductions]   Active Day: ID=${activeDay.ID}, NewDay=${invDate}, Branch=${gated.branch.branchCode}`);
    console.log(`[deductions]   Active Shift: ID=${shiftMoveID}, UserID=${gated.shift.userId}`);

    {
      const { isEmployeeEligibleForBranchBookings } = await import(
        '@/lib/branch/bookingQueueOwnership'
      );
      const assigned = await isEmployeeEligibleForBranchBookings({
        empId: Number(body.employeeId),
        branchId: gated.branch.branchId,
        operationalDate: invDate,
        requireCanReceiveBookings: false,
      });
      if (!assigned) {
        return NextResponse.json(
          { error: `الموظف غير معيَّن على فرع ${gated.branch.branchCode}` },
          { status: 400 },
        );
      }
    }

    // ──── Get employee info and advance category ────
    const tenantId = await tenantIdForBranchContext(gated.branch);
    const empResult = await db.request()
      .input('employeeId', sql.Int, body.employeeId)
      .input('tenantId', sql.UniqueIdentifier, tenantId)
      .query(`
        SELECT e.EmpID, e.EmpName, 
               adv.ExpINID AS AdvanceExpINID, adv.CatName AS AdvanceCatName
        FROM dbo.TblEmp e
        OUTER APPLY (
          SELECT TOP 1 m.ExpINID, cat.CatName
          FROM dbo.TblExpCatEmpMap m
          JOIN dbo.TblExpINCat cat ON cat.ExpINID = m.ExpINID AND cat.TenantId = e.TenantId
          WHERE m.EmpID = e.EmpID AND m.TxnKind = N\'advance\' AND m.IsActive = 1
            AND cat.ExpINType = N'مصروفات'
          ORDER BY m.ModifiedDate DESC, m.ID DESC
        ) adv
        WHERE e.EmpID = @employeeId AND e.TenantId = @tenantId AND ISNULL(e.isActive, 1) = 1
      `);

    if (empResult.recordset.length === 0) {
      return NextResponse.json({ error: 'الموظف غير موجود أو غير نشط' }, { status: 400 });
    }

    const employee = empResult.recordset[0];
    if (!employee.AdvanceExpINID) {
      return NextResponse.json({ error: 'لم يتم العثور على تصنيف سلف للموظف' }, { status: 400 });
    }

    // ──── Get or create "معادلة" income category ────
    const settlementCatName = 'معادلة';
    // Preserve legacy setup; a typed request must not write even category metadata before replay resolution.
    const legacySettlementExpINID = captureTypedOffset ? null
      : await ensureTenantFinanceCategory(db, tenantId, settlementCatName, 'ايرادات');

    // ──── Prepare values ────
    const amount = Math.max(0, body.amount);
    const requestKey = captureTypedOffset ? parseDeductionRequestKey(req.headers.get('Idempotency-Key')) : null;
    const amountCents = Math.round(amount * 100);
    if (captureTypedOffset && (!requestKey || !Number.isSafeInteger(amountCents) || amountCents / 100 !== amount
      || amountCents <= 0 || amountCents > 9999999999)) {
      return NextResponse.json({ error: 'مرجع الطلب أو قيمة الخصم غير صالحة.' }, { status: 400 });
    }
    const commandHash = requestKey ? deductionCommandHash({
      branchId: gated.branch.branchId, businessDayId: gated.day.id, shiftId: shiftMoveID,
      date: invDate, employeeId: Number(employee.EmpID), amountCents,
      methodId: Number(body.paymentMethodId), notes: typeof body.notes === 'string' ? body.notes : '',
    }) : null;
    const invTime = getCairoInvTimeDotStr();
    const notesText = body.notes || `خصم من راتب ${employee.EmpName}`;

    // ──── Transaction ────
    const transaction = new sql.Transaction(db);
    await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    console.log(`[deductions]   Transaction started (SERIALIZABLE)`);

    try {
      await lockOperationalWrite(transaction, {
        branchId: gated.branch.branchId,
        businessDayId: gated.day.id,
        shiftSessionId: shiftMoveID,
        requireShift: true,
      });
      if (requestKey) {
        const previous = await new sql.Request(transaction)
          .input('tenantId', sql.UniqueIdentifier, tenantId)
          .input('requestKey', sql.UniqueIdentifier, requestKey)
          .query<{ CommandHash: string; BranchId: number; OutCashMoveId: number; ExpenseInvId: number; IncomeInvId: number; ReceiptDate: string; ReceiptTime: string }>(DEDUCTION_REPLAY_SQL);
        const found = previous.recordset[0];
        if (found) {
          if (found.BranchId !== gated.branch.branchId || found.CommandHash !== commandHash) {
            await transaction.rollback();
            return NextResponse.json({ error: 'مرجع الطلب مستخدم لتفاصيل خصم مختلفة.' }, { status: 409 });
          }
          await transaction.commit();
          return NextResponse.json({ deductionInvID: found.ExpenseInvId, deductionCashMoveId: found.OutCashMoveId,
            incomeInvID: found.IncomeInvId, employeeName: employee.EmpName, categoryName: employee.AdvanceCatName,
            amount, ledgerDualWrite: true, ledgerSync: null, replayed: true, receiptDate: found.ReceiptDate, receiptTime: found.ReceiptTime });
        }
      }
      // Allocate invID safely (no TABLOCKX)
      const settlementExpINID = legacySettlementExpINID
        ?? await ensureTenantFinanceCategory(transaction, tenantId, settlementCatName, 'ايرادات');

      const deductionInvID = await allocateInvID(transaction, 'TblCashMove', 'مصروفات', 5000);

      // Insert deduction (employee loan)
      const deductionReq = new sql.Request(transaction);
      deductionReq
        .input('invID',           sql.Int,              deductionInvID)
        .input('invType',         sql.NVarChar(20),     N('مصروفات'))
        .input('invDate',         sql.Date,             invDate)
        .input('invTime',         sql.NVarChar(50),     invTime)
        .input('ClientID',        sql.Int,              null)
        .input('ExpINID',         sql.Int,              employee.AdvanceExpINID)
        .input('GrandTolal',      sql.Decimal(10, 2),   amount)
        .input('inOut',           sql.NVarChar(5),      N('out'))
        .input('Notes',           sql.NVarChar(sql.MAX), notesText)
        .input('ShiftMoveID',     sql.Int,              shiftMoveID)
        .input('PaymentMethodID', sql.Int,              body.paymentMethodId)
        .input('BranchID',        sql.Int,              gated.branch.branchId)
        .input('BusinessDayID',   sql.Int,              gated.day.id);

      const deductionResult = await deductionReq.query(`
        INSERT INTO [dbo].[TblCashMove] (
          invID, invType, invDate, invTime, ClientID,
          ExpINID, GrandTolal, inOut, Notes, ShiftMoveID, PaymentMethodID, BranchID, BusinessDayID
        )
        OUTPUT INSERTED.ID
        VALUES (
          @invID, @invType, @invDate, @invTime, @ClientID,
          @ExpINID, @GrandTolal, @inOut, @Notes, @ShiftMoveID, @PaymentMethodID, @BranchID, @BusinessDayID
        )
      `);
      const deductionCashMoveId = deductionResult.recordset[0].ID as number;
      console.log(`[deductions]   ✅ Deduction inserted: invID=${deductionInvID}, cashMoveId=${deductionCashMoveId}, Employee=${employee.EmpName}, Amount=${amount}`);

      const ledgerResult = await syncAdvanceLedgerForDeductionCashMove(db, transaction, {
        empId: employee.EmpID,
        cashMoveId: deductionCashMoveId,
        entryDate: formatLedgerEntryDate(invDate),
        amount,
        createdByUserId: userID,
        notes: notesText,
      });

      // Allocate income invID safely (no TABLOCKX)
      const incomeInvID = await allocateInvID(transaction, 'TblCashMove', 'ايرادات', 5000);

      // Insert corresponding income (معادلة)
      const incomeReq = new sql.Request(transaction);
      incomeReq
        .input('invID',           sql.Int,              incomeInvID)
        .input('invType',         sql.NVarChar(20),     N('ايرادات'))
        .input('invDate',         sql.Date,             invDate)
        .input('invTime',         sql.NVarChar(50),     invTime)
        .input('ClientID',        sql.Int,              null)
        .input('ExpINID',         sql.Int,              settlementExpINID)
        .input('GrandTolal',      sql.Decimal(10, 2),   amount)
        .input('inOut',           sql.NVarChar(5),      N('in'))
        .input('Notes',           sql.NVarChar(sql.MAX), `معادلة خصم ${employee.EmpName}`)
        .input('ShiftMoveID',     sql.Int,              shiftMoveID)
        .input('PaymentMethodID', sql.Int,              body.paymentMethodId)
        .input('BranchID',        sql.Int,              gated.branch.branchId)
        .input('BusinessDayID',   sql.Int,              gated.day.id);

      const incomeResult = await incomeReq.query<{ ID: number; ReceiptDate: string; ReceiptTime: string }>(`
        INSERT INTO [dbo].[TblCashMove] (
          invID, invType, invDate, invTime, ClientID,
          ExpINID, GrandTolal, inOut, Notes, ShiftMoveID, PaymentMethodID, BranchID, BusinessDayID
        ) ${captureTypedOffset ? 'OUTPUT INSERTED.ID, CONVERT(char(10), INSERTED.invDate, 23) AS ReceiptDate, INSERTED.invTime AS ReceiptTime' : ''} VALUES (
          @invID, @invType, @invDate, @invTime, @ClientID,
          @ExpINID, @GrandTolal, @inOut, @Notes, @ShiftMoveID, @PaymentMethodID, @BranchID, @BusinessDayID
        )
      `);
      console.log(`[deductions]   ✅ Settlement income inserted: invID=${incomeInvID}, Amount=${amount}`);

      if (captureTypedOffset) {
        const receiptId = incomeResult.recordset[0]?.ID;
        if (!ledgerResult.ledgerDualWrite || !receiptId) throw new Error('Deduction linkage requires a recorded employee debit and receipt');
        await new sql.Request(transaction)
          .input('tenantId', sql.UniqueIdentifier, tenantId)
          .input('branchId', sql.Int, gated.branch.branchId)
          .input('outId', sql.Int, deductionCashMoveId)
          .input('inId', sql.Int, receiptId)
          .input('actorId', sql.Int, userID)
          .input('requestKey', sql.UniqueIdentifier, requestKey)
          .input('commandHash', sql.Char(64), commandHash)
          .query(`INSERT dbo.TreasuryDeductionOffsetLink(TenantId, BranchId, OutCashMoveId, InCashMoveId, DeductionLedgerEntryId, CreatedByUserId, RequestKey, CommandHash)
            SELECT @tenantId, @branchId, @outId, @inId, ledger.ID, @actorId, @requestKey, @commandHash
            FROM dbo.TblEmpLedgerEntry ledger
            WHERE ledger.CashMoveID=@outId AND ledger.BranchID=@branchId AND ledger.RefID=@outId
              AND ledger.RefType=N'TblCashMove' AND ledger.EntryReason=N'deduction' AND ledger.EntryDirection=N'debit' AND ledger.IsVoided=0;
            IF @@ROWCOUNT <> 1 THROW 51022, 'No unique canonical deduction debit to pin', 1;`);
      }
      await transaction.commit();
      console.log(`[deductions]   ✅ COMMITTED — deductionInvID=${deductionInvID}, incomeInvID=${incomeInvID}`);
      console.log(`[deductions] ──── SAVE DEDUCTION COMPLETE ────`);

      return NextResponse.json({
        deductionInvID,
        deductionCashMoveId,
        incomeInvID,
        employeeName: employee.EmpName,
        categoryName: employee.AdvanceCatName,
        amount,
        ledgerDualWrite: ledgerResult.ledgerDualWrite,
        ledgerSync: ledgerResult.outcome ?? null,
        ...(captureTypedOffset && incomeResult.recordset?.[0] ? {receiptDate:incomeResult.recordset[0].ReceiptDate,
          receiptTime:incomeResult.recordset[0].ReceiptTime} : {}),
      }, { status: 201 });
    } catch (err) {
      if (err instanceof EmployeeLedgerDualWriteError) {
        const rollbackReason = err.message;
        console.error(`[deductions]   ❌ ROLLING BACK — ledger error: ${rollbackReason}`);
        try { await transaction.rollback(); } catch (rbErr) {
          console.error(`[deductions]   Rollback also failed: ${rbErr instanceof Error ? rbErr.message : rbErr}`);
        }
        return NextResponse.json({ error: err.message }, { status: 503 });
      }
      const rollbackReason = err instanceof Error ? err.message : String(err);
      console.error(`[deductions]   ❌ ROLLING BACK — reason: ${rollbackReason}`);
      try { await transaction.rollback(); } catch (rbErr) {
        console.error(`[deductions]   Rollback also failed: ${rbErr instanceof Error ? rbErr.message : rbErr}`);
      }
      throw err;
    }
  } catch (err: unknown) {
    const mapped = branchErrorResponse(err);
    if (mapped) return mapped;
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error(`[deductions] ❌ POST /api/deductions FAILED: ${message}`);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// Helper: N() is just identity but clarifies intent for NVarChar literals
function N(s: string) { return s; }
