/**
 * Cashier write tools.
 *
 * Same contract as the reads: each tool wraps a route that already exists and already runs its own
 * branch gate, and the bridge adds only what a service caller needs on top — an explicit shift, the
 * token's write grant, and one audit row.
 *
 * `requiresApproval` marks the writes the owner has said must not run without his word in the
 * conversation: anything that moves money, changes a price, changes a permission or deletes. The
 * bridge refuses those unless the token names them in `approvedWrites`, so enabling one is a config
 * change a person makes, not a side effect of shipping a tool.
 */
import type { AgentToolDefinition } from '../types';

export const CASHIER_WRITE_TOOL_CATALOG: readonly AgentToolDefinition[] = [
  {
    name: 'booking_create',
    title: 'إنشاء حجز',
    description: 'Create a booking for a client with a barber, a date and a start time.',
    method: 'POST',
    routePath: '/api/bookings',
    routeModule: '@/app/api/bookings/route',
    pathParams: [],
    query: [],
    body: [
      { name: 'clientId', type: 'integer', required: true, minimum: 1, description: 'Client id' },
      { name: 'empId', type: 'integer', required: true, minimum: 1, description: 'Barber (employee) id' },
      { name: 'bookingDate', type: 'date', required: true, description: 'Booking date (YYYY-MM-DD)' },
      { name: 'startTime', type: 'string', required: true, maxLength: 8, description: 'Start time HH:MM' },
      { name: 'endTime', type: 'string', required: false, maxLength: 8, description: 'End time HH:MM' },
      { name: 'proId', type: 'integer', required: false, minimum: 1, description: 'Service id, recorded on the booking' },
      { name: 'notes', type: 'string', required: false, maxLength: 200, description: 'Notes' },
    ],
    bodyMap: (values) => {
      const body: Record<string, unknown> = {
        clientId: Number(values.clientId),
        empId: Number(values.empId),
        bookingDate: values.bookingDate,
        startTime: values.startTime,
        source: 'phone',
      };
      if (values.endTime) body.endTime = values.endTime;
      if (values.notes) body.notes = values.notes;
      if (values.proId) body.services = [{ proId: Number(values.proId) }];
      return body;
    },
    checks: [{ kind: 'active_branch' }],
    scope: 'branch',
    risk: 'write',
    requiresApproval: false,
    useCase: 'حجز موعد لعميل',
  },
  {
    name: 'booking_confirm',
    title: 'تأكيد حجز',
    description: 'Confirm a pending booking so it can be arrived and queued.',
    method: 'PATCH',
    routePath: '/api/bookings/[id]',
    routeModule: '@/app/api/bookings/[id]/route',
    pathParams: [
      { name: 'id', type: 'integer', required: true, minimum: 1, description: 'Booking id' },
    ],
    query: [],
    body: [],
    bodyMap: () => ({ action: 'confirm' }),
    checks: [{ kind: 'active_branch' }],
    scope: 'branch',
    risk: 'write',
    requiresApproval: false,
    useCase: 'تأكيد حجز معلّق',
  },
  {
    name: 'booking_cancel',
    title: 'إلغاء حجز',
    description: 'Cancel a booking with a reason, and release its slot.',
    method: 'PATCH',
    routePath: '/api/bookings/[id]',
    routeModule: '@/app/api/bookings/[id]/route',
    pathParams: [
      { name: 'id', type: 'integer', required: true, minimum: 1, description: 'Booking id' },
    ],
    query: [],
    body: [
      { name: 'cancelReason', type: 'string', required: false, maxLength: 200, description: 'Why it was cancelled' },
    ],
    bodyMap: (values) => ({
      action: 'cancel',
      ...(values.cancelReason ? { cancelReason: values.cancelReason } : {}),
    }),
    checks: [{ kind: 'active_branch' }],
    scope: 'branch',
    risk: 'write',
    requiresApproval: false,
    useCase: 'إلغاء حجز',
  },
  {
    name: 'booking_arrive',
    title: 'تسجيل وصول حجز',
    description:
      'Mark a booking as arrived and place it in the branch queue with its reserved priority.',
    method: 'POST',
    routePath: '/api/operations/bookings/[id]/arrive',
    routeModule: '@/app/api/operations/bookings/[id]/arrive/route',
    pathParams: [
      { name: 'id', type: 'integer', required: true, minimum: 1, description: 'Booking id' },
    ],
    query: [],
    body: [
      {
        name: 'notes',
        type: 'string',
        required: false,
        maxLength: 200,
        description: 'Optional note recorded on the arrival',
      },
      {
        name: 'priority',
        type: 'integer',
        required: false,
        minimum: 0,
        maximum: 2,
        description: 'Queue priority: 0 normal, 1 reserved booking, 2 manual',
      },
    ],
    checks: [{ kind: 'branch_operation' }],
    scope: 'branch',
    risk: 'write',
    requiresApproval: false,
    useCase: 'تسجيل وصول عميل وحجزه في الطابور',
  },
  {
    name: 'queue_cancel',
    title: 'إلغاء تذكرة طابور',
    description:
      'Cancel a queue ticket so it stops appearing in the branch queue. Only a ticket still waiting, called or arrived can be cancelled.',
    method: 'PATCH',
    routePath: '/api/queue/[id]',
    routeModule: '@/app/api/queue/[id]/route',
    pathParams: [
      { name: 'id', type: 'integer', required: true, minimum: 1, description: 'Queue ticket id' },
    ],
    query: [],
    body: [
      { name: 'notes', type: 'string', required: false, maxLength: 200, description: 'Why it was cancelled' },
    ],
    bodyMap: (values) => ({
      action: 'cancelled',
      ...(values.notes ? { notes: values.notes } : {}),
    }),
    checks: [{ kind: 'branch_operation' }],
    scope: 'branch',
    risk: 'write',
    requiresApproval: false,
    useCase: 'إلغاء تذكرة في الطابور',
  },
];
