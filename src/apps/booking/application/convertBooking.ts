import 'server-only';
import type { BookingSchedulingPorts } from '../public/ports';
import {
  loadBookingForConversion,
  markBookingConverted,
} from '../internal/bookingRepository';
import { withUnitOfWork } from '@/platform/public';

export type ConvertBookingInput = {
  bookingId: number;
  locationId: number;
  userId: number;
  paymentMethodId?: number | null;
  notes?: string | null;
  idempotencyKey?: string;
};

export type ConvertBookingResult =
  | { ok: true; invoiceId: number; invoiceType: string; idempotentReplay: boolean }
  | { ok: false; status: number; error: string };

export async function convertBooking(
  deps: BookingSchedulingPorts,
  input: ConvertBookingInput,
): Promise<ConvertBookingResult> {
  const idempotencyKey = input.idempotencyKey ?? `booking:${input.bookingId}`;

  const {cutLegacyWriterFenced}=await import('@/lib/booking/claims/cutScopedClaimsPolicy');
  const scoped= cutLegacyWriterFenced(deps.tenantId,input.locationId);
  return withUnitOfWork(async ({ transaction }) => {
    const loaded = await loadBookingForConversion(transaction, input.bookingId);
    if (!loaded) {
      return { ok: false as const, status: 404, error: 'حجز غير موجود' };
    }

    const { booking, services } = loaded;

    if (booking.branchId !== input.locationId) {
      return { ok: false as const, status: 404, error: 'حجز غير موجود' };
    }

    if(scoped){
      if(deps.actor.actorType!=='staff'||deps.actor.actorId!==String(input.userId)||deps.actor.tenantId!==deps.tenantId||
        !deps.tenantId||!Number.isSafeInteger(input.userId)||input.userId<=0)return {ok:false as const,status:404,error:'حجز غير موجود'};
      try{
        const {assertScopedAffectedActorInTx}=await import('@/lib/booking/claims/scopedAffectedActor');
        const actor=await assertScopedAffectedActorInTx(transaction,{bookingId:input.bookingId,actor:{tenantId:deps.tenantId,branchId:input.locationId,userId:input.userId},userId:input.userId});
        if(!actor.handled||actor.clientId!==booking.clientId||actor.empId!==booking.assignedEmpId)return {ok:false as const,status:404,error:'حجز غير موجود'};
      }catch{return {ok:false as const,status:404,error:'حجز غير موجود'};}
      if(booking.convertedInvId!==null){
        if(!booking.convertedInvType)return {ok:false as const,status:409,error:'الحجز غير قابل للتحويل إلى فاتورة'};
        try{await markBookingConverted(transaction,{bookingId:input.bookingId,legacyInvId:booking.convertedInvId,legacyInvType:booking.convertedInvType});}
        catch{return {ok:false as const,status:409,error:'الحجز غير قابل للتحويل إلى فاتورة'};}
      }else{
        // Explicitly refuse unproved multi-employee service dependencies; no invoice writer executes.
        if(services.some(s=>s.empId!==null&&s.empId!==booking.assignedEmpId))return {ok:false as const,status:409,error:'الحجز بحاجة لمراجعة الخدمات'};
        const proof=await transaction.request().input('id', (await import('@/lib/db')).sql.Int,input.bookingId).query<{
          AbsoluteStartUtc:Date;AbsoluteEndUtc:Date;QueueTicketID:number|null;
        }>('SELECT AbsoluteStartUtc,AbsoluteEndUtc,QueueTicketID FROM dbo.Bookings WITH(UPDLOCK,HOLDLOCK) WHERE BookingID=@id');
        const x=proof.recordset[0],{bindBookingSlotClaimTx}=await import('@/lib/booking/claims/BookingSlotClaimSqlStore');
        if(proof.recordset.length!==1||!x||!x.AbsoluteStartUtc||!x.AbsoluteEndUtc)return {ok:false as const,status:409,error:'الحجز غير قابل للتحويل إلى فاتورة'};
        try{
          if(booking.status.toLowerCase()==='completed'){
            if(x.QueueTicketID===null||(await bindBookingSlotClaimTx(transaction).listByBookingId(input.bookingId)).length!==0)throw Error('SCOPED_CLAIMS_UNPROVEN');
            const {sql}=await import('@/lib/db');const q=await transaction.request().input('id',sql.Int,x.QueueTicketID).input('booking',sql.Int,input.bookingId).query<{BranchID:number;EmpID:number;ClientID:number;ServiceStartedAt:Date;ServiceEndedAt:Date}>(`
              SELECT BranchID,EmpID,ClientID,ServiceStartedAt,ServiceEndedAt FROM dbo.QueueTickets WITH(UPDLOCK,HOLDLOCK) WHERE QueueTicketID=@id AND BookingID=@booking AND Status=N'done'`);
            const y=q.recordset[0];if(q.recordset.length!==1||!y||y.BranchID!==booking.branchId||y.EmpID!==booking.assignedEmpId||y.ClientID!==booking.clientId||
              !y.ServiceStartedAt||!y.ServiceEndedAt||new Date(y.ServiceEndedAt)<new Date(y.ServiceStartedAt))throw Error('SCOPED_CLAIMS_UNPROVEN');
          }else{
            const {assertExactScopedBookingClaimsInTx}=await import('@/lib/booking/claims/cutScopedClaimsPolicy');
            await assertExactScopedBookingClaimsInTx(transaction,{tenantId:deps.tenantId,branchId:booking.branchId,empId:booking.assignedEmpId!,bookingId:input.bookingId,startAt:new Date(x.AbsoluteStartUtc),endAt:new Date(x.AbsoluteEndUtc)});
          }
        }catch{return {ok:false as const,status:409,error:'الحجز غير قابل للتحويل إلى فاتورة'};}
      }
    }

    if (booking.convertedInvId) {
      return {
        ok: true as const,
        invoiceId: booking.convertedInvId,
        invoiceType: booking.convertedInvType ?? 'خدمة',
        idempotentReplay: true,
      };
    }

    // The repository has already locked the booking row; terminal bookings cannot convert.
    if ((['cancelled','no_show'].includes(booking.status.toLowerCase())||(!scoped&&booking.status.toLowerCase()==='completed')) || booking.convertedInvType != null) return {ok:false as const,status:409,error:'الحجز غير قابل للتحويل إلى فاتورة'};
    if (!services.length) {
      return { ok: false as const, status: 400, error: 'لا توجد خدمات لتحويلها' };
    }

    const financial = await deps.calendar.resolveFinancialWriteContext(
      transaction,
      deps.actor,
      { locationId: input.locationId },
    );

    if (financial.scope !== 'SHIFT' || financial.shiftInstanceId == null) {
      return { ok: false as const, status: 400, error: 'لا يوجد وردية مفتوحة' };
    }

    const invoice = await deps.conversion.createServiceInvoice(transaction, deps.actor, {
      tenantId: deps.tenantId,
      locationId: input.locationId,
      bookingId: input.bookingId,
      clientId: booking.clientId,
      userId: input.userId,
      businessDayId: financial.businessDayId,
      shiftInstanceId: financial.shiftInstanceId,
      businessDate: financial.businessDate,
      paymentMethodId: input.paymentMethodId ?? null,
      notes: input.notes ?? null,
      idempotencyKey,
      lines: services.map((svc) => ({
        catalogItemId: svc.proId,
        employeeId: svc.empId ?? booking.assignedEmpId,
        quantity: svc.qty,
        unitPrice: svc.price,
        reservationDate: svc.reservationDate,
      })),
    });

    await markBookingConverted(transaction, {
      bookingId: input.bookingId,
      legacyInvId: invoice.legacyInvId,
      legacyInvType: invoice.legacyInvType,
    });

    await deps.publishOutbox(transaction, {
      aggregateType: 'booking',
      aggregateId: String(input.bookingId),
      eventType: 'booking.completed',
      payload: JSON.stringify({
        tenantId: deps.tenantId,
        bookingId: input.bookingId,
        bookingCode: booking.bookingCode,
        invoiceId: invoice.legacyInvId,
        invoiceType: invoice.legacyInvType,
      }),
      idempotencyKey: `booking.completed:${idempotencyKey}`,
      correlationId: booking.bookingCode ?? String(input.bookingId),
    });

    return {
      ok: true as const,
      invoiceId: invoice.legacyInvId,
      invoiceType: invoice.legacyInvType,
      idempotentReplay: false,
    };
  },{serializable:scoped});
}
