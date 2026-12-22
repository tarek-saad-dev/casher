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
      { name: 'proId', type: 'integer', required: true, minimum: 1, description: 'Service id, recorded on the booking' },
      { name: 'bookingDate', type: 'date', required: true, description: 'Booking date (YYYY-MM-DD)' },
      { name: 'startTime', type: 'string', required: true, maxLength: 8, description: 'Start time HH:MM' },
      { name: 'displayName', type: 'string', required: true, maxLength: 100, description: 'Name to show on the booking' },
    ],
    // No clientId, clientPhone or clientName is ever sent: the route inserts ClientID NULL and the
    // name lives in Notes. Unknown keys are rejected by the validator, so a caller cannot add one.
    bodyMap: (values) => ({
      empId: Number(values.empId),
      bookingDate: values.bookingDate,
      startTime: values.startTime,
      source: 'admin',
      services: [{ proId: Number(values.proId) }],
      notes: `${ANONYMOUS_BOOKING_NOTE_PREFIX}${values.displayName}`,
    }),
    checks: [{ kind: 'active_branch' }],
    scope: 'branch',
    risk: 'write',
    requiresApproval: false,
    // The route has no shift gate, a booking moves no money, and the POS books without a shift. The
    // bridge cannot open a shift for itself (that is a write too), so requiring one here would make
    // "book زياد at nine" fail whenever the owner is not already clocked in at the POS.
    shiftRequired: false,
    serviceAdminOnly: true,
    useCase: 'حجز موعد باسم فقط، بدون رقم هاتف وبدون إنشاء عميل',
  },
];
