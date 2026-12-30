import 'server-only';
import { getPool, sql } from '@/lib/db';
import type { QueuePortHooks } from '@/apps/queue/internal/queuePortAdapter';
import {
  bridgeQueuePublishCancelledEvent,
  type QueuePortBridgeContext,
} from '@/lib/queue/queuePortLegacyBridge';

export interface CancelQueueTicketInput {
  ticketId: number;
  reason?: string;
  cancelBooking?: boolean;
  userId?: number;
  sessionBranchId: number;
  queuePortHooks?: QueuePortHooks;
  useExtractedEventDelivery?: boolean;
}

export interface CancelQueueTicketResult {
  ok: true;
  message: string;
  queueTicketId: number;
  ticketCode: string;
  status: string;
  bookingCancelled: boolean;
}

export class CancelQueueTicketError extends Error {
  status: number;
  payload: Record<string, unknown>;

  constructor(status: number, message: string, payload: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.payload = payload;
  }
}

/** Scoped terminal cancellation is a single caller-owned transaction, unlike legacy best-effort related booking cancellation. */
async function cancelScopedQueueTicketIfApplicable(db:Awaited<ReturnType<typeof getPool>>,input:CancelQueueTicketInput):Promise<CancelQueueTicketResult|null>{
  const {cutScopedClaimsModeConfigured,resolveCutScopedClaimModeInTx,assertExactScopedBookingClaimsInTx}=await import('@/lib/booking/claims/cutScopedClaimsPolicy');
  if(!cutScopedClaimsModeConfigured())return null;
  const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  const denied=()=>new CancelQueueTicketError(409,'SCOPED_QUEUE_UNPROVEN');
  try{
    const q=await tx.request().input('id',sql.Int,input.ticketId).query<{
      TicketCode:string;Status:string;BookingID:number|null;EmpID:number;ClientID:number|null;BranchID:number;
      QueueDate:Date;EstimatedStartTime:Date;DurationMinutes:number;
    }>(`SELECT TicketCode,Status,BookingID,EmpID,ClientID,BranchID,QueueDate,EstimatedStartTime,DurationMinutes
        FROM dbo.QueueTickets WITH(UPDLOCK,HOLDLOCK) WHERE QueueTicketID=@id`);
    const row=q.recordset[0];if(q.recordset.length!==1||!row)throw denied();
    if(await resolveCutScopedClaimModeInTx(tx,{tenantId:null,branchId:row.BranchID,empId:row.EmpID})!=='cut_enforce'){
      await tx.rollback();return null;
    }
    if(row.BranchID!==input.sessionBranchId)throw denied();
    const status=String(row.Status).toLowerCase();
    if(['cancelled','done','completed','skipped','no_show'].includes(status)){
      await tx.rollback();return {ok:true,message:'الدور في حالة نهائية بالفعل',queueTicketId:input.ticketId,ticketCode:row.TicketCode,status:row.Status,bookingCancelled:false};
    }
    if(!['waiting','called','arrived'].includes(status)||!Number.isSafeInteger(row.DurationMinutes)||row.DurationMinutes<=0||
      !row.EstimatedStartTime||!Number.isFinite(new Date(row.EstimatedStartTime).getTime()))throw denied();
    let bookingCancelled=false;
    if(row.BookingID!=null){
      // Linked cancellation without booking cancellation needs a separately reviewed restore-to-booking lifecycle.
      if(!input.cancelBooking)throw denied();
      const b=await tx.request().input('id',sql.Int,row.BookingID).query<{
        BranchID:number;AssignedEmpID:number;ClientID:number;Status:string;ConvertedInvID:number|null;ConvertedInvType:string|null;
        AbsoluteStartUtc:Date;AbsoluteEndUtc:Date;TenantId:string;
      }>(`SELECT b.BranchID,b.AssignedEmpID,b.ClientID,b.Status,b.ConvertedInvID,b.ConvertedInvType,b.AbsoluteStartUtc,b.AbsoluteEndUtc,c.TenantId
      FROM dbo.Bookings b WITH(UPDLOCK,HOLDLOCK) JOIN dbo.TblClient c WITH(HOLDLOCK) ON c.ClientID=b.ClientID WHERE b.BookingID=@id`);
      const x=b.recordset[0];
      if(b.recordset.length!==1||!x||x.BranchID!==row.BranchID||x.AssignedEmpID!==row.EmpID||x.ClientID!==row.ClientID||
        x.ConvertedInvID!==null||x.ConvertedInvType!==null||!x.AbsoluteStartUtc||!x.AbsoluteEndUtc||
        !['pending','confirmed','rescheduled','arrived','queued'].includes(String(x.Status).toLowerCase()))throw denied();
      const binding={tenantId:x.TenantId,branchId:x.BranchID,empId:x.AssignedEmpID};
      if(await resolveCutScopedClaimModeInTx(tx,binding)!=='cut_enforce')throw denied();
      await assertExactScopedBookingClaimsInTx(tx,{...binding,bookingId:row.BookingID,startAt:new Date(x.AbsoluteStartUtc),endAt:new Date(x.AbsoluteEndUtc)});
      const {bindBookingSlotClaimTx}=await import('@/lib/booking/claims/BookingSlotClaimSqlStore');
      const claims=bindBookingSlotClaimTx(tx),n=(await claims.listByBookingId(row.BookingID)).length;
      const upd=await tx.request().input('id',sql.Int,row.BookingID).input('status',sql.NVarChar(30),x.Status)
        .input('reason',sql.NVarChar(500),input.reason?('Queue cancelled: '+input.reason).slice(0,500):'Queue ticket cancelled')
        .query(`UPDATE dbo.Bookings SET Status=N'cancelled',CancelledAt=GETDATE(),CancelReason=@reason,UpdatedAt=GETDATE()
         WHERE BookingID=@id AND Status=@status AND ConvertedInvID IS NULL AND ConvertedInvType IS NULL;SELECT @@ROWCOUNT n;`);
      if(Number(upd.recordset[0]?.n)!==1||await claims.deleteByBookingId(row.BookingID)!==n)throw denied();
      bookingCancelled=true;
    }
    const upd=await tx.request().input('id',sql.Int,input.ticketId).input('status',sql.NVarChar(30),row.Status)
      .query("UPDATE dbo.QueueTickets SET Status=N'cancelled',CancelledAt=GETDATE() WHERE QueueTicketID=@id AND Status=@status;SELECT @@ROWCOUNT n;");
    if(Number(upd.recordset[0]?.n)!==1)throw denied();
    if(input.useExtractedEventDelivery)await bridgeQueuePublishCancelledEvent({queuePortHooks:input.queuePortHooks},tx,{queueTicketId:input.ticketId,ticketCode:row.TicketCode});
    await tx.commit();
    try{const {AvailabilityMutationNotifier}=await import('@/lib/booking/AvailabilityMutationNotifier');const day=new Date(row.QueueDate).toISOString().slice(0,10);
      await AvailabilityMutationNotifier.queueOccupancyChanged({employeeId:row.EmpID,businessDate:day,branchId:row.BranchID,reason:'ops_queue_cancel'});
      if(bookingCancelled)await AvailabilityMutationNotifier.bookingOccupancyChanged({employeeId:row.EmpID,businessDate:day,branchId:row.BranchID,reason:'ops_queue_cancel_booking'});
    }catch{/* optional cache only */}
    return {ok:true,message:'تم إلغاء الدور بنجاح',queueTicketId:input.ticketId,ticketCode:row.TicketCode,status:'cancelled',bookingCancelled};
  }catch(err){try{await tx.rollback();}catch{}throw err;}
}

