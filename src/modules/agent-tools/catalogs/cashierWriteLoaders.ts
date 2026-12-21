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
  sale_create: async () => {
    const mod = await import('@/app/api/sales/route');
    return { POST: (request) => mod.POST(request) };
  },
  expense_create: async () => {
    const mod = await import('@/app/api/expenses/route');
    return { POST: (request) => mod.POST(request) };
  },
  income_create: async () => {
    const mod = await import('@/app/api/incomes/route');
    return { POST: (request) => mod.POST(request) };
  },
  deduction_create: async () => {
    const mod = await import('@/app/api/deductions/route');
    return { POST: (request) => mod.POST(request) };
  },
  purchase_create: async () => {
    const mod = await import('@/app/api/purchases/route');
    return { POST: (request) => mod.POST(request) };
  },
  treasury_transfer: async () => {
    const mod = await import('@/app/api/treasury/transfer/route');
    return { POST: (request) => mod.POST(request) };
  },
  tip_create: async () => {
    const mod = await import('@/app/api/pos/tips/route');
    return { POST: (request) => mod.POST(request) };
  },
  payroll_daily_generate: async () => {
    const mod = await import('@/app/api/payroll/daily/generate/route');
    return { POST: (request) => mod.POST(request) };
  },
  customer_create: async () => {
    const mod = await import('@/app/api/customers/route');
    return { POST: (request) => mod.POST(request) };
  },
  service_create: async () => {
    const mod = await import('@/app/api/services/route');
    return { POST: (request) => mod.POST(request) };
  },
  service_update: async () => {
    const mod = await import('@/app/api/services/[id]/route');
    return {
      PUT: (request, params) =>
        mod.PUT(request, { params: Promise.resolve({ id: params.id ?? '' }) }),
    };
  },
  service_delete: async () => {
    const mod = await import('@/app/api/services/[id]/route');
    return {
      DELETE: (request, params) =>
        mod.DELETE(request, { params: Promise.resolve({ id: params.id ?? '' }) }),
    };
  },
  package_create: async () => {
    const mod = await import('@/app/api/packages/route');
    return { POST: (request) => mod.POST(request) };
  },
  package_update: async () => {
    const mod = await import('@/app/api/packages/[id]/route');
    return {
      PUT: (request, params) =>
        mod.PUT(request, { params: Promise.resolve({ id: params.id ?? '' }) }),
    };
  },
  package_delete: async () => {
    const mod = await import('@/app/api/packages/[id]/route');
    return {
      DELETE: (request, params) =>
        mod.DELETE(request, { params: Promise.resolve({ id: params.id ?? '' }) }),
    };
  },
  store_item_create: async () => {
    const mod = await import('@/app/api/admin/store/items/route');
    return { POST: (request) => mod.POST(request) };
  },
  store_item_update: async () => {
    const mod = await import('@/app/api/admin/store/items/[id]/route');
    return {
      PATCH: (request, params) =>
        mod.PATCH(request, { params: Promise.resolve({ id: params.id ?? '' }) }),
    };
  },
  store_item_delete: async () => {
    const mod = await import('@/app/api/admin/store/items/[id]/route');
    return {
      DELETE: (request, params) =>
        mod.DELETE(request, { params: Promise.resolve({ id: params.id ?? '' }) }),
    };
  },
  sale_delete: async () => {
    const mod = await import('@/app/api/sales/[id]/route');
    return {
      DELETE: (request, params) =>
        mod.DELETE(request, { params: Promise.resolve({ id: params.id ?? '' }) }),
    };
  },
  day_close: async () => {
    const mod = await import('@/app/api/day/close/route');
    return { POST: (request) => mod.POST(request) };
  },
  payroll_close: async () => {
    const mod = await import('@/app/api/admin/hr/daily-payroll/close/route');
    return { POST: (request) => mod.POST(request) };
  },
};
