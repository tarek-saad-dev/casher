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
];
