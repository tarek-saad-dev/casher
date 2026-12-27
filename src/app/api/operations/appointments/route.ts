/**
 * Appointments screen API (Operations).
 *
 * GET  ?date=YYYY-MM-DD           → the team's day at the active branch
 * POST { action: 'preview', command }                 → before/after + affected
 * POST { action: 'apply', command, previewToken }     → write, flag affected bookings, log
 * POST { action: 'undo', changeId }                   → cancel a logged change
 *
 * Off unless APPOINTMENTS_PANEL_ENABLED=true. No customer message is sent here.
 */
import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { isActiveBranchContext, requireBranchOperationAccess } from '@/lib/branch/context';
import { getCairoBusinessDate } from '@/lib/businessDate';
import {
  AppointmentCommandError,
  canRunAppointmentCommand,
  parseAppointmentCommand,
} from '@/lib/appointments/appointmentCommands';
import {
  appointmentsPanelEnabled,
  applyAppointmentCommand,
  previewAppointmentCommand,
  readAppointmentsDay,
  undoAppointmentChange,
} from '@/lib/appointments/appointmentCommandService';

export const runtime = 'nodejs';

function isManager(roles: string[] | undefined, isSuperAdmin?: boolean): boolean {
  if (isSuperAdmin) return true;
  const set = new Set((roles ?? []).map((r) => r.toLowerCase()));
  return set.has('super_admin') || set.has('admin') || set.has('manager');
}

function fail(err: unknown) {
  if (err instanceof AppointmentCommandError) {
    return NextResponse.json({ ok: false, code: err.code, error: err.message }, { status: err.status });
  }
  console.error('[operations/appointments]', err);
  return NextResponse.json({ ok: false, code: 'SERVER_ERROR', error: 'حصلت مشكلة، جرّب تاني' }, { status: 500 });
}

export async function GET(req: NextRequest) {
  if (!appointmentsPanelEnabled()) return NextResponse.json({ ok: false, code: 'DISABLED' }, { status: 404 });
  const auth = await requirePageAccess('/operations');
  if (!isAuthResult(auth)) return auth;
  const branch = await requireBranchOperationAccess();
  if (!isActiveBranchContext(branch)) return branch;
  const date = new URL(req.url).searchParams.get('date') || getCairoBusinessDate();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return NextResponse.json({ ok: false, code: 'INVALID_DATE', error: 'التاريخ غير صالح' }, { status: 400 });
  }
  try {
    const day = await readAppointmentsDay({ branchId: branch.branchId, date });
    return NextResponse.json({ ok: true, canManage: isManager(auth.roles, auth.isSuperAdmin), ...day });
  } catch (err) {
    return fail(err);
  }
}

export async function POST(req: NextRequest) {
  if (!appointmentsPanelEnabled()) return NextResponse.json({ ok: false, code: 'DISABLED' }, { status: 404 });
  const auth = await requirePageAccess('/operations');
  if (!isAuthResult(auth)) return auth;
  const branch = await requireBranchOperationAccess();
  if (!isActiveBranchContext(branch)) return branch;
  const manager = isManager(auth.roles, auth.isSuperAdmin);

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, code: 'INVALID_COMMAND', error: 'الطلب غير صالح' }, { status: 400 });
  }

  try {
    if (body.action === 'undo') {
      const changeId = Number(body.changeId);
      if (!Number.isInteger(changeId) || changeId <= 0) {
        throw new AppointmentCommandError('INVALID_COMMAND', 'التغيير غير صالح');
      }
      if (!manager) {
        return NextResponse.json({ ok: false, code: 'FORBIDDEN', error: 'التراجع للمدير' }, { status: 403 });
      }
      return NextResponse.json(await undoAppointmentChange({ changeId, branchId: branch.branchId, actorUserId: auth.userId }));
    }

    const command = parseAppointmentCommand(body.command);
    if (!canRunAppointmentCommand(command, manager, getCairoBusinessDate())) {
      return NextResponse.json(
        { ok: false, code: 'FORBIDDEN', error: 'الكاشير يغيّر النهارده بس، والباقي للمدير' },
        { status: 403 },
      );
    }

    if (body.action === 'preview') {
      return NextResponse.json({ ok: true, preview: await previewAppointmentCommand({ command, branchId: branch.branchId }) });
    }
    if (body.action === 'apply') {
      if (typeof body.previewToken !== 'string' || !body.previewToken) {
        throw new AppointmentCommandError('CHANGED_SINCE_PREVIEW', 'راجع التغيير الأول قبل التأكيد', 409);
      }
      return NextResponse.json(
        await applyAppointmentCommand({
          command,
          branchId: branch.branchId,
          actorUserId: auth.userId,
          previewToken: body.previewToken,
        }),
      );
    }
    throw new AppointmentCommandError('INVALID_COMMAND', 'الأمر غير معروف');
  } catch (err) {
    return fail(err);
  }
}
