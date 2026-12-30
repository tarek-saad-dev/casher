/**
 * GET/PATCH /api/operations/affected-bookings
 * POST actions: alternatives | bulk-move | retry-whatsapp | cancel-booking
 */
import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import {
  isActiveBranchContext,
  requireBranchOperationAccess,
} from '@/lib/branch/context';
import { getCairoBusinessDate } from '@/lib/businessDate';
import {
  listAffectedBookings,
  resolveAffectedBookingAction,
  updateBookingFollowUpStatus,
  ensureAffectedBookingTable,
} from '@/lib/booking/affectedBookings';
import { suggestAffectedBookingAlternatives } from '@/lib/booking/affectedBookingAlternatives';
import { rescheduleBookingMove } from '@/lib/bookingRescheduleCore';
import { isBookingSchedulingPortEnabled, rescheduleOpsBooking } from '@/apps/booking/public';
import {
  buildSchedulingPortHooksForActor,
  buildStaffActorContext,
} from '@/lib/bookingSchedulingComposition';
import { loadBookingCustomerContact } from '@/lib/booking/bookingCustomerContact';
import {
  retryBookingEventWhatsApp,
  getLatestBookingNotifyStatus,
} from '@/lib/booking/bookingEventWhatsApp';
import { resolveAppointmentsBranch } from '@/lib/appointments/appointmentsBranchScope';

export const runtime = 'nodejs';
/** Read admission before looking up contact/options, then the canonical writer
 * independently re-proves the same authorized branch/tenant in its transaction. */
async function scopedActorForBooking(bookingId:number,auth:{tenantId?:string;userId:number},branch:{tenantId?:string;branchId:number;userId:number}){
  const {cutScopedClaimsModeConfigured,cutLegacyWriterFenced}=await import('@/lib/booking/claims/cutScopedClaimsPolicy');
  if(!cutScopedClaimsModeConfigured())return null;
  if(!Number.isSafeInteger(bookingId)||bookingId<=0)throw Error('SCOPED_AFFECTED_ACTOR_UNPROVEN');
  const {getPool,sql}=await import('@/lib/db');const db=await getPool();
  const rows=await db.request().input('id',sql.Int,bookingId).query<{BranchID:number;ClientTenant:string|null;EmpTenant:string|null}>(`
    SELECT b.BranchID,c.TenantId ClientTenant,e.TenantId EmpTenant FROM dbo.Bookings b
    LEFT JOIN dbo.TblClient c ON c.ClientID=b.ClientID LEFT JOIN dbo.TblEmp e ON e.EmpID=b.AssignedEmpID WHERE b.BookingID=@id`);
  const row=rows.recordset[0];
  if(rows.recordset.length!==1||!row)throw Error('SCOPED_AFFECTED_ACTOR_UNPROVEN');
  if(!cutLegacyWriterFenced(branch.tenantId,row.BranchID)&&!cutLegacyWriterFenced(row.ClientTenant,row.BranchID)&&!cutLegacyWriterFenced(row.EmpTenant,row.BranchID))return null;
  if(!branch.tenantId||!auth.tenantId||auth.tenantId.toLowerCase()!==branch.tenantId.toLowerCase()||auth.userId!==branch.userId||
     ![1,3].includes(row.BranchID)||row.ClientTenant?.toLowerCase()!==branch.tenantId.toLowerCase()||row.EmpTenant?.toLowerCase()!==branch.tenantId.toLowerCase())throw Error('SCOPED_AFFECTED_ACTOR_UNPROVEN');
  const {userCanManageOpsBranchRecord}=await import('@/lib/branch/opsWriteBranch');
  if(!await userCanManageOpsBranchRecord({tenantId:branch.tenantId,userId:branch.userId,sessionBranchId:branch.branchId,recordBranchId:row.BranchID}))throw Error('SCOPED_AFFECTED_ACTOR_UNPROVEN');
  return {tenantId:branch.tenantId,branchId:row.BranchID,userId:branch.userId};
}
const scopedDenied=()=>NextResponse.json({ok:false,code:'SCOPED_AFFECTED_ACTOR_UNPROVEN'},{status:403});


function canViewPhone(roles: string[] | undefined, isSuperAdmin?: boolean): boolean {
  if (isSuperAdmin) return true;
  const set = new Set((roles ?? []).map((r) => r.toLowerCase()));
  return (
    set.has('super_admin') ||
    set.has('admin') ||
    set.has('manager') ||
    set.has('receptionist') ||
    set.has('cashier')
  );
}

