/**
 * Route adapters for the partner administration tools. Same rule as every other loader: the route's
 * own handler runs, with its own checks.
 */
import 'server-only';
import type { AgentToolRouteModule } from '../types';

export const PARTNER_ADMIN_ROUTE_LOADERS: Readonly<
  Record<string, () => Promise<AgentToolRouteModule>>
> = {
  partner_shares_list: async () => {
    const mod = await import('@/app/api/admin/partners/shares/route');
    return { GET: (request) => mod.GET(request) };
  },
  partner_share_create: async () => {
    const mod = await import('@/app/api/admin/partners/shares/route');
    return { POST: (request) => mod.POST(request) };
  },
  partner_share_update: async () => {
    const mod = await import('@/app/api/admin/partners/shares/route');
    return { PATCH: (request) => mod.PATCH(request) };
  },
  partner_share_end: async () => {
    const mod = await import('@/app/api/admin/partners/shares/route');
    return { DELETE: (request) => mod.DELETE(request) };
  },
  admin_partners_overrides_save: async () => {
    const mod = await import('@/app/api/admin/reports/partners-overrides/route');
    return { PUT: (request) => mod.PUT(request) };
  },
  partner_fee_get: async () => {
    const mod = await import('@/app/api/admin/partners/fee/route');
    return { GET: (request) => mod.GET(request) };
  },
  partner_fee_set: async () => {
    const mod = await import('@/app/api/admin/partners/fee/route');
    return { POST: (request) => mod.POST(request) };
  },
};
