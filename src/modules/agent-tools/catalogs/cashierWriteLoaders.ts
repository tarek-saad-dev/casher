/**
 * Route adapters for the cashier write tools. Same rule as the read loaders: the route's own
 * handler is what runs, with its own permission checks and serialisation.
 */
import 'server-only';
import type { AgentToolRouteModule } from '../types';

export const CASHIER_WRITE_ROUTE_LOADERS: Readonly<
  Record<string, () => Promise<AgentToolRouteModule>>
> = {
  booking_arrive: async () => {
    const mod = await import('@/app/api/operations/bookings/[id]/arrive/route');
    return {
      POST: (request, params) =>
        mod.POST(request, { params: Promise.resolve({ id: params.id ?? '' }) }),
    };
  },
};