export async function GET(req: NextRequest) {
  const auth = await requirePageAccess('/operations');
  if (!isAuthResult(auth)) return auth;
  const branch = await requireBranchOperationAccess();
  if (!isActiveBranchContext(branch)) return branch;

  await ensureAffectedBookingTable();
  const sp = new URL(req.url).searchParams;
  const date = sp.get('date');
  const future = sp.get('future') === '1';
  const includePhone = canViewPhone(auth.roles, auth.isSuperAdmin);

  // A numeric branchId is another branch the appointments screen lists for this user.
  const requestedBranch = sp.get('branchId');
  let branchId: number | null = branch.branchId;
  if (requestedBranch === 'all') branchId = null;
  else if (requestedBranch) {
    branchId = await resolveAppointmentsBranch(branch, auth.isSuperAdmin === true, requestedBranch);
    if (branchId == null) {
      return NextResponse.json({ ok: false, code: 'FORBIDDEN', error: 'مش مسموحلك تشوف الفرع ده' }, { status: 403 });
    }
  }
  const rows = await listAffectedBookings({
    branchId,
    businessDate: future ? null : date || getCairoBusinessDate(),
    dateFrom: future ? getCairoBusinessDate() : null,
    empId: sp.get('empId') ? Number(sp.get('empId')) : null,
    reasonCode: sp.get('reason') || null,
    unresolvedOnly: sp.get('unresolved') !== '0',
    whatsappFailed: sp.get('whatsappFailed') === '1',
    pendingCall: sp.get('pendingCall') === '1',
    includePhone,
  });

  return NextResponse.json({
    ok: true,
    date: date || getCairoBusinessDate(),
    includePhone,
    bookings: rows,
  });
}

export async function PATCH(req: NextRequest) {
  const auth = await requirePageAccess('/operations');
  if (!isAuthResult(auth)) return auth;
  const branch = await requireBranchOperationAccess();
  if (!isActiveBranchContext(branch)) return branch;

  const body = (await req.json()) as Record<string, unknown>;
  const bookingId = Number(body.bookingId);
  if (!Number.isInteger(bookingId) || bookingId <= 0) {
    return NextResponse.json({ ok: false, code: 'INVALID_BOOKING' }, { status: 400 });
  }

  try{await scopedActorForBooking(bookingId,auth,branch);}catch{return scopedDenied();}

  if (typeof body.followUpStatus === 'string') {
    await updateBookingFollowUpStatus({
      bookingId,
      followUpStatus: body.followUpStatus as
        | 'not_required'
        | 'pending_call'
        | 'called'
        | 'no_answer'
        | 'resolved',
    });
    return NextResponse.json({ ok: true, followUpStatus: body.followUpStatus });
  }

  const status = String(body.status ?? 'resolved');
  await resolveAffectedBookingAction({
    bookingId,
    sourceEvent: typeof body.sourceEvent === 'string' ? body.sourceEvent : undefined,
    actorUserId: auth.userId,
    status: status as 'resolved' | 'cancelled' | 'left_pending' | 'unresolved' | 'pending',
  });
  return NextResponse.json({ ok: true });
}

