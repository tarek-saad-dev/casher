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
      services: bookingServiceIds(values).map((proId) => ({ proId })),
      ...(values.displayName
        ? { notes: `${ANONYMOUS_BOOKING_NOTE_PREFIX}${values.displayName}` }
        : {}),
    }),
    checks: [{ kind: 'active_branch' }],
    scope: 'branch',
    risk: 'write',
    requiresApproval: false,
    prepare: async (values) => {
      if (bookingServiceIds(values).length === 0) {
        throw new Error('serviceIds or proId is required');
      }
      return values;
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
