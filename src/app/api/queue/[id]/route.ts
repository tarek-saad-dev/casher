import { NextRequest, NextResponse } from "next/server";
import { getPool, sql } from "@/lib/db";
import { getSession } from "@/lib/session";
import {
  requireActiveBranchContext,
  requireBranchOperationAccess,
  isActiveBranchContext,
} from "@/lib/branch/context";
import { bookingQueueNotFoundResponse } from "@/lib/branch/bookingQueueOwnership";
import { userCanManageOpsBranchRecord } from "@/lib/branch/opsWriteBranch";
import { detectQueueTicketsSchema } from "@/lib/queueSchema";
import { resolveQueueHistoryActorColumn } from "@/lib/queue/queueTicketHistoryActor";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

const STATUS_TRANSITIONS: Record<string, string[]> = {
  waiting:    ["called", "in_service", "cancelled", "no_show"],
  called:     ["arrived", "in_service", "skipped", "cancelled"],
  arrived:    ["in_service", "cancelled"],
  in_service: ["done", "cancelled"],
  skipped:    ["waiting", "called", "cancelled"],
  done:       [],
  cancelled:  [],
  no_show:    [],
};

const ACTION_MAP: Record<string, string> = {
  called:     "called",
  arrived:    "arrived",
  in_service: "start_service",
  done:       "done",
  skipped:    "skipped",
  cancelled:  "cancelled",
  no_show:    "no_show",
  waiting:    "reschedule",
};

// GET /api/queue/[id]
export async function GET(_req: NextRequest, context: RouteContext) {
  try {
    const branch = await requireActiveBranchContext();
    if (!isActiveBranchContext(branch)) return branch;

    const { id } = await context.params;
    const db = await getPool();
    const result = await db.request()
      .input("id", sql.Int, parseInt(id))
      .query(`
        SELECT qt.*, c.[Name] AS ClientName, c.Mobile AS ClientMobile, e.EmpName
        FROM [dbo].[QueueTickets] qt
        LEFT JOIN [dbo].[TblClient] c ON c.ClientID = qt.ClientID
        LEFT JOIN [dbo].[TblEmp]    e ON e.EmpID    = qt.EmpID
        WHERE qt.QueueTicketID = @id
      `);
    if (!result.recordset.length)
      return NextResponse.json({ error: "تذكرة غير موجودة" }, { status: 404 });

    const schema = await detectQueueTicketsSchema();
    if (schema.hasBranchID) {
      const canManage = await userCanManageOpsBranchRecord({
        tenantId: branch.tenantId,
        userId: branch.userId,
        sessionBranchId: branch.branchId,
        recordBranchId: result.recordset[0].BranchID,
      });
      if (!canManage) {
        return bookingQueueNotFoundResponse();
      }
    }

    const actorColumn = await resolveQueueHistoryActorColumn(db);
    const histRes = await db.request()
      .input("id", sql.Int, parseInt(id))
      .query(`
        SELECT h.*, u.UserName
        FROM [dbo].[QueueTicketHistory] h
        LEFT JOIN [dbo].[TblUser] u ON u.UserID = h.[${actorColumn}]
        WHERE h.QueueTicketID = @id
        ORDER BY h.ActionAt DESC
      `);

    return NextResponse.json({
      ticket: result.recordset[0],
      history: histRes.recordset,
    });
  } catch (err) {
    console.error("[queue GET id]", err);
    return NextResponse.json({ error: "فشل تحميل التذكرة" }, { status: 500 });
  }
}