export async function POST(req: NextRequest) {
  const auth = await requirePageAccess('/operations');
  if (!isAuthResult(auth)) return auth;
  const branch = await requireBranchOperationAccess();
  if (!isActiveBranchContext(branch)) return branch;

  const body = (await req.json()) as Record<string, unknown>;
  const action = String(body.action ?? '');

  if (action === 'alternatives') {
    const bookingId = Number(body.bookingId);
    if (!Number.isInteger(bookingId) || bookingId <= 0) {
      return NextResponse.json({ ok: false, code: 'INVALID_BOOKING' }, { status: 400 });
    }
    try{await scopedActorForBooking(bookingId,auth,branch);}catch{return scopedDenied();}
    const alternatives = await suggestAffectedBookingAlternatives({
      bookingId,
      allowOtherBranch: body.allowOtherBranch === true,
    });
    return NextResponse.json({ ok: true, alternatives });
  }

  let portHooks: Awaited<ReturnType<typeof buildSchedulingPortHooksForActor>> | null = null;
  const moveBooking = async (input: {
    bookingId: number;
    newStartAt: string;
    operationalDate: string;
    source: string;
    userId: number;
    targetEmpId?: number;
  }) => {
    const scopedActor=await scopedActorForBooking(input.bookingId,auth,branch);
    if (!scopedActor&&!isBookingSchedulingPortEnabled()) {
      return rescheduleBookingMove(input);
    }
    if (!portHooks) {
      const actor = await buildStaffActorContext(input.userId, auth.tenantId);
      portHooks = await buildSchedulingPortHooksForActor(actor);
    }
    if(scopedActor&&portHooks.tenantId.toLowerCase()!==scopedActor.tenantId.toLowerCase())throw Error('SCOPED_AFFECTED_ACTOR_UNPROVEN');
    return rescheduleOpsBooking({ ...input, schedulingPortHooks: portHooks, ...(scopedActor?{scopedAffectedActor:scopedActor}:{}) });
  };

  if (action === 'move') {
    const bookingId = Number(body.bookingId);
    const newStartAt = String(body.newStartAt ?? '');
    const operationalDate = String(body.operationalDate ?? getCairoBusinessDate());
    const targetEmpId = body.targetEmpId != null ? Number(body.targetEmpId) : undefined;
    if (!Number.isInteger(bookingId) || !newStartAt) {
      return NextResponse.json({ ok: false, code: 'INVALID_INPUT' }, { status: 400 });
    }
    try {
      const moved = await moveBooking({
        bookingId,
        newStartAt,
        operationalDate,
        source: 'operations_affected',
        userId: auth.userId,
        targetEmpId,
      });
      await resolveAffectedBookingAction({
        bookingId,
        actorUserId: auth.userId,
        status: 'moved',
      });
      return NextResponse.json({ ok: true, moved });
    } catch (err) {
      return NextResponse.json(
        {
          ok: false,
          code: (err as { code?: string })?.code ?? 'MOVE_FAILED',
          error: err instanceof Error ? err.message : 'فشل النقل',
        },
        { status: 409 },
      );
    }
  }

  if (action === 'bulk-move') {
    const items = Array.isArray(body.items) ? body.items : [];
    const {cutLegacyWriterFenced}=await import('@/lib/booking/claims/cutScopedClaimsPolicy');
    if(cutLegacyWriterFenced(branch.tenantId,branch.branchId)&&items.length>50)return NextResponse.json({ok:false,code:'SCOPED_BULK_LIMIT'},{status:400});
    const results: Array<{
      bookingId: number;
      ok: boolean;
      code?: string;
      error?: string;
      newStartAt?: string;
    }> = [];
    for (const raw of items) {
      const item = raw as Record<string, unknown>;
      const bookingId = Number(item.bookingId);
      const newStartAt = String(item.newStartAt ?? '');
      const operationalDate = String(item.operationalDate ?? getCairoBusinessDate());
      const targetEmpId = item.targetEmpId != null ? Number(item.targetEmpId) : undefined;
      if (!Number.isInteger(bookingId) || !newStartAt) {
        results.push({ bookingId, ok: false, code: 'INVALID_INPUT', error: 'مدخلات غير صالحة' });
        continue;
      }
      try {
        const moved = await moveBooking({
          bookingId,
          newStartAt,
          operationalDate,
          source: 'operations_affected_bulk',
          userId: auth.userId,
          targetEmpId,
        });
        await resolveAffectedBookingAction({
          bookingId,
          actorUserId: auth.userId,
          status: 'moved',
        });
        results.push({ bookingId, ok: true, newStartAt: moved.newStartAt });
      } catch (err) {
        results.push({
          bookingId,
          ok: false,
          code: (err as { code?: string })?.code ?? 'MOVE_FAILED',
          error: err instanceof Error ? err.message : 'فشل النقل',
        });
      }
    }
    return NextResponse.json({
      ok: true,
      results,
      successCount: results.filter((r) => r.ok).length,
      failCount: results.filter((r) => !r.ok).length,
    });
  }

  if (action === 'retry-whatsapp') {
    const bookingId = Number(body.bookingId);
    const eventType = String(body.eventType ?? 'move') as 'move' | 'cancel';
    if (!Number.isInteger(bookingId)) {
      return NextResponse.json({ ok: false, code: 'INVALID_BOOKING' }, { status: 400 });
    }
    try{await scopedActorForBooking(bookingId,auth,branch);}catch{return scopedDenied();}
    const result = await retryBookingEventWhatsApp({ bookingId, eventType });
    return NextResponse.json(result);
  }

  if (action === 'whatsapp-status') {
    const bookingId = Number(body.bookingId);
    try{await scopedActorForBooking(bookingId,auth,branch);}catch{return scopedDenied();}
    const status = await getLatestBookingNotifyStatus(bookingId);
    return NextResponse.json({ ok: true, status });
  }

  if (action === 'cancel-booking') {
    const {cutLegacyWriterFenced}=await import('@/lib/booking/claims/cutScopedClaimsPolicy');
    const bookingId = Number(body.bookingId);
    let actor:Awaited<ReturnType<typeof scopedActorForBooking>>;
    try{actor=await scopedActorForBooking(bookingId,auth,branch);}catch{return scopedDenied();}
    if(actor){
      const {getPool,sql}=await import('@/lib/db');const {cancelScopedStaffBookingInTx}=await import('@/lib/booking/claims/scopedStaffBookingCancel');
      const db=await getPool(),tx=db.transaction();await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      let result:Awaited<ReturnType<typeof cancelScopedStaffBookingInTx>>;
      try{
        result=await cancelScopedStaffBookingInTx(tx,{bookingId,...actor,reason:'إلغاء صريح — حجوزات متأثرة'});
        if(!result.handled){await tx.rollback();return scopedDenied();}
        await tx.commit();
      }catch{try{await tx.rollback();}catch{}return NextResponse.json({ok:false,code:'SCOPED_STAFF_CANCEL_UNPROVEN'},{status:409});}
      if(result.cancelled){
        try{
          const {AvailabilityMutationNotifier}=await import('@/lib/booking/AvailabilityMutationNotifier');
          await AvailabilityMutationNotifier.bookingOccupancyChanged({employeeId:result.empId,businessDate:result.businessDate,branchId:result.branchId,reason:'affected_bookings_cancel'});
        }catch{/* after commit */}
        try{const {scheduleCancelWhatsAppAfterCommit}=await import('@/lib/booking/bookingEventWhatsApp');await scheduleCancelWhatsAppAfterCommit(bookingId);}catch{/* after commit */}
        let followUpResolved=true;try{await resolveAffectedBookingAction({bookingId,actorUserId:actor.userId,status:'cancelled'});}catch{followUpResolved=false;}
        return NextResponse.json({ok:true,cancelled:true,followUpResolved});
      }
      return NextResponse.json({ok:true,cancelled:true,idempotentReplay:true});
    }
    if(cutLegacyWriterFenced(branch.tenantId,branch.branchId))return scopedDenied();
    const contact = await loadBookingCustomerContact(bookingId);
    if (!contact) {
      return NextResponse.json({ ok: false, code: 'BOOKING_NOT_FOUND' }, { status: 404 });
    }
    if(cutLegacyWriterFenced(branch.tenantId,Number(contact.branchId??0)))return NextResponse.json({ok:false,code:'SCOPED_LEGACY_WRITER_FENCED'},{status:409});
    try {
      const { getPool, sql } = await import('@/lib/db');
      const db = await getPool();
      const upd = await db
        .request()
        .input('id', sql.Int, bookingId)
        .input('reason', sql.NVarChar(200), 'إلغاء صريح — حجوزات متأثرة')
        .query(`
          UPDATE dbo.Bookings
          SET Status='cancelled', CancelReason=@reason, CancelledAt=GETDATE(), UpdatedAt=GETDATE()
          WHERE BookingID=@id
            AND Status NOT IN (N'cancelled', N'completed', N'converted')
          SELECT @@ROWCOUNT AS Affected;
        `);
      if (Number(upd.recordset[0]?.Affected ?? 0) < 1) {
        return NextResponse.json(
          { ok: false, code: 'NOT_CANCELLABLE', error: 'الحجز غير قابل للإلغاء' },
          { status: 409 },
        );
      }

      if (contact.empId && contact.bookingDate) {
        try {
          const { AvailabilityMutationNotifier } = await import(
            '@/lib/booking/AvailabilityMutationNotifier'
          );
          await AvailabilityMutationNotifier.bookingOccupancyChanged({
            employeeId: contact.empId,
            businessDate: contact.bookingDate,
            branchId: contact.branchId,
            reason: 'affected_bookings_cancel',
          });
        } catch {
          /* best-effort */
        }
      }

      const { scheduleCancelWhatsAppAfterCommit } = await import(
        '@/lib/booking/bookingEventWhatsApp'
      );
      await scheduleCancelWhatsAppAfterCommit(bookingId);
      await resolveAffectedBookingAction({
        bookingId,
        actorUserId: auth.userId,
        status: 'cancelled',
      });
      return NextResponse.json({ ok: true, cancelled: true });
    } catch (err) {
      return NextResponse.json(
        {
          ok: false,
          code: (err as { code?: string })?.code ?? 'CANCEL_FAILED',
          error: err instanceof Error ? err.message : 'فشل الإلغاء',
        },
        { status: 409 },
      );
    }
  }

  return NextResponse.json({ ok: false, code: 'UNKNOWN_ACTION' }, { status: 400 });
}
