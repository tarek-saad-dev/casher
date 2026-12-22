/**
 * Service-token-only tools.
 *
 * These exist for the bridge and for nothing else. They live in their own scope on purpose:
 * `agentToolsForScope('cashier')` and `agentToolsForScope('cashier_write')` never contain them, so
 * no in-POS assistant turn is offered one, and the bridge reaches them only when a token names them
 * in the registry. Each definition also carries `serviceAdminOnly`, which the bridge enforces
 * against the identity it mints: a token that runs as a branch user is refused before the route is
 * reached, whatever its tool list says.
 *
 * Nothing here is surfaced in the UI. The catalog is the backend surface, not a screen.
 */
import type { AgentToolDefinition } from '../types';

/** Prefix the anonymous booking puts in front of the name in `Bookings.Notes`. */
export const ANONYMOUS_BOOKING_NOTE_PREFIX = 'الاسم: ';

/** What the booking sends for its services: the prepared plan, or the bare ids when none was made. */
function bookingServicePlan(
  values: Readonly<Record<string, string>>,
): Array<{ proId: number; price?: number; durationMinutes?: number | null }> {
  const raw = values.servicePlan;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Array<{ proId: number; price?: number; durationMinutes?: number | null }>;
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch {
      /* fall through to the ids */
    }
  }
  return bookingServiceIds(values).map((proId) => ({ proId }));
}

/** The service ids a booking tool call carries: `serviceIds` when present, else the single `proId`. */
function bookingServiceIds(values: Readonly<Record<string, string>>): number[] {
  const raw = (values.serviceIds ?? '').trim();
  if (raw !== '') {
    return raw
      .split(',')
      .map((part) => Number(part.trim()))
      .filter((id) => Number.isSafeInteger(id) && id > 0);
  }
  const single = Number(values.proId ?? '');
  return Number.isSafeInteger(single) && single > 0 ? [single] : [];
}

export const SERVICE_ADMIN_TOOL_CATALOG: readonly AgentToolDefinition[] = [
  {
    name: 'booking_create_anonymous',
    title: 'حجز باسم فقط',
    description:
      'Book a barber for a name alone: no phone number, no client record. The name is kept on the booking (Notes); no customer is created, matched or updated. Admin only.',
    method: 'POST',
    routePath: '/api/bookings',
    routeModule: '@/app/api/bookings/route',
    pathParams: [],
    query: [],
    body: [
      { name: 'empId', type: 'integer', required: true, minimum: 1, description: 'Barber (employee) id' },
      { name: 'proId', type: 'integer', required: false, minimum: 1, description: 'One service id, when the booking has a single service' },
      { name: 'serviceIds', type: 'string', required: false, maxLength: 200, description: 'Comma-separated service ids, when the booking has more than one' },
      { name: 'bookingDate', type: 'date', required: true, description: 'Booking date (YYYY-MM-DD)' },
      { name: 'startTime', type: 'string', required: true, maxLength: 8, description: 'Start time HH:MM' },
      { name: 'displayName', type: 'string', required: false, maxLength: 100, description: 'Name to show on the booking. Omitted when nobody named the client.' },
    ],
    // No clientId, clientPhone or clientName is ever sent: the route inserts ClientID NULL and the
    // name lives in Notes. Unknown keys are rejected by the validator, so a caller cannot add one.
    bodyMap: (values) => ({
      empId: Number(values.empId),
      bookingDate: values.bookingDate,
      startTime: values.startTime,
      source: 'admin',
      // Confirmed from the start: the owner books these for real, and a pending booking is not on
      // the operations board his staff work from.
      status: 'confirmed',
      services: bookingServicePlan(values),
      ...(values.displayName
        ? { notes: `${ANONYMOUS_BOOKING_NOTE_PREFIX}${values.displayName}` }
        : {}),
    }),
    checks: [{ kind: 'active_branch' }],
    scope: 'branch',
    risk: 'write',
    requiresApproval: false,
    // The route records the price and the duration from what it is given; with only a proId it falls
    // back to a branch default, so a 90-minute protein plus a haircut was stored as two 30-minute
    // lines and the booking showed the wrong end time. Read the catalog and carry both.
    prepare: async (values, ctx) => {
      const ids = bookingServiceIds(values);
      if (ids.length === 0) throw new Error('serviceIds or proId is required');
      // The route answers `{ services }` when it is given a filter and a bare array when it is not,
      // so both shapes are read here.
      const res = await ctx.call({
        path: '/api/services',
        method: 'GET',
        query: { active: 'true' },
      });
      const rows = res.status === 200 ? res.data : null;
      const catalog: Array<{ ProID?: number; SPrice?: number; DurationMinutes?: number | null }> =
        Array.isArray(rows)
          ? (rows as Array<{ ProID?: number; SPrice?: number; DurationMinutes?: number | null }>)
          : rows && typeof rows === 'object'
            ? ((rows as { services?: Array<{ ProID?: number; SPrice?: number; DurationMinutes?: number | null }> })
                .services ?? [])
            : [];
      const plan = ids.map((proId) => {
        const service = catalog.find((row) => Number(row.ProID) === proId);
        if (!service) throw new Error(`service ${proId} is not in the catalog`);
        return {
          proId,
          price: Number(service.SPrice ?? 0),
          durationMinutes: Number(service.DurationMinutes ?? 0) || null,
        };
      });
      return { ...values, servicePlan: JSON.stringify(plan) };
    },
    // The route has no shift gate, a booking moves no money, and the POS books without a shift. The
    // bridge cannot open a shift for itself (that is a write too), so requiring one here would make
    // "book زياد at nine" fail whenever the owner is not already clocked in at the POS.
    shiftRequired: false,
    serviceAdminOnly: true,
    useCase: 'حجز موعد باسم فقط، بدون رقم هاتف وبدون إنشاء عميل',
  },
  {
    name: 'booking_cancel_anonymous',
    title: 'إلغاء حجز بالاسم',
    description:
      'Cancel a booking that has no client, the kind booking_create_anonymous makes. Refuses a booking that belongs to a client, so it can never touch a customer record. Admin only.',
    method: 'PATCH',
    routePath: '/api/bookings/[id]',
    routeModule: '@/app/api/bookings/[id]/route',
    pathParams: [
      { name: 'id', type: 'integer', required: true, minimum: 1, description: 'Booking id' },
    ],
    query: [],
    body: [],
    bodyMap: () => ({ action: 'cancel' }),
    // The pair of booking_create_anonymous: it may only undo what that tool made, so the booking is
    // read first and refused when it carries a client.
    prepare: async (_values, ctx) => {
      const id = Number(ctx.pathParams.id);
      const res = await ctx.call({ path: `/api/bookings/${id}`, method: 'GET' });
      const booking =
        res.status === 200 && res.data && typeof res.data === 'object'
          ? (res.data as { booking?: { ClientID?: number | null } }).booking
          : undefined;
      if (!booking) throw new Error('الحجز غير موجود');
      if (booking.ClientID !== null && booking.ClientID !== undefined) {
        throw new Error('هذا الحجز مربوط بعميل؛ ألغِه من شاشة الحجوزات');
      }
      return {};
    },
    checks: [{ kind: 'active_branch' }],
    scope: 'branch',
    risk: 'write',
    requiresApproval: false,
    shiftRequired: false,
    serviceAdminOnly: true,
    useCase: 'إلغاء حجز بالاسم فقط، بدون عميل',
  },
];
