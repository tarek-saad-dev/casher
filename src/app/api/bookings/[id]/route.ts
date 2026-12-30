import { NextRequest, NextResponse } from "next/server";
import { compareAndSetStaffBookingStatus } from '@/lib/booking/staffBookingStatusCas';
import { getPool, sql } from "@/lib/db";
import { getSession } from "@/lib/session";
import { checkBarberAvailableForBooking, buildBookingIntervals, buildQueueIntervals } from "@/lib/queueEstimateEngine";
import { normalizeBookingTimes } from "@/lib/bookingDateTime";
import { requireActiveBranchContext, isActiveBranchContext } from "@/lib/branch/context";
import { bookingQueueNotFoundResponse } from "@/lib/branch/bookingQueueOwnership";
import { userCanManageOpsBranchRecord } from "@/lib/branch/opsWriteBranch";
import { resolveBookingOriginLabel } from "@/lib/booking/bookingOriginDisplay";
import { restoreDurationSql } from '@/lib/booking/restoreDurationSql';

const staleBookingStatus=()=>NextResponse.json({error:'حالة الحجز اتغيرت، رجاء تحديث الصفحة'}, {status:409});

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

// GET /api/bookings/[id]
export async function GET(_req: NextRequest, context: RouteContext) {
  try {
    const branch = await requireActiveBranchContext();
    if (!isActiveBranchContext(branch)) return branch;

    const { id } = await context.params;
    const db = await getPool();

    const bkRes = await db.request()
      .input("id", sql.Int, parseInt(id))
      .query(`
        SELECT
          b.BookingID, b.BookingCode, b.ClientID, b.AssignedEmpID,
          b.BookingDate, b.StartTime, b.EndTime, b.Status, b.Source,
          b.CreatedByUserID, u.UserName AS CreatedByUserName,
          b.Notes, b.QueueTicketID, b.CreatedAt, b.UpdatedAt, b.BranchID,
          c.[Name] AS ClientName, c.Mobile AS ClientMobile, e.EmpName,
          COALESCE(SUM(bs.DurationMinutes), 30) AS TotalDuration
        FROM [dbo].[Bookings] b
        LEFT JOIN [dbo].[TblClient] c ON c.ClientID = b.ClientID
        LEFT JOIN [dbo].[TblEmp]    e ON e.EmpID    = b.AssignedEmpID
        LEFT JOIN [dbo].[TblUser]   u ON u.UserID   = b.CreatedByUserID
        LEFT JOIN [dbo].[BookingServices] bs ON bs.BookingID = b.BookingID
        WHERE b.BookingID = @id
        GROUP BY
          b.BookingID, b.BookingCode, b.ClientID, b.AssignedEmpID,
          b.BookingDate, b.StartTime, b.EndTime, b.Status, b.Source,
          b.CreatedByUserID, u.UserName,
          b.Notes, b.QueueTicketID, b.CreatedAt, b.UpdatedAt, b.BranchID,
          c.[Name], c.Mobile, e.EmpName
      `);

    if (!bkRes.recordset.length)
      return NextResponse.json({ error: "حجز غير موجود" }, { status: 404 });

    const booking = bkRes.recordset[0];

    if (
      !(await userCanManageOpsBranchRecord({
        tenantId: branch.tenantId,
        userId: branch.userId,
        sessionBranchId: branch.branchId,
        recordBranchId: booking.BranchID,
      }))
    ) {
      return bookingQueueNotFoundResponse();
    }

    const svcRes = await db.request()
      .input("id", sql.Int, parseInt(id))
      .query(`
        SELECT bs.*, p.ProName, e.EmpName
        FROM [dbo].[BookingServices] bs
        LEFT JOIN [dbo].[TblPro] p ON p.ProID  = bs.ProID
        LEFT JOIN [dbo].[TblEmp] e ON e.EmpID  = bs.EmpID
        WHERE bs.BookingID = @id
      `);

    // Calculate total duration from services
    const services = svcRes.recordset;
    const totalDurationMinutes = services.reduce(
      (sum, s) => sum + (s.DurationMinutes || 30),
      0
    ) || 30;

    // Normalize booking times to Cairo timezone
    const normalizedTimes = normalizeBookingTimes(
      booking.BookingDate,
      booking.StartTime,
      booking.EndTime,
      totalDurationMinutes,
      booking.BookingID
    );

    const origin = resolveBookingOriginLabel({
      source: booking.Source,
      createdByUserId: booking.CreatedByUserID,
      createdByUserName: booking.CreatedByUserName,
    });

    // Response hint only for the hard-latched scoped mode; not an authorization.
    // OFF returns the identical response shape and performs no extra query.
    const {cutScopedClaimsRequested}=await import('@/lib/booking/claims/cutScopedClaimsPolicy');
    let scopedCanonicalArrival=false;
    if(branch.canOperate&&typeof branch.tenantId==='string'&&cutScopedClaimsRequested(branch.tenantId)&&[1,3].includes(Number(booking.BranchID))){
      const proof=await db.request().input('id',sql.Int,booking.BookingID).input('tenant',sql.UniqueIdentifier,branch.tenantId).query<{Owned:number}>(`SELECT CASE WHEN COUNT_BIG(*)=1 AND (SELECT COUNT_BIG(*) FROM dbo.Location WHERE LegacyBranchId IN(1,3) AND Status=N'active')=2 AND EXISTS(SELECT 1 FROM dbo.Location ml JOIN dbo.TblBranch mb ON mb.BranchID=ml.LegacyBranchId WHERE ml.LegacyBranchId=1 AND ml.TenantId=@tenant AND ml.Status=N'active' AND mb.IsActive=1 AND mb.BranchCode=N'GLEEM') AND EXISTS(SELECT 1 FROM dbo.Location ml JOIN dbo.TblBranch mb ON mb.BranchID=ml.LegacyBranchId WHERE ml.LegacyBranchId=3 AND ml.TenantId=@tenant AND ml.Status=N'active' AND mb.IsActive=1 AND mb.BranchCode=N'CAMP_CAESAR') THEN 1 ELSE 0 END Owned FROM dbo.Bookings b JOIN dbo.TblClient c ON c.ClientID=b.ClientID AND c.TenantId=@tenant JOIN dbo.TblEmp e ON e.EmpID=b.AssignedEmpID AND e.TenantId=@tenant AND e.isActive=1 JOIN dbo.Location l ON l.LegacyBranchId=b.BranchID AND l.TenantId=@tenant AND l.Status=N'active' WHERE b.BookingID=@id AND b.BranchID IN(1,3)`);
      scopedCanonicalArrival=proof.recordset.length===1&&proof.recordset[0].Owned===1;
    }
    // Build enriched booking object with normalized times
    const enrichedBooking = {
      ...booking,
      ...(scopedCanonicalArrival?{scopedCanonicalArrival:true}:{}),
      originKind: origin.kind,
      originLabel: origin.label,
      // Normalized Cairo datetime fields
      startDateTimeCairo: normalizedTimes.startDateTimeCairo,
      endDateTimeCairo: normalizedTimes.endDateTimeCairo,
      startTimeDisplay: normalizedTimes.startTimeDisplay,
      endTimeDisplay: normalizedTimes.endTimeDisplay,
      dateDisplay: normalizedTimes.dateDisplay,
      durationMinutes: normalizedTimes.durationMinutes,
      // Raw values for debugging
      _rawStartTime: normalizedTimes._rawStartTime,
      _rawEndTime: normalizedTimes._rawEndTime,
      _rawBookingDate: normalizedTimes._rawBookingDate,
    };

    return NextResponse.json({
      booking: enrichedBooking,
      services,
    });
  } catch (err) {
    console.error("[bookings GET id]", err);
    return NextResponse.json({ error: "فشل تحميل الحجز" }, { status: 500 });
  }
}