// PATCH /api/queue/[id]
export async function PATCH(req: NextRequest, context: RouteContext) {
  try {
    const branch = await requireBranchOperationAccess();
    if (!isActiveBranchContext(branch)) return branch;

    const { id } = await context.params;
    const session = await getSession();
    const userID = session?.UserID ?? 0;
    const ticketId = parseInt(id);
    const body = await req.json();
    const { action, notes, transferEmpId, incrementPrintCount } = body;

    const db = await getPool();
    const schema = await detectQueueTicketsSchema();

    if (schema.hasBranchID) {
      const ownerCheck = await db.request()
        .input("id", sql.Int, ticketId)
        .query(`SELECT BranchID FROM [dbo].[QueueTickets] WHERE QueueTicketID = @id`);
      if (!ownerCheck.recordset.length) {
        return bookingQueueNotFoundResponse();
      }
      if (
        !(await userCanManageOpsBranchRecord({
          tenantId: branch.tenantId,
          userId: branch.userId,
          sessionBranchId: branch.branchId,
          recordBranchId: ownerCheck.recordset[0].BranchID,
        }))
      ) {
        return bookingQueueNotFoundResponse();
      }
    }

    // Handle print count increment (non-status action)
    if (incrementPrintCount) {
      await db.request()
        .input("id", sql.Int, ticketId)
        .query(`
          IF COL_LENGTH('dbo.QueueTickets', 'PrintCount') IS NOT NULL
            UPDATE dbo.QueueTickets
            SET PrintCount = ISNULL(PrintCount, 0) + 1,
                PrintedAt = GETDATE()
            WHERE QueueTicketID = @id
        `)
        .catch(() => {});
      return NextResponse.json({ ok: true });
    }

    // Hard-OFF is source-latched. Scoped cases never fall through to independent pool writes.
    const {cutScopedClaimsModeConfigured,cutLegacyWriterFenced}=await import('@/lib/booking/claims/cutScopedClaimsPolicy');
    if(cutScopedClaimsModeConfigured()){
      if(action==='cancelled'&&cutLegacyWriterFenced(branch.tenantId,branch.branchId)){
        const {cancelQueueTicketCore}=await import('@/lib/queueCancelCore');
        try{await cancelQueueTicketCore({ticketId,sessionBranchId:branch.branchId,userId:userID,cancelBooking:true,reason:typeof notes==='string'?notes:undefined});return NextResponse.json({ok:true,newStatus:'cancelled'});}
        catch{return NextResponse.json({ok:false,error:'SCOPED_QUEUE_UNPROVEN'},{status:409});}
      }
      const {mutateScopedQueueInTx}=await import('@/lib/booking/claims/scopedQueueLifecycle');
      const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      try{
        const result=await mutateScopedQueueInTx(tx,{ticketId,branchId:branch.branchId,tenantId:branch.tenantId,userId:userID,action,
          transferEmpId:transferEmpId!=null?Number(transferEmpId):undefined,notes:typeof notes==='string'?notes:null});
        if(result.handled){
          await tx.commit();
          if(result.changed)try{
            const {AvailabilityMutationNotifier}=await import('@/lib/booking/AvailabilityMutationNotifier');
            for(const employeeId of new Set([result.empId,result.previousEmpId]))await AvailabilityMutationNotifier.queueOccupancyChanged({employeeId,businessDate:result.businessDate,branchId:result.branchId,reason:'scoped_queue_'+action});
          }catch{/* best effort after commit */}
          return NextResponse.json({ok:true,newStatus:result.newStatus});
        }
        await tx.rollback();
      }catch{try{await tx.rollback();}catch{}return NextResponse.json({ok:false,error:'SCOPED_QUEUE_UNPROVEN'},{status:409});}
    }

    // Load current ticket
    const cur = await db.request()
      .input("id", sql.Int, ticketId)
      .query(`SELECT Status, EmpID FROM [dbo].[QueueTickets] WHERE QueueTicketID = @id`);
    if (!cur.recordset.length)
      return NextResponse.json({ error: "تذكرة غير موجودة" }, { status: 404 });

    const currentStatus = cur.recordset[0].Status;
    const historyActorColumn = await resolveQueueHistoryActorColumn(db);

    // Handle transfer separately
    if (action === "transfer") {
      if (!transferEmpId)
        return NextResponse.json({ error: "يجب تحديد الحلاق المستقبل" }, { status: 400 });

      await db.request()
        .input("empId",    sql.Int,      transferEmpId)
        .input("ticketId", sql.Int,      ticketId)
        .query(`UPDATE [dbo].[QueueTickets] SET EmpID = @empId, UpdatedAt = GETDATE() WHERE QueueTicketID = @ticketId`);

      await db.request()
        .input("ticketId",  sql.Int,      ticketId)
        .input("oldStatus", sql.NVarChar, currentStatus)
        .input("newStatus", sql.NVarChar, currentStatus)
        .input("action",    sql.NVarChar, "transfer")
        .input("userID",    sql.Int,      userID)
        .input("notes",     sql.NVarChar, notes || null)
        .query(`
          INSERT INTO [dbo].[QueueTicketHistory]
            (QueueTicketID, OldStatus, NewStatus, ActionType, [${historyActorColumn}], Notes)
          VALUES (@ticketId, @oldStatus, @newStatus, @action, @userID, @notes)
        `);

      const oldEmpId = Number(cur.recordset[0].EmpID);
      const ticketDateRes = await db.request()
        .input("id", sql.Int, ticketId)
        .query(`SELECT CONVERT(VARCHAR(10), QueueDate, 120) AS QueueDate, BranchID FROM [dbo].[QueueTickets] WHERE QueueTicketID = @id`)
        .catch(() => ({ recordset: [] as Array<{ QueueDate?: string; BranchID?: number }> }));
      const qd = String(ticketDateRes.recordset[0]?.QueueDate ?? '').slice(0, 10);
      const bid = Number(ticketDateRes.recordset[0]?.BranchID ?? 0);
      if (qd) {
        void import('@/lib/booking/cache/hotCacheInvalidateBestEffort')
          .then(async (m) => {
            if (oldEmpId > 0) {
              await m.notifyHotQueueChanged({
                employeeId: oldEmpId,
                businessDate: qd,
                branchId: bid || null,
                reason: 'queue_transfer_from',
              });
            }
            await m.notifyHotQueueChanged({
              employeeId: transferEmpId,
              businessDate: qd,
              branchId: bid || null,
              reason: 'queue_transfer_to',
            });
          })
          .catch(() => undefined);
      }

      return NextResponse.json({ ok: true });
    }

    const newStatus = action;
    const allowed = STATUS_TRANSITIONS[currentStatus] ?? [];
    if (!allowed.includes(newStatus))
      return NextResponse.json({
        error: `لا يمكن تغيير الحالة من "${currentStatus}" إلى "${newStatus}"`,
      }, { status: 400 });

    const now = "GETDATE()";
    const timeFields: Record<string, string> = {
      called:     "CalledAt",
      arrived:    "ArrivedAt",
      in_service: "ServiceStartedAt",
      done:       "ServiceEndedAt",
      cancelled:  "CancelledAt",
    };
    const timeCol = timeFields[newStatus];
    const timeUpdate = timeCol ? `, ${timeCol} = ${now}` : "";

    // Check if LastStatusChangedAt column exists
    const hasLastChanged = await db.request().query(`
      SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_NAME = 'QueueTickets' AND COLUMN_NAME = 'LastStatusChangedAt'
    `).then(r => r.recordset.length > 0).catch(() => false);
    const lastChangedUpdate = hasLastChanged ? ', LastStatusChangedAt = GETDATE()' : '';

    await db.request()
      .input("status",   sql.NVarChar, newStatus)
      .input("notes",    sql.NVarChar, notes || null)
      .input("ticketId", sql.Int,      ticketId)
      .query(`
        UPDATE [dbo].[QueueTickets]
        SET Status = @status, Notes = ISNULL(@notes, Notes)${timeUpdate}${lastChangedUpdate}
        WHERE QueueTicketID = @ticketId
      `);

    await db.request()
      .input("ticketId",  sql.Int,      ticketId)
      .input("oldStatus", sql.NVarChar, currentStatus)
      .input("newStatus", sql.NVarChar, newStatus)
      .input("action",    sql.NVarChar, ACTION_MAP[newStatus] || newStatus)
      .input("userID",    sql.Int,      userID)
      .input("notes",     sql.NVarChar, notes || null)
      .query(`
        INSERT INTO [dbo].[QueueTicketHistory]
          (QueueTicketID, OldStatus, NewStatus, ActionType, [${historyActorColumn}], Notes)
        VALUES (@ticketId, @oldStatus, @newStatus, @action, @userID, @notes)
      `);

    // Also write to QueueTicketStatusHistory (new lifecycle table)
    await db.request()
      .input("ticketId2",  sql.Int,      ticketId)
      .input("oldStatus2", sql.NVarChar, currentStatus)
      .input("newStatus2", sql.NVarChar, newStatus)
      .input("userID2",    sql.Int,      userID)
      .input("notes2",     sql.NVarChar, notes || null)
      .query(`
        IF OBJECT_ID('dbo.QueueTicketStatusHistory', 'U') IS NOT NULL
          INSERT INTO [dbo].[QueueTicketStatusHistory]
            (QueueTicketID, OldStatus, NewStatus, ChangedByUserID, Source, Notes)
          VALUES (@ticketId2, @oldStatus2, @newStatus2, @userID2, 'operator', @notes2)
      `)
      .catch((e: unknown) => console.error('[queue PATCH] status history write failed:', e));

    // Sync Booking.Status when the linked booking-queue ticket advances
    const BOOKING_STATUS_MAP: Partial<Record<string, string>> = {
      in_service: 'in_service',
      done:       'completed',
      cancelled:  'cancelled',
    };
    const targetBookingStatus = BOOKING_STATUS_MAP[newStatus];
    if (targetBookingStatus) {
      const ticketBooking = await db.request()
        .input("id", sql.Int, ticketId)
        .query(`SELECT BookingID FROM [dbo].[QueueTickets] WHERE QueueTicketID = @id`);
      const bookingId = ticketBooking.recordset[0]?.BookingID;
      if (bookingId) {
        await db.request()
          .input("bid",    sql.Int,      bookingId)
          .input("status", sql.NVarChar, targetBookingStatus)
          .query(`
            UPDATE [dbo].[Bookings]
            SET Status = @status, UpdatedAt = GETDATE()
            WHERE BookingID = @bid
              AND Status NOT IN ('completed','cancelled')
          `)
          .catch(e => console.error('[queue PATCH] booking sync failed:', e));
      }
    }

    // Occupancy-affecting status changes (leave / finish / cancel)
    if (newStatus === 'cancelled' || newStatus === 'done' || newStatus === 'in_service') {
      const meta = await db.request()
        .input("id", sql.Int, ticketId)
        .query(`
          SELECT EmpID, BranchID, CONVERT(VARCHAR(10), QueueDate, 120) AS QueueDate
          FROM [dbo].[QueueTickets] WHERE QueueTicketID = @id
        `)
        .catch(() => ({ recordset: [] as Array<{ EmpID?: number; BranchID?: number; QueueDate?: string }> }));
      const emp = Number(meta.recordset[0]?.EmpID ?? cur.recordset[0]?.EmpID ?? 0);
      const qd = String(meta.recordset[0]?.QueueDate ?? '').slice(0, 10);
      const bid = Number(meta.recordset[0]?.BranchID ?? 0);
      if (emp > 0 && qd) {
        void import('@/lib/booking/cache/hotCacheInvalidateBestEffort')
          .then((m) =>
            m.notifyHotQueueChanged({
              employeeId: emp,
              businessDate: qd,
              branchId: bid || null,
              reason: `queue_status_${newStatus}`,
            }),
          )
          .catch(() => undefined);
      }
    }

    return NextResponse.json({ ok: true, newStatus });
  } catch (err) {
    console.error("[queue PATCH id]", err);
    return NextResponse.json({ error: "فشل تحديث الحالة" }, { status: 500 });
  }
}
