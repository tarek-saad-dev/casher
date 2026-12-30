import { NextRequest, NextResponse } from "next/server";
import { getPool, sql } from "@/lib/db";
import { getSession } from "@/lib/session";
import { resolveBranchDayAndShiftForWrite, lockOperationalWrite, branchErrorResponse } from "@/lib/branch/operationalGates";
import { finalizeCurrentFinancialWrite } from "@/lib/branch/financialOwnershipPolicy";
import {
  assertBookingOwnedByActiveBranch,
  bookingQueueNotFoundResponse,
} from "@/lib/branch/bookingQueueOwnership";
import { getCairoInvTimeDotStr } from "@/lib/businessDate";
import { convertBooking, isBookingSchedulingPortEnabled } from "@/apps/booking/public";
import {
  buildBookingSchedulingPorts,
  buildStaffActorContext,
} from "@/lib/bookingSchedulingComposition";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

// POST /api/bookings/[id]/convert — convert booking to invoice
export async function POST(req: NextRequest, context: RouteContext) {
  try {
    const { id } = await context.params;
    const session  = await getSession();
    const userID   = session?.UserID ?? 0;
    const bookingId = parseInt(id);
    const body = await req.json();
    const { paymentMethodId, notes: invNotes } = body;

    // Never trust browser branchId — resolve branch/open day/open shift from
    // gated session context. The converted invoice is always created in the
    // caller's active branch; the source booking must belong to that branch too.
    const gated = await resolveBranchDayAndShiftForWrite(userID);
    if (!gated.ok) return gated.response;
    const owned = finalizeCurrentFinancialWrite("booking.convert", gated, body);
    if (!owned.ok) return owned.response;
    const branchId = owned.ownership.branchId;
    const businessDayId = owned.ownership.businessDayId!;

    const {cutLegacyWriterFenced}=await import('@/lib/booking/claims/cutScopedClaimsPolicy');
    const scoped=cutLegacyWriterFenced(session?.TenantId??null,branchId);
    if(scoped&&!session?.TenantId)return NextResponse.json({ok:false,code:'SCOPED_STAFF_CONVERT_UNPROVEN'},{status:409});
    if (scoped||isBookingSchedulingPortEnabled()) {
      const actor = await buildStaffActorContext(userID, session?.TenantId);
      const deps = await buildBookingSchedulingPorts(actor);
      const converted = await convertBooking(deps, {
        bookingId,
        locationId: branchId,
        userId: userID,
        paymentMethodId: paymentMethodId ?? null,
        notes: invNotes ?? null,
        idempotencyKey: req.headers.get('Idempotency-Key') ?? undefined,
      });
      if (!converted.ok) {
        return NextResponse.json({ error: converted.error }, { status: converted.status });
      }
      return NextResponse.json({
        ok: true,
        invoiceId: converted.invoiceId,
        invoiceType: converted.invoiceType,
        idempotentReplay: converted.idempotentReplay,
      });
    }

    const db = await getPool();

    // Load booking
    const bkRes = await db.request()
      .input("id", sql.Int, bookingId)
      .query(`
        SELECT b.*
        FROM [dbo].[Bookings] b
        WHERE b.BookingID = @id
      `);
    if (!bkRes.recordset.length)
      return NextResponse.json({ error: "حجز غير موجود" }, { status: 404 });

    const booking = bkRes.recordset[0];

    if (!assertBookingOwnedByActiveBranch(branchId, booking.BranchID)) {
      return bookingQueueNotFoundResponse();
    }

    if (booking.ConvertedInvID)
      return NextResponse.json({ error: "تم تحويل هذا الحجز مسبقاً إلى فاتورة" }, { status: 409 });

    // Load services
    const svcRes = await db.request()
      .input("id", sql.Int, bookingId)
      .query(`SELECT * FROM [dbo].[BookingServices] WHERE BookingID = @id`);
    const services = svcRes.recordset;

    if (!services.length)
      return NextResponse.json({ error: "لا توجد خدمات لتحويلها" }, { status: 400 });

    // Business day + shift already enforced by resolveBranchDayAndShiftForWrite above.
    const invDate = owned.ownership.businessDate!;
    if (!gated.shift || owned.ownership.shiftMoveId == null)
      return NextResponse.json({ error: "لا يوجد وردية مفتوحة" }, { status: 400 });
    const shiftMoveID = owned.ownership.shiftMoveId;

    // Get next invID
    const invTypeConv = "خدمة";
    const nextInvRes = await db.request()
      .input("invType", sql.NVarChar, invTypeConv)
      .query(`
        SELECT ISNULL(MAX(invID), 0) + 1 AS NextInvID
        FROM [dbo].[TblinvServHead]
        WHERE invType = @invType
      `);
    const newInvID = nextInvRes.recordset[0].NextInvID;

    // Calculate total
    const total = services.reduce((sum: number, s: { Price: number; Qty: number }) => sum + (s.Price * s.Qty), 0);

    // --- Transaction ---
    const transaction = new sql.Transaction(db);
    await transaction.begin();
    try {
      await lockOperationalWrite(transaction, {
        branchId,
        businessDayId,
        shiftSessionId: shiftMoveID,
        requireShift: true,
      });
      // Serialize conversion against cancellation before creating any invoice rows.
      const bookingNow = await transaction.request().input('bookingId',sql.Int,bookingId).input('branch',sql.Int,branchId).query(`SELECT Status,ConvertedInvID,ConvertedInvType FROM dbo.Bookings WITH (UPDLOCK,HOLDLOCK) WHERE BookingID=@bookingId AND BranchID=@branch`);
      const current=bookingNow.recordset[0];
      if(bookingNow.recordset.length!==1 || !current || ['cancelled','no_show','completed'].includes(String(current.Status).toLowerCase()) || current.ConvertedInvID!=null || current.ConvertedInvType!=null){
        await transaction.rollback();
        return NextResponse.json({error:'الحجز غير قابل للتحويل إلى فاتورة'}, {status:409});
      }
      const tr = transaction.request();

      const invTime = getCairoInvTimeDotStr();

      // Insert TblinvServHead — matches exact column set from sales API
      await tr
        .input("invID",      sql.Int,           newInvID)
        .input("invType",    sql.NVarChar(20),   invTypeConv)
        .input("invDate",    sql.Date,            invDate)
        .input("invTime",    sql.NVarChar(50),    invTime)
        .input("clientId",   sql.Int,             booking.ClientID || null)
        .input("userID",     sql.Int,             userID)
        .input("totalQty",   sql.Decimal(10,2),   services.reduce((s: number, sv: { Qty: number }) => s + sv.Qty, 0))
        .input("subTotal",   sql.Decimal(10,2),   total)
        .input("grandTotal", sql.Decimal(10,2),   total)
        .input("shift",      sql.Int,             shiftMoveID)
        .input("pmID",       sql.Int,             paymentMethodId || null)
        .input("notes",      sql.NVarChar(100),   (invNotes || 'حجز').substring(0, 100))
        .input("invNotes",   sql.NVarChar(50),    (invNotes || 'حجز').substring(0, 50))
        .input("branchId",   sql.Int,             branchId)
        .input("businessDayId", sql.Int,          businessDayId)
        .query(`
          INSERT INTO [dbo].[TblinvServHead] (
            invID, invType, invDate, invTime, ClientID, UserID,
            TotalQty, SubTotal, Dis, DisVal, Tax, TaxVal, GrandTotal,
            invNotes, TotalBonus, ShiftMoveID,
            ReservDate, ReservTime, Notes,
            PayCash, PayVisa, isActive, Notes2, Payment, PayDue, PaymentMethodID,
            BranchID, BusinessDayID
          ) VALUES (
            @invID, @invType, @invDate, @invTime, @clientId, @userID,
            @totalQty, @subTotal, 0, 0, 0, 0, @grandTotal,
            @invNotes, 0, @shift,
            NULL, NULL, @notes,
            0, 0, 'no', '', @grandTotal, 0, @pmID,
            @branchId, @businessDayId
          )
        `);

      // Insert TblinvServDetail
      for (const svc of services) {
        const svcTr = transaction.request();
        const sPrice = svc.Price || 0;
        const qty    = svc.Qty   || 1;
        await svcTr
          .input("invID",           sql.Int,           newInvID)
          .input("invType",         sql.NVarChar(20),  invTypeConv)
          .input("empId",           sql.Int,            svc.EmpID || booking.AssignedEmpID || null)
          .input("proId",           sql.Int,            svc.ProID || null)
          .input("qty",             sql.Decimal(8,2),   qty)
          .input("price",           sql.Decimal(10,2),  sPrice)
          .input("value",           sql.Decimal(10,2),  sPrice * qty)
          .input("priceAfterDis",   sql.Decimal(10,2),  sPrice)
          .input("rDate",           sql.Date,            booking.BookingDate)
          .query(`
            INSERT INTO [dbo].[TblinvServDetail] (
              invID, invType, EmpID, ProID,
              Dis, DisVal, SPrice, SValue, SPriceAfterDis,
              PPrice, PValue, Qty, ProType, Notes, Bonus, ReservDate
            ) VALUES (
              @invID, @invType, @empId, @proId,
              0, 0, @price, @value, @priceAfterDis,
              0, 0, @qty, NULL, '', 0, @rDate
            )
          `);
      }

      // Mark booking as completed + store converted invID
      const updTr = transaction.request();
      await updTr
        .input("id",          sql.Int,      bookingId)
        .input("convInvID",   sql.Int,      newInvID)
        .input("convInvType", sql.NVarChar, invTypeConv)
        .query(`
          UPDATE [dbo].[Bookings]
          SET Status='completed', ConvertedInvID=@convInvID,
              ConvertedInvType=@convInvType, UpdatedAt=GETDATE()
          WHERE BookingID=@id
        `);

      await transaction.commit();
    } catch (txErr) {
      await transaction.rollback();
      throw txErr;
    }

    return NextResponse.json({ ok: true, invoiceId: newInvID, invoiceType: invTypeConv });
  } catch (err) {
    const mapped = branchErrorResponse(err);
    if (mapped) return mapped;
    console.error("[bookings convert POST]", err);
    return NextResponse.json({ error: "فشل تحويل الحجز إلى فاتورة" }, { status: 500 });
  }
}
