/**
 * Route adapters for the cashier write tools. Same rule as the read loaders: the route's own
 * handler is what runs, with its own permission checks and serialisation.
 */
import 'server-only';
import type { AgentToolRouteModule } from '../types';

export const CASHIER_WRITE_ROUTE_LOADERS: Readonly<
  Record<string, () => Promise<AgentToolRouteModule>>
> = {
  booking_create: async () => {
    const mod = await import('@/app/api/bookings/route');
    return { POST: (request) => mod.POST(request) };
  },
  booking_confirm: async () => {
    const mod = await import('@/app/api/bookings/[id]/route');
    return {
      PATCH: (request, params) =>
        mod.PATCH(request, { params: Promise.resolve({ id: params.id ?? '' }) }),
    };
  },
  booking_cancel: async () => {
    const mod = await import('@/app/api/bookings/[id]/route');
    return {
      PATCH: (request, params) =>
        mod.PATCH(request, { params: Promise.resolve({ id: params.id ?? '' }) }),
    };
  },
  booking_arrive: async () => {
    const mod = await import('@/app/api/operations/bookings/[id]/arrive/route');
    return {
      POST: (request, params) =>
        mod.POST(request, { params: Promise.resolve({ id: params.id ?? '' }) }),
    };
  },
  queue_cancel: async () => {
    const mod = await import('@/app/api/queue/[id]/route');
    return {
      PATCH: (request, params) =>
        mod.PATCH(request, { params: Promise.resolve({ id: params.id ?? '' }) }),
    };
  },
};
