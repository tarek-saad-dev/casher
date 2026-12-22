/**
 * Route adapters for the service-token-only tools. Same rule as every other loader: the route's own
 * handler runs, with its own checks.
 */
import 'server-only';
import type { AgentToolRouteModule } from '../types';

export const SERVICE_ADMIN_ROUTE_LOADERS: Readonly<
  Record<string, () => Promise<AgentToolRouteModule>>
> = {
  booking_create_anonymous: async () => {
    const mod = await import('@/app/api/bookings/route');
    return { POST: (request) => mod.POST(request) };
  },
};
