import { getPool } from '@/lib/db';
import { getCairoBusinessDate } from '@/lib/businessDate';
import { listAvailableBookingSlots } from '@/lib/bookingAvailabilityEngine';
import { calculateServicePlanDuration, ServicePlanError } from '@/lib/servicePlan';
import { simulateQueueInsertion } from '@/lib/operationsQueueTimeline';
import type { QueuePlanAlternative, QueuePlanForBarberResult } from '@/lib/operationsQueueTypes';

export type { QueuePlanAlternative, QueuePlanForBarberResult } from '@/lib/operationsQueueTypes';

export class QueuePlanForBarberError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'QueuePlanForBarberError';
    this.status = status;
    this.code = code;
  }
}

export async function planQueueForBarber(args: {
  empId: number;
  serviceIds: number[];
  date?: string;
  requestedFrom?: string;
  source?: string;
  /**
   * The barber's operational branch for this date, already checked by the caller
   * (resolveOpsWriteBranch). Hours, daily changes and transfers are read for this
   * branch, exactly like the Operations board.
   */
  branchId?: number | null;
}): Promise<QueuePlanForBarberResult> {
  const { empId, serviceIds } = args;
  const branchId = typeof args.branchId === 'number' && args.branchId > 0 ? args.branchId : null;
  const requestedFrom = args.requestedFrom ?? new Date().toISOString();
  const date = args.date ?? getCairoBusinessDate(new Date(requestedFrom));

  if (!empId) {
    throw new QueuePlanForBarberError(400, 'INVALID_EMP', 'empId مطلوب');
  }
  if (!serviceIds.length) {
    throw new QueuePlanForBarberError(400, 'NO_SERVICES', 'اختر خدمة واحدة على الأقل');
  }

  const db = await getPool();
  const empRes = await db.request().query(
    `SELECT TOP 1 EmpName FROM [dbo].[TblEmp] WHERE EmpID = ${empId}`,
  );
  const empName = empRes.recordset[0]?.EmpName as string | undefined;
  if (!empName) {
    throw new QueuePlanForBarberError(404, 'BARBER_NOT_FOUND', 'الحلاق غير موجود');
  }

  let servicePlan;
  try {
    servicePlan = await calculateServicePlanDuration(serviceIds);
  } catch (err) {
    if (err instanceof ServicePlanError) {
      throw new QueuePlanForBarberError(400, err.code, err.message);
    }
    throw err;
  }

  const slotsResult = await listAvailableBookingSlots({
    date,
    serviceIds,
    mode: 'specific',
    empId,
    source: 'operations',
    ...(branchId != null ? { branchId, branchEligibilityVerified: true } : {}),
  });

  // The engine plans with this barber's own service time (e.g. 60 min where the
  // catalog says 45); the queue ticket is created with the same time, so use it.
  const barberDuration = slotsResult.durationMinutes || servicePlan.totalDurationMinutes;
  const requestedFromMs = new Date(requestedFrom).getTime();
  const matching = slotsResult.availableSlots.filter(
    (s) => new Date(s.startAt).getTime() >= requestedFromMs,
  );

  if (!matching.length) {
    return {
      available: false,
      code: 'NO_AVAILABLE_INTERVAL',
      message: explainNoQueueSlot({
        empName,
        durationMinutes: barberDuration,
        reasonCode: slotsResult.reasonCode ?? null,
        slots: slotsResult.slots,
        requestedFromMs,
      }),
      empId,
      empName,
      serviceIds,
      totalDurationMinutes: barberDuration,
      totalPrice: servicePlan.totalPrice,
    };
  }

  const primary = matching[0];
  const alternatives: QueuePlanAlternative[] = matching.slice(1, 4).map((s) => ({
    startAt: s.startAt,
    endAt: s.endAt,
    durationMinutes: s.durationMinutes,
    label: s.label,
  }));

  const simulation = await simulateQueueInsertion({
    empId,
    serviceIds,
    requestedAt: requestedFrom,
    ...(branchId != null ? { branchId } : {}),
  });

  return {
    available: true,
    empId,
    empName,
    serviceIds,
    totalDurationMinutes: barberDuration,
    totalPrice: servicePlan.totalPrice,
    expectedStartAt: primary.startAt,
    expectedEndAt: primary.endAt,
    waitingCountAtCreation: simulation.ok ? simulation.peopleBefore : 0,
    alternatives,
  };
}

/**
 * Plain reason for the cashier when a barber has no free time left today.
 * Exported for tests.
 */
export function explainNoQueueSlot(args: {
  empName: string;
  durationMinutes: number;
  reasonCode: string | null;
  slots: Array<{ startAt: string; available: boolean; reasonCode?: string | null }>;
  requestedFromMs: number;
}): string {
  const { empName, durationMinutes, reasonCode, slots, requestedFromMs } = args;
  if (!slots.length) {
    if (reasonCode === 'EMPLOYEE_ABSENT') return `${empName} مسجّل غياب النهارده`;
    return `${empName} النهارده إجازة أو مش في الفرع ده`;
  }
  const upcoming = slots.filter((s) => new Date(s.startAt).getTime() >= requestedFromMs);
  if (!upcoming.length) return `مفيش وقت كفاية مع ${empName} قبل آخر مواعيد النهارده (الخدمة ${durationMinutes} دقيقة)`;
  return `جدول ${empName} مليان لحد آخر مواعيد النهارده، مفيش ${durationMinutes} دقيقة فاضية ورا بعض`;
}