export async function cancelQueueTicketCore(
  input: CancelQueueTicketInput,
): Promise<CancelQueueTicketResult> {
  const {
    ticketId,
    reason,
    cancelBooking = false,
    userId = 0,
    sessionBranchId,
    queuePortHooks,
    useExtractedEventDelivery,
  } = input;

  const db = await getPool();
  const scoped=await cancelScopedQueueTicketIfApplicable(db,input);
  if(scoped)return scoped;
  const transaction = new sql.Transaction(db);

  const checkRes = await db
    .request()
    .input('ticketId', sql.Int, ticketId)
    .query(`
      SELECT
        QueueTicketID,
        TicketCode,
        Status,
        BookingID,
        EmpID,
        ClientID,
        BranchID
      FROM dbo.QueueTickets
      WHERE QueueTicketID = @ticketId
    `);

  if (checkRes.recordset.length === 0) {
    throw new CancelQueueTicketError(404, 'الدور غير موجود');
  }

  const ticket = checkRes.recordset[0];
  const finalStatuses = ['cancelled', 'done', 'completed', 'skipped', 'no_show'];
  if (finalStatuses.includes(String(ticket.Status ?? '').toLowerCase())) {
    return {
      ok: true,
      message: 'الدور في حالة نهائية بالفعل',
      queueTicketId: ticketId,
      ticketCode: ticket.TicketCode,
      status: ticket.Status,
      bookingCancelled: false,
    };
  }

  if (String(ticket.Status ?? '').toLowerCase() === 'in_service') {
    throw new CancelQueueTicketError(
      409,
      'لا يمكن إلغاء دور قيد الخدمة - انهِ الخدمة أولاً',
    );
  }

  await transaction.begin();

  try {
    await transaction
      .request()
      .input('ticketId', sql.Int, ticketId)
      .query(`
        UPDATE dbo.QueueTickets
        SET Status = 'cancelled',
            CancelledAt = GETDATE()
        WHERE QueueTicketID = @ticketId
      `);

    const ctx: QueuePortBridgeContext = { queuePortHooks };
    if (useExtractedEventDelivery) {
      await bridgeQueuePublishCancelledEvent(ctx, transaction, {
        queueTicketId: ticketId,
        ticketCode: String(ticket.TicketCode),
      });
    }

    let bookingCancelled = false;
    let bookingDateYmd: string | null = null;
    if (cancelBooking && ticket.BookingID) {
      try {
        const bk = await transaction
          .request()
          .input('bookingId', sql.Int, ticket.BookingID)
          .query(`
            SELECT BookingDate, AssignedEmpID
            FROM dbo.Bookings
            WHERE BookingID = @bookingId
          `);
        const row = bk.recordset[0] as
          | { BookingDate: Date | string; AssignedEmpID: number | null }
          | undefined;
        if (row?.BookingDate instanceof Date) {
          bookingDateYmd = row.BookingDate.toISOString().slice(0, 10);
        } else if (row?.BookingDate) {
          bookingDateYmd = String(row.BookingDate).slice(0, 10);
        }

        await transaction
          .request()
          .input('bookingId', sql.Int, ticket.BookingID)
          .input(
            'reason',
            sql.NVarChar,
            reason ? `Queue cancelled: ${reason}` : 'Queue ticket cancelled',
          )
          .query(`
            UPDATE dbo.Bookings
            SET Status = 'cancelled',
                CancelledAt = GETDATE(),
                CancelReason = @reason
            WHERE BookingID = @bookingId
              AND Status NOT IN ('completed', 'cancelled', 'no_show')
          `);
        bookingCancelled = true;
      } catch (bookingErr) {
        console.warn('[queueCancelCore] Failed to cancel related booking:', bookingErr);
      }
    }

    await transaction.commit();

    try {
      const { AvailabilityMutationNotifier } = await import(
        '@/lib/booking/AvailabilityMutationNotifier'
      );
      const { getCairoBusinessDate } = await import('@/lib/businessDate');
      const queueDate = getCairoBusinessDate();
      if (ticket.EmpID) {
        await AvailabilityMutationNotifier.queueOccupancyChanged({
          employeeId: Number(ticket.EmpID),
          businessDate: queueDate,
          branchId: ticket.BranchID != null ? Number(ticket.BranchID) : sessionBranchId,
          reason: 'ops_queue_cancel',
        });
      }
      if (bookingCancelled && ticket.EmpID && bookingDateYmd) {
        await AvailabilityMutationNotifier.bookingOccupancyChanged({
          employeeId: Number(ticket.EmpID),
          businessDate: bookingDateYmd,
          branchId: ticket.BranchID != null ? Number(ticket.BranchID) : sessionBranchId,
          reason: 'ops_queue_cancel_booking',
        });
      }
    } catch {
      /* best-effort */
    }

    return {
      ok: true,
      message: 'تم إلغاء الدور بنجاح',
      queueTicketId: ticketId,
      ticketCode: ticket.TicketCode,
      status: 'cancelled',
      bookingCancelled,
    };
  } catch (err) {
    await transaction.rollback();
    throw err;
  }
}
