/**
 * Route adapters for the staff-user tools. Same rule as every other loader: the route's own handler
 * runs, with its own checks.
 */
import 'server-only';
import type { AgentToolRouteModule } from '../types';

export const USER_ADMIN_ROUTE_LOADERS: Readonly<
  Record<string, () => Promise<AgentToolRouteModule>>
> = {
  user_create: async () => {
    const mod = await import('@/app/api/users/route');
    return { POST: (request) => mod.POST(request) };
  },
  user_update: async () => {
    const mod = await import('@/app/api/users/[id]/route');
    return {
      PUT: (request, params) =>
        mod.PUT(request, { params: Promise.resolve({ id: params.id ?? '' }) }),
    };
  },
  user_restore: async () => {
    const mod = await import('@/app/api/users/[id]/restore/route');
    return {
      POST: (request, params) =>
        mod.POST(request, { params: Promise.resolve({ id: params.id ?? '' }) }),
    };
  },
  user_delete: async () => {
    const mod = await import('@/app/api/users/[id]/route');
    return {
      DELETE: (request, params) =>
        mod.DELETE(request, { params: Promise.resolve({ id: params.id ?? '' }) }),
    };
  },
};