// PATCH /api/bookings/[id]
export async function PATCH(req: NextRequest, context: RouteContext) {
  try {
    const branch = await requireActiveBranchContext();
    if (!isActiveBranchContext(branch)) return branch;

    const { id } = await context.params;
    const session = await getSession();
    const userID  = session?.UserID ?? 0;
    const bookingId = parseInt(id);
    const body = await req.json();
    // Note: body.branchId, if present, is ignored — branch is always the active session branch.
    const { action, notes, cancelReason, rescheduleDate, rescheduleTime, empId } = body;

    console.log("[PATCH bookings] Received request:", { bookingId, action, body });

    const db = await getPool();

    const cur = await db.request()
      .input("id", sql.Int, bookingId)
      .query(`
        SELECT Status, BranchID, AssignedEmpID, BookingDate
        FROM [dbo].[Bookings]
        WHERE BookingID = @id
      `);
    if (!cur.recordset.length)
      return NextResponse.json({ error: "حجز غير موجود" }, { status: 404 });

    if (
      !(await userCanManageOpsBranchRecord({
        tenantId: branch.tenantId,
        userId: branch.userId,
        sessionBranchId: branch.branchId,
        recordBranchId: cur.recordset[0].BranchID,
      }))
    ) {
      return bookingQueueNotFoundResponse();
    }

    const {cutLegacyWriterFenced}=await import('@/lib/booking/claims/cutScopedClaimsPolicy');
    if(cutLegacyWriterFenced(branch.tenantId,Number(cur.recordset[0].BranchID))){
      if(action==='start_service'||action==='complete'){
        if(typeof branch.tenantId!=='string'||branch.userId!==userID||!branch.canOperate||!Number.isSafeInteger(bookingId)||String(bookingId)!==id)
          return NextResponse.json({ok:false,code:'SCOPED_BOOKING_LINKED_QUEUE_UNPROVEN'},{status:409});
        const {mutateScopedBookingLinkedQueueInTx}=await import('@/lib/booking/claims/scopedBookingLinkedQueue');
        const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
        try{
          const result=await mutateScopedBookingLinkedQueueInTx(tx,{bookingId,actor:{tenantId:branch.tenantId,branchId:Number(cur.recordset[0].BranchID),userId:userID},userId:userID,action});
          if(!result.handled){await tx.rollback();return NextResponse.json({ok:false,code:'SCOPED_BOOKING_LINKED_QUEUE_UNPROVEN'},{status:409});}
          await tx.commit();
          if(result.changed)try{const {AvailabilityMutationNotifier}=await import('@/lib/booking/AvailabilityMutationNotifier');await AvailabilityMutationNotifier.queueOccupancyChanged({employeeId:result.empId,businessDate:result.businessDate,branchId:result.branchId,reason:'scoped_linked_booking_'+action});}catch{/* after commit */}
          return NextResponse.json({ok:true,action,previousStatus:cur.recordset[0].Status,assignedEmpId:result.empId,bookingDate:result.businessDate,branchId:result.branchId});
        }catch{try{await tx.rollback();}catch{}return NextResponse.json({ok:false,code:'SCOPED_BOOKING_LINKED_QUEUE_UNPROVEN',error:'يلزم وجود تذكرة طابور مرتبطة بالحجز لإتمام الإجراء'},{status:409});}
      }
      if(action==='confirm'||action==='no_show'){
        if(typeof branch.tenantId!=='string'||branch.userId!==userID||!Number.isSafeInteger(bookingId)||String(bookingId)!==id)
          return NextResponse.json({ok:false,code:'SCOPED_STAFF_STATUS_UNPROVEN'},{status:409});
        const {mutateScopedStaffBookingStatusInTx}=await import('@/lib/booking/claims/scopedStaffBookingStatus');
        const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
        try{
          const result=await mutateScopedStaffBookingStatusInTx(tx,{bookingId,actor:{tenantId:branch.tenantId,branchId:Number(cur.recordset[0].BranchID),userId:userID},userId:userID,action});
          if(!result.handled){await tx.rollback();return NextResponse.json({ok:false,code:'SCOPED_STAFF_STATUS_UNPROVEN'},{status:409});}
          await tx.commit();
          if(action==='no_show'&&result.changed)try{
            const {AvailabilityMutationNotifier}=await import('@/lib/booking/AvailabilityMutationNotifier');
            await AvailabilityMutationNotifier.bookingOccupancyCancelled({employeeId:result.empId,businessDate:result.businessDate,branchId:result.branchId,reason:'scoped_staff_no_show'});
          }catch{/* after commit */}
          return NextResponse.json({ok:true,action,previousStatus:cur.recordset[0].Status,assignedEmpId:result.empId,bookingDate:result.businessDate,branchId:result.branchId});
        }catch{try{await tx.rollback();}catch{}return NextResponse.json({ok:false,code:'SCOPED_STAFF_STATUS_UNPROVEN'},{status:409});}
      }
      if(action==='reschedule'){
        try{
          if(typeof branch.tenantId!=='string'||branch.userId!==userID||!Number.isSafeInteger(bookingId)||String(bookingId)!==id)throw Error('SCOPED_STAFF_MOVE_UNPROVEN');
          const {businessDateTimeToEpochMs,isBusinessDateString,isHhmm,shiftBusinessDate}=await import('@/lib/booking/domain/BusinessDate');
          const {getCairoBusinessDate,getCairoCalendarDate}=await import('@/lib/businessDate');
          const clock=typeof rescheduleTime==='string'&&rescheduleTime.endsWith(':00')&&rescheduleTime.length===8?rescheduleTime.slice(0,5):rescheduleTime;
          if(!isBusinessDateString(rescheduleDate)||!isHhmm(clock)|| (empId!=null&&(!Number.isSafeInteger(empId)||empId<1)))throw Error('SCOPED_STAFF_MOVE_UNPROVEN');
          const actual=new Date(businessDateTimeToEpochMs({businessDate:rescheduleDate,clockTimeHhmm:clock,timeZone:'Africa/Cairo'}));
          const operationalDate=getCairoBusinessDate(actual);
          if(getCairoCalendarDate(actual)!==rescheduleDate||![operationalDate,shiftBusinessDate(operationalDate,1)].includes(rescheduleDate))throw Error('SCOPED_STAFF_MOVE_UNPROVEN');
          const {buildStaffActorContext,buildSchedulingPortHooksForActor}=await import('@/lib/bookingSchedulingComposition');
          const {rescheduleOpsBooking}=await import('@/apps/booking/public');
          const actor=await buildStaffActorContext(userID,branch.tenantId);
          const schedulingPortHooks=await buildSchedulingPortHooksForActor(actor);
          const recordBranch=Number(cur.recordset[0].BranchID);
          const moved=await rescheduleOpsBooking({bookingId,newStartAt:actual.toISOString(),operationalDate,source:'staff_patch_reschedule',userId:userID,targetEmpId:empId??undefined,targetBranchId:recordBranch,scopedAffectedActor:{tenantId:branch.tenantId,branchId:recordBranch,userId:userID},schedulingPortHooks});
          return NextResponse.json({ok:true,action,previousStatus:cur.recordset[0].Status,assignedEmpId:moved.newEmpId,bookingDate:rescheduleDate,branchId:recordBranch});
        }catch{return NextResponse.json({ok:false,code:'SCOPED_STAFF_MOVE_UNPROVEN'},{status:409});}
      }
      if(action==='cancel'){
        if(typeof branch.tenantId!=='string')return NextResponse.json({ok:false,code:'SCOPED_STAFF_CANCEL_UNPROVEN'},{status:409});
        const {cancelScopedStaffBookingInTx}=await import('@/lib/booking/claims/scopedStaffBookingCancel');
        const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
        try{
          const result=await cancelScopedStaffBookingInTx(tx,{bookingId,tenantId:branch.tenantId,branchId:Number(cur.recordset[0].BranchID),userId:userID,
            reason:typeof cancelReason==='string'&&cancelReason.trim()?cancelReason.trim().slice(0,200):'إلغاء بواسطة الموظف'});
          if(!result.handled){await tx.rollback();return NextResponse.json({ok:false,code:'SCOPED_STAFF_CANCEL_UNPROVEN'},{status:409});}
          await tx.commit();
          if(result.cancelled){
            try{const {AvailabilityMutationNotifier}=await import('@/lib/booking/AvailabilityMutationNotifier');await AvailabilityMutationNotifier.bookingOccupancyCancelled({employeeId:result.empId,businessDate:result.businessDate,branchId:result.branchId,reason:'scoped_staff_cancel'});}catch{/* after commit */}
            try{const {scheduleCancelWhatsAppAfterCommit}=await import('@/lib/booking/bookingEventWhatsApp');await scheduleCancelWhatsAppAfterCommit(bookingId);}catch{/* after commit */}
          }
          return NextResponse.json({ok:true,action,previousStatus:cur.recordset[0].Status,assignedEmpId:result.empId,bookingDate:result.businessDate,branchId:result.branchId});
        }catch{try{await tx.rollback();}catch{}return NextResponse.json({ok:false,code:'SCOPED_STAFF_CANCEL_UNPROVEN'},{status:409});}
      }
      if(action==='restore'){
        if(typeof branch.tenantId!=='string')return NextResponse.json({ok:false,code:'SCOPED_BOOKING_RESTORE_UNPROVEN'},{status:409});
        const {restoreScopedBookingInTx}=await import('@/lib/booking/claims/scopedBookingRestore');
        const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
        try{
          const result=await restoreScopedBookingInTx(tx,{bookingId,tenantId:branch.tenantId,branchId:Number(cur.recordset[0].BranchID)});
          if(!result.handled){await tx.rollback();return NextResponse.json({ok:false,code:'SCOPED_BOOKING_RESTORE_UNPROVEN'},{status:409});}
          await tx.commit();
          if(result.restored)try{
            const {AvailabilityMutationNotifier}=await import('@/lib/booking/AvailabilityMutationNotifier');
            await AvailabilityMutationNotifier.bookingOccupancyChanged({employeeId:result.empId,businessDate:result.businessDate,branchId:result.branchId,reason:'scoped_booking_restore'});
          }catch{/* best effort after commit */}
          return NextResponse.json({ok:true,action,previousStatus:cur.recordset[0].Status,assignedEmpId:result.empId,bookingDate:result.businessDate,branchId:result.branchId});
        }catch{try{await tx.rollback();}catch{}return NextResponse.json({ok:false,code:'SCOPED_BOOKING_RESTORE_UNPROVEN'},{status:409});}
      }
      return NextResponse.json({ok:false,code:'SCOPED_LEGACY_WRITER_FENCED',error:'استخدم مسار الحجز الأساسي الآمن لهذا الإجراء'}, {status:409});
    }
    const currentStatus = cur.recordset[0].Status;
    const priorEmpId =
      cur.recordset[0].AssignedEmpID != null
        ? Number(cur.recordset[0].AssignedEmpID)
        : null;
    const priorBookingDateRaw = cur.recordset[0].BookingDate;
    const priorBusinessDate =
      priorBookingDateRaw instanceof Date
        ? priorBookingDateRaw.toISOString().slice(0, 10)
        : priorBookingDateRaw
          ? String(priorBookingDateRaw).slice(0, 10)
          : null;

    switch (action) {
      case "confirm":
        if (!(await compareAndSetStaffBookingStatus({bookingId,branchId:Number(cur.recordset[0].BranchID),expectedStatus:String(currentStatus),nextStatus:'confirmed'}))) return staleBookingStatus();
        break;

      case "arrive":
        if (!(await compareAndSetStaffBookingStatus({bookingId,branchId:Number(cur.recordset[0].BranchID),expectedStatus:String(currentStatus),nextStatus:'arrived'}))) return staleBookingStatus();
        break;

      case "queue":
        if (!(await compareAndSetStaffBookingStatus({bookingId,branchId:Number(cur.recordset[0].BranchID),expectedStatus:String(currentStatus),nextStatus:'queued'}))) return staleBookingStatus();
        break;

      case "start_service":
        if (!(await compareAndSetStaffBookingStatus({bookingId,branchId:Number(cur.recordset[0].BranchID),expectedStatus:String(currentStatus),nextStatus:'in_service'}))) return staleBookingStatus();
        break;

      case "complete":
        if (!(await compareAndSetStaffBookingStatus({bookingId,branchId:Number(cur.recordset[0].BranchID),expectedStatus:String(currentStatus),nextStatus:'completed'}))) return staleBookingStatus();
        break;

      case "cancel": {
        const updated=await db.request()
          .input("id",     sql.Int,      bookingId)
          .input("expected",sql.NVarChar(24),String(currentStatus)).input("expectedBranch",sql.Int,Number(cur.recordset[0].BranchID))
          .input("reason", sql.NVarChar, cancelReason || null)
          .query(`
            UPDATE [dbo].[Bookings]
            SET Status='cancelled', CancelReason=@reason, CancelledAt=GETDATE(), UpdatedAt=GETDATE()
            WHERE BookingID=@id AND BranchID=@expectedBranch AND Status=@expected AND LOWER(Status) NOT IN(N'cancelled',N'canceled')
          `);
        if ((updated.rowsAffected[0]??0)!==1) return staleBookingStatus();
        // A cancelled booking must not leave a live ticket behind. Cancel the queue ticket this
        // booking created, but only while it is still waiting/called/arrived: a ticket already in
        // service or done belongs to the barber's own flow and is left alone.
        try {
          await db.request()
            .input("id", sql.Int, bookingId)
            .query(`
              IF COL_LENGTH('dbo.QueueTickets', 'CancelledAt') IS NOT NULL
                UPDATE qt
                SET Status = 'cancelled', CancelledAt = GETDATE()
                FROM [dbo].[QueueTickets] qt
                WHERE qt.BookingID = @id
                AND qt.Status IN ('waiting', 'called', 'arrived')
              ELSE
                UPDATE qt
                SET Status = 'cancelled'
                FROM [dbo].[QueueTickets] qt
                WHERE qt.BookingID = @id
                AND qt.Status IN ('waiting', 'called', 'arrived')
            `);
        } catch {
          /* best-effort; the booking itself is cancelled */
        }
        try {
          const { scheduleCancelWhatsAppAfterCommit } = await import(
            '@/lib/booking/bookingEventWhatsApp'
          );
          await scheduleCancelWhatsAppAfterCommit(bookingId);
        } catch {
          /* best-effort; cancel already committed */
        }
        break;
      }

      case "no_show":
        if (!(await compareAndSetStaffBookingStatus({bookingId,branchId:Number(cur.recordset[0].BranchID),expectedStatus:String(currentStatus),nextStatus:'no_show'}))) return staleBookingStatus();
        break;

      case "reschedule": {
        if (!rescheduleDate || !rescheduleTime)
          return NextResponse.json({ error: "يجب تحديد التاريخ والوقت الجديد" }, { status: 400 });
        const updated=await db.request()
          .input("id",     sql.Int,     bookingId)
          .input("expected",sql.NVarChar(24),String(currentStatus)).input("expectedBranch",sql.Int,Number(cur.recordset[0].BranchID))
          .input("bDate",  sql.Date,    rescheduleDate)
          .input("sTime",  sql.VarChar, rescheduleTime)
          .input("empId",  sql.Int,     empId || null)
          .query(`
            UPDATE [dbo].[Bookings]
            SET Status='rescheduled', BookingDate=@bDate, StartTime=@sTime,
                AssignedEmpID=ISNULL(@empId, AssignedEmpID), UpdatedAt=GETDATE()
            WHERE BookingID=@id AND BranchID=@expectedBranch AND Status=@expected AND LOWER(Status) NOT IN(N'cancelled',N'canceled')
          `);
        if ((updated.rowsAffected[0]??0)!==1) return staleBookingStatus();
        break;
      }

      case "restore": {
        try {
          // Only cancelled bookings can be restored
          if (currentStatus !== 'cancelled' && currentStatus !== 'canceled') {
            return NextResponse.json({ error: "لا يمكن إرجاع الحجز - الحالة الحالية غير ملغية" }, { status: 400 });
          }

          // Get full booking details for conflict check
          const bookingRes = await db.request()
            .input("id", sql.Int, bookingId)
            .query(`
              SELECT AssignedEmpID, BookingDate, StartTime, EndTime
              FROM [dbo].[Bookings]
              WHERE BookingID = @id
            `);
          
          const booking = bookingRes.recordset[0];
          if (!booking) {
            return NextResponse.json({ error: "حجز غير موجود" }, { status: 404 });
          }

          // Check for conflicts using the same logic as new bookings
          if (booking.AssignedEmpID && booking.BookingDate && booking.StartTime) {
            // Handle BookingDate as Date object or string
            let dateStr: string;
            if (booking.BookingDate instanceof Date) {
              dateStr = booking.BookingDate.toISOString().split('T')[0];
            } else if (typeof booking.BookingDate === 'string') {
              dateStr = booking.BookingDate.split('T')[0];
            } else {
              dateStr = String(booking.BookingDate);
            }
            
            // Handle StartTime - extract HH:MM
            let timeStr: string;
            if (booking.StartTime instanceof Date) {
              timeStr = booking.StartTime.toISOString().split('T')[1].slice(0, 5);
            } else if (typeof booking.StartTime === 'string') {
              timeStr = booking.StartTime.slice(0, 5);
            } else {
              timeStr = String(booking.StartTime);
            }
            
            const bookingStart = new Date(`${dateStr}T${timeStr}`);
            
            console.log("[restore] Parsed date:", dateStr, "time:", timeStr, "bookingStart:", bookingStart.toISOString());
            
            // Get service IDs for this booking
            const servicesRes = await db.request()
              .input("id", sql.Int, bookingId)
              .query(`SELECT ProID FROM [dbo].[BookingServices] WHERE BookingID = @id`);
            
            const serviceIds = servicesRes.recordset.map((s: { ProID: number }) => s.ProID).filter(Boolean);
            
            console.log("[restore] Checking availability for empId:", booking.AssignedEmpID, "date:", dateStr, "services:", serviceIds);
            
            // Check for actual booking conflicts only (skip working hours check)
            // The booking was already accepted before, so we only care if someone else took the slot
            let hasConflict = false;
            try {
              // Build intervals for existing bookings and queue on this date
              const now = new Date();
              const [bIntervals, qIntervals] = await Promise.all([
                buildBookingIntervals(db, booking.AssignedEmpID, dateStr, 30),
                buildQueueIntervals(db, booking.AssignedEmpID, dateStr, now, 30, undefined, {
                  filterStale: true, graceMinutes: 30, debugContext: "booking-restore"
                }),
              ]);
              
              // Calculate booking end time (need service duration)
              const durationSql = restoreDurationSql(serviceIds);
              const durationMinutes = durationSql
                ? (await db.request().query(durationSql)).recordset[0]?.totalDuration || 30
                : 30;
              const bookingEnd = new Date(bookingStart.getTime() + durationMinutes * 60000);
              
              console.log("[restore] Checking conflicts for:", bookingStart.toISOString(), "to", bookingEnd.toISOString());
              console.log("[restore] Booking intervals:", bIntervals.length, "Queue intervals:", qIntervals.length);
              
              // Check for any overlapping intervals (excluding this booking itself)
              const allIntervals = [...bIntervals, ...qIntervals];
              for (const iv of allIntervals) {
                // Skip if this is the same booking being restored
                if (iv.source === 'booking' && iv.id === bookingId) continue;
                
                // Check for overlap: [start, end) overlaps with [iv.start, iv.end)
                if (bookingStart < iv.end && bookingEnd > iv.start) {
                  console.log("[restore] Conflict found with", iv.source, "id:", iv.id);
                  hasConflict = true;
                  break;
                }
              }
            } catch (conflictErr) {
              console.error("[restore] Error checking conflicts:", conflictErr);
              // If conflict check fails, log it but don't block restore
              hasConflict = false;
            }
            
            if (hasConflict) {
              return NextResponse.json({ 
                error: "لا يمكن إرجاع الحجز لأن الموعد أصبح محجوزًا بالفعل.",
                conflict: true 
              }, { status: 409 });
            }
            
            console.log("[restore] No conflicts found, proceeding with restore");
          }

          // Restore booking to confirmed status
          const updateResult = await db.request()
            .input("id", sql.Int, bookingId)
            .query(`
              UPDATE [dbo].[Bookings]
              SET Status='confirmed', CancelReason=NULL, CancelledAt=NULL, UpdatedAt=GETDATE()
              WHERE BookingID=@id;
              SELECT @@ROWCOUNT as affectedRows;
            `);
          
          console.log("[restore] Update result:", updateResult.recordset);
          console.log("[restore] Booking restored successfully:", bookingId);
          break;
        } catch (restoreErr) {
          console.error("[restore] Error during restore:", restoreErr);
          throw restoreErr; // Re-throw to be caught by outer catch
        }
      }

      default:
        return NextResponse.json({ error: `إجراء غير معروف: ${action}` }, { status: 400 });
    }

    try {
      const { AvailabilityMutationNotifier } = await import(
        '@/lib/booking/AvailabilityMutationNotifier'
      );
      const occupancyActions = new Set([
        'cancel',
        'complete',
        'no_show',
        'reschedule',
        'restore',
      ]);
      if (occupancyActions.has(action) && priorEmpId && priorBusinessDate) {
        if (action === 'reschedule' && rescheduleDate) {
          await AvailabilityMutationNotifier.bookingOccupancyRescheduled({
            employeeId: empId != null ? Number(empId) : priorEmpId,
            oldEmployeeId: priorEmpId,
            oldBusinessDate: priorBusinessDate,
            newBusinessDate: String(rescheduleDate).slice(0, 10),
            oldBranchId: branch.branchId,
            newBranchId: branch.branchId,
            reason: 'legacy_bookings_patch_reschedule',
          });
        } else if (action === 'cancel') {
          await AvailabilityMutationNotifier.bookingOccupancyCancelled({
            employeeId: priorEmpId,
            businessDate: priorBusinessDate,
            branchId: branch.branchId,
            reason: 'legacy_bookings_patch_cancel',
          });
        } else {
          await AvailabilityMutationNotifier.bookingOccupancyChanged({
            employeeId: priorEmpId,
            businessDate: priorBusinessDate,
            branchId: branch.branchId,
            reason: `legacy_bookings_patch_${action}`,
          });
        }
      }
    } catch {
      /* best-effort */
    }

    return NextResponse.json({
      ok: true,
      action,
      previousStatus: currentStatus,
      assignedEmpId: priorEmpId,
      bookingDate: priorBusinessDate,
      branchId: branch.branchId,
    });
  } catch (err) {
    console.error("[bookings PATCH id] Error:", err);
    // Log detailed error for debugging
    if (err instanceof Error) {
      console.error("[bookings PATCH id] Error message:", err.message);
      console.error("[bookings PATCH id] Error stack:", err.stack);
    }
    return NextResponse.json({ error: "فشل تحديث الحجز" }, { status: 500 });
  }
}
