/**
 * Route adapters for the admin and operations writes.
 */
import 'server-only';
import type { AgentToolRouteModule } from '../types';

export const CASHIER_ADMIN_WRITE_ROUTE_LOADERS: Readonly<
  Record<string, () => Promise<AgentToolRouteModule>>
> = {
  day_open: async () => {
    const mod = await import('@/app/api/day/open/route');
    return { POST: async () => (await mod.POST()) as unknown as Response };
  },
  shift_open: async () => {
    const mod = await import('@/app/api/shift/open/route');
    return { POST: async (request) => (await mod.POST(request)) as unknown as Response };
  },
  shift_close: async () => {
    const mod = await import('@/app/api/shift/close/route');
    return { POST: async (request) => (await mod.POST(request)) as unknown as Response };
  },
  attendance_save: async () => {
    const mod = await import('@/app/api/employees/attendance/route');
    return { POST: async (request) => (await mod.POST(request)) as unknown as Response };
  },
  attendance_bulk_save: async () => {
    const mod = await import('@/app/api/admin/attendance/bulk/route');
    return { PUT: async (request) => (await mod.PUT(request)) as unknown as Response };
  },
  attendance_work_on_day_off: async () => {
    const mod = await import('@/app/api/admin/attendance/work-on-day-off/route');
    return { POST: async (request) => (await mod.POST(request)) as unknown as Response };
  },
  attendance_auto_absence: async () => {
    const mod = await import('@/app/api/admin/attendance/auto-absence/run/route');
    return { POST: async (request) => (await mod.POST(request)) as unknown as Response };
  },
  expense_update: async () => {
    const mod = await import('@/app/api/expenses/[id]/route');
    return { PUT: async (request, params) => (await mod.PUT(request, { params: Promise.resolve({ id: params.id ?? '' }) })) as unknown as Response };
  },
  expense_delete: async () => {
    const mod = await import('@/app/api/expenses/[id]/route');
    return { DELETE: async (request, params) => (await mod.DELETE(request, { params: Promise.resolve({ id: params.id ?? '' }) })) as unknown as Response };
  },
  income_delete: async () => {
    const mod = await import('@/app/api/incomes/[id]/route');
    return { DELETE: async (request, params) => (await mod.DELETE(request, { params: Promise.resolve({ id: params.id ?? '' }) })) as unknown as Response };
  },
  income_update: async () => {
    const mod = await import('@/app/api/incomes/[id]/route');
    return { PATCH: async (request, params) => (await mod.PATCH(request, { params: Promise.resolve({ id: params.id ?? '' }) })) as unknown as Response };
  },
  booking_reschedule: async () => {
    const mod = await import('@/app/api/operations/bookings/[id]/reschedule/route');
    return { PATCH: async (request, params) => (await mod.PATCH(request, { params: Promise.resolve({ id: params.id ?? '' }) })) as unknown as Response };
  },
  booking_convert: async () => {
    const mod = await import('@/app/api/bookings/[id]/convert/route');
    return { POST: async (request, params) => (await mod.POST(request, { params: Promise.resolve({ id: params.id ?? '', paymentMethodId: params.paymentMethodId ?? '' }) })) as unknown as Response };
  },
  queue_create: async () => {
    const mod = await import('@/app/api/operations/queue/create/route');
    return { POST: async (request) => (await mod.POST(request)) as unknown as Response };
  },
  queue_quick_add: async () => {
    const mod = await import('@/app/api/operations/queue/quick/route');
    return { POST: async () => (await mod.POST()) as unknown as Response };
  },
  queue_announce: async () => {
    const mod = await import('@/app/api/operations/queue/[id]/announce/route');
    return { POST: async (request, params) => (await mod.POST(request, { params: Promise.resolve({ id: params.id ?? '' }) })) as unknown as Response };
  },
  customer_update: async () => {
    const mod = await import('@/app/api/customers/[id]/route');
    return { PATCH: async (request, params) => (await mod.PATCH(request, { params: Promise.resolve({ id: params.id ?? '' }) })) as unknown as Response };
  },
  loyalty_adjust: async () => {
    const mod = await import('@/app/api/loyalty/adjust/route');
    return { POST: async (request) => (await mod.POST(request)) as unknown as Response };
  },
  store_category_create: async () => {
    const mod = await import('@/app/api/admin/store/categories/route');
    return { POST: async (request) => (await mod.POST(request)) as unknown as Response };
  },
  service_category_create: async () => {
    const mod = await import('@/app/api/services/categories/route');
    return { POST: async (request) => (await mod.POST(request)) as unknown as Response };
  },
  service_category_reorder: async () => {
    const mod = await import('@/app/api/services/categories/reorder/route');
    return { PUT: async (request) => (await mod.PUT(request)) as unknown as Response };
  },
  whatsapp_inbox_send: async () => {
    const mod = await import('@/app/api/admin/whatsapp/inbox/[id]/send/route');
    return { POST: async (request, params) => (await mod.POST(request, { params: Promise.resolve({ id: params.id ?? '' }) })) as unknown as Response };
  },
  whatsapp_campaign_create: async () => {
    const mod = await import('@/app/api/admin/whatsapp/campaigns/route');
    return { POST: async (request) => (await mod.POST(request)) as unknown as Response };
  },
  whatsapp_campaign_start: async () => {
    const mod = await import('@/app/api/admin/whatsapp/campaigns/[id]/start/route');
    return { POST: async (request, params) => (await mod.POST(request, { params: Promise.resolve({ id: params.id ?? '' }) })) as unknown as Response };
  },
  whatsapp_campaign_cancel: async () => {
    const mod = await import('@/app/api/admin/whatsapp/campaigns/[id]/cancel/route');
    return { POST: async (request, params) => (await mod.POST(request, { params: Promise.resolve({ id: params.id ?? '' }) })) as unknown as Response };
  },
  payroll_targets_generate: async () => {
    const mod = await import('@/app/api/payroll/daily/targets/generate/route');
    return { POST: async (request) => (await mod.POST(request)) as unknown as Response };
  },
  hr_nightly_close: async () => {
    const mod = await import('@/app/api/admin/hr/nightly-close/route');
    return { POST: async (request) => (await mod.POST(request)) as unknown as Response };
  },
  payroll_bulk_close_range: async () => {
    const mod = await import('@/app/api/admin/hr/daily-payroll/bulk-close-range/route');
    return { POST: async (request) => (await mod.POST(request)) as unknown as Response };
  },
};
