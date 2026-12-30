import { NextRequest, NextResponse } from 'next/server';
import { rescheduleBookingMove } from '@/lib/bookingRescheduleCore';
import { ScheduleConflictError } from '@/lib/scheduleIntegrity';
import { isBookingSchedulingPortEnabled, rescheduleOpsBooking } from '@/apps/booking/public';
import {
  buildSchedulingPortHooksForActor,
  buildStaffActorContext,
} from '@/lib/bookingSchedulingComposition';
import { BookingCreateLockError } from '@/lib/booking/publicBookingCreateLocks';
import { PUBLIC_BOOKING_ERROR_CATALOG } from '@/lib/booking/publicBookingErrorCatalog';
import { requireTenantSession } from '@/lib/api-auth';

export const runtime = 'nodejs';

type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, context: RouteContext) {
  try {
    const session = await requireTenantSession();
    if (session instanceof NextResponse) return session;

    const { id } = await context.params;
    const bookingId = parseInt(id, 10);
    if (Number.isNaN(bookingId)) {
      return NextResponse.json({ error: 'معرف حجز غير صالح' }, { status: 400 });
    }

    const body = await req.json();
    const { newStartAt, operationalDate, source = 'operations_drag_drop', targetEmpId } = body;

    if (!newStartAt || !operationalDate) {
      return NextResponse.json(
        { error: 'يجب تحديد newStartAt و operationalDate' },
        { status: 400 },
      );
    }

    const {admitScopedOperationsMove}=await import('@/lib/booking/claims/scopedOperationsMoveAdmission');
    const scoped=await admitScopedOperationsMove({id,bookingId,session,newStartAt,operationalDate,targetEmpId});
    if(scoped.kind==='denied')return NextResponse.json({ok:false,code:'NOT_FOUND'},{status:404});
    if(scoped.kind==='invalid')return NextResponse.json({ok:false,code:'INVALID_REQUEST'},{status:409});
    if(scoped.kind==='scoped'){
      try{
        const actor=await buildStaffActorContext(scoped.userId,scoped.tenantId),schedulingPortHooks=await buildSchedulingPortHooksForActor(actor);
        const result=await rescheduleOpsBooking({bookingId,newStartAt:scoped.newStartAt,operationalDate:scoped.operationalDate,source:'operations_staff_reschedule',userId:scoped.userId,targetEmpId:scoped.targetEmpId,targetBranchId:scoped.branchId,
          scopedAffectedActor:{tenantId:scoped.tenantId,branchId:scoped.branchId,userId:scoped.userId},schedulingPortHooks});
        return NextResponse.json({ok:true,...result});
      }catch{return NextResponse.json({ok:false,code:'SCOPED_STAFF_MOVE_UNPROVEN',message:'تعذر إثبات الموعد أو صلاحية النقل'},{status:409});}
    }
    const moveInput = {
      bookingId,
      newStartAt,
      operationalDate,
      source,
      userId: session.UserID,
      targetEmpId: targetEmpId != null ? parseInt(String(targetEmpId), 10) : undefined,
    };

    const result = isBookingSchedulingPortEnabled()
      ? await (async () => {
          const actor = await buildStaffActorContext(session.UserID, session.TenantId);
          const schedulingPortHooks = await buildSchedulingPortHooksForActor(actor);
          return rescheduleOpsBooking({ ...moveInput, schedulingPortHooks });
        })()
      : await rescheduleBookingMove(moveInput);

    return NextResponse.json({
      ok: true,
      ...result,
    });
  } catch (err) {
    if (err instanceof ScheduleConflictError) {
      return NextResponse.json(
        {
          ok: false,
          code: err.code,
          message: err.message,
          details: err.conflict?.empId
            ? { employeeId: err.conflict.empId }
            : undefined,
          conflict: err.conflict,
        },
        { status: 409 },
      );
    }

    if (err instanceof BookingCreateLockError) {
      const def = PUBLIC_BOOKING_ERROR_CATALOG[err.code];
      return NextResponse.json(
        {
          ok: false,
          code: def.code,
          message: def.messageAr,
        },
        { status: def.httpStatus },
      );
    }

    console.error('[reschedule]', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'فشل نقل الموعد' },
      { status: 500 },
    );
  }
}
