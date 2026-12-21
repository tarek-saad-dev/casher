/**
 * Route adapters for the report and reference reads.
 */
import 'server-only';
import type { AgentToolRouteModule } from '../types';

export const CASHIER_REPORT_ROUTE_LOADERS: Readonly<
  Record<string, () => Promise<AgentToolRouteModule>>
> = {
  report_expenses_monthly: async () => {
    const mod = await import('@/app/api/reports/expenses/monthly/route');
    return { GET: async (request) => (await mod.GET(request)) as unknown as Response };
  },
  report_employee_advances: async () => {
    const mod = await import('@/app/api/reports/expenses/employee-advances/route');
    return { GET: async (request) => (await mod.GET(request)) as unknown as Response };
  },
  report_employee_services: async () => {
    const mod = await import('@/app/api/reports/employee-services/route');
    return { GET: async (request) => (await mod.GET(request)) as unknown as Response };
  },
  treasury_movements: async () => {
    const mod = await import('@/app/api/treasury/movements/route');
    return { GET: async (request) => (await mod.GET(request)) as unknown as Response };
  },
  treasury_reconciliation_read: async () => {
    const mod = await import('@/app/api/treasury/reconciliation/route');
    return { GET: async (request) => (await mod.GET(request)) as unknown as Response };
  },
  treasury_current: async () => {
    const mod = await import('@/app/api/treasury/current/route');
    return { GET: async (request) => (await mod.GET(request)) as unknown as Response };
  },
  treasury_hold_breakdown: async () => {
    const mod = await import('@/app/api/treasury/hold-breakdown/route');
    return { GET: async (request) => (await mod.GET(request)) as unknown as Response };
  },
  treasury_invoice_reconciliation: async () => {
    const mod = await import('@/app/api/treasury/invoice-reconciliation/route');
    return { GET: async (request) => (await mod.GET(request)) as unknown as Response };
  },
  treasury_receipt_audit: async () => {
    const mod = await import('@/app/api/treasury/receipt-audit/route');
    return { GET: async (request) => (await mod.GET(request)) as unknown as Response };
  },
  treasury_deduction_offset_review: async () => {
    const mod = await import('@/app/api/treasury/deduction-offset-review/route');
    return { GET: async (request) => (await mod.GET(request)) as unknown as Response };
  },
  report_partners: async () => {
    const mod = await import('@/app/api/admin/reports/partners/route');
    return { GET: async (request) => (await mod.GET(request)) as unknown as Response };
  },
  report_partner_expense_details: async () => {
    const mod = await import('@/app/api/admin/reports/partners/expense-category-details/route');
    return { GET: async (request) => (await mod.GET(request)) as unknown as Response };
  },
  report_partner_store_income: async () => {
    const mod = await import('@/app/api/admin/reports/partners/store-income-details/route');
    return { GET: async (request) => (await mod.GET(request)) as unknown as Response };
  },
  report_employee_monthly_revenue: async () => {
    const mod = await import('@/app/api/admin/reports/employee-monthly-work-revenue/route');
    return { GET: async (request) => (await mod.GET(request)) as unknown as Response };
  },
  hr_employee_monthly_sheet: async () => {
    const mod = await import('@/app/api/admin/hr/employee-monthly-sheet/route');
    return { GET: async (request) => (await mod.GET(request)) as unknown as Response };
  },
  hr_employee_monthly_report: async () => {
    const mod = await import('@/app/api/admin/hr/employee-monthly-report/route');
    return { GET: async (request) => (await mod.GET(request)) as unknown as Response };
  },
  employee_attendance_history: async () => {
    const mod = await import('@/app/api/employees/attendance/route');
    return { GET: async (request) => (await mod.GET(request)) as unknown as Response };
  },
  shift_history: async () => {
    const mod = await import('@/app/api/shift/history/route');
    return { GET: async () => (await mod.GET()) as unknown as Response };
  },
  business_days_list: async () => {
    const mod = await import('@/app/api/business-days/route');
    return { GET: async (request) => (await mod.GET(request)) as unknown as Response };
  },
  day_summary: async () => {
    const mod = await import('@/app/api/day/summary/route');
    return { GET: async (request) => (await mod.GET(request)) as unknown as Response };
  },
  loyalty_stats: async () => {
    const mod = await import('@/app/api/loyalty/stats/route');
    return { GET: async (request) => (await mod.GET(request)) as unknown as Response };
  },
  loyalty_tiers: async () => {
    const mod = await import('@/app/api/loyalty/tiers/route');
    return { GET: async (request) => (await mod.GET(request)) as unknown as Response };
  },
  loyalty_ledger: async () => {
    const mod = await import('@/app/api/loyalty/ledger/route');
    return { GET: async (request) => (await mod.GET(request)) as unknown as Response };
  },
  loyalty_client_read: async () => {
    const mod = await import('@/app/api/loyalty/client/[clientId]/route');
    return { GET: async (request, params) => (await mod.GET(request, { params: Promise.resolve({ clientId: params.clientId ?? '' }) })) as unknown as Response };
  },
  inventory_branch: async () => {
    const mod = await import('@/app/api/inventory/branch/route');
    return { GET: async () => (await mod.GET()) as unknown as Response };
  },
  inventory_transfers: async () => {
    const mod = await import('@/app/api/inventory/transfers/route');
    return { GET: async () => (await mod.GET()) as unknown as Response };
  },
  inventory_policy_read: async () => {
    const mod = await import('@/app/api/admin/inventory/policy/route');
    return { GET: async () => (await mod.GET()) as unknown as Response };
  },
  store_inventory: async () => {
    const mod = await import('@/app/api/admin/store/inventory/route');
    return { GET: async () => (await mod.GET()) as unknown as Response };
  },
  store_categories_read: async () => {
    const mod = await import('@/app/api/admin/store/categories/route');
    return { GET: async () => (await mod.GET()) as unknown as Response };
  },
  booking_settings_read: async () => {
    const mod = await import('@/app/api/admin/booking-settings/route');
    return { GET: async () => (await mod.GET()) as unknown as Response };
  },
  queue_settings_read: async () => {
    const mod = await import('@/app/api/queue/settings/route');
    return { GET: async () => (await mod.GET()) as unknown as Response };
  },
  cut_club_referrals: async () => {
    const mod = await import('@/app/api/admin/cut-club/referrals/route');
    return { GET: async (request) => (await mod.GET(request)) as unknown as Response };
  },
  cut_club_referral_programs: async () => {
    const mod = await import('@/app/api/admin/cut-club/referrals/programs/route');
    return { GET: async () => (await mod.GET()) as unknown as Response };
  },
  cut_club_referral_analytics: async () => {
    const mod = await import('@/app/api/admin/cut-club/referrals/programs/analytics/route');
    return { GET: async (request) => (await mod.GET(request)) as unknown as Response };
  },
  december_offers_analytics: async () => {
    const mod = await import('@/app/api/admin/offers/december/analytics/route');
    return { GET: async () => (await mod.GET()) as unknown as Response };
  },
  december_offers_participants: async () => {
    const mod = await import('@/app/api/admin/offers/december/participants/route');
    return { GET: async (request) => (await mod.GET(request)) as unknown as Response };
  },
  december_offers_config: async () => {
    const mod = await import('@/app/api/admin/offers/december/config/route');
    return { GET: async () => (await mod.GET()) as unknown as Response };
  },
  employee_profile_read: async () => {
    const mod = await import('@/app/api/admin/employees/[id]/profile/route');
    return { GET: async (request, params) => (await mod.GET(request, { params: Promise.resolve({ id: params.id ?? '' }) })) as unknown as Response };
  },
  employee_schedule_read: async () => {
    const mod = await import('@/app/api/admin/employees/[id]/schedule/route');
    return { GET: async (request, params) => (await mod.GET(request, { params: Promise.resolve({ id: params.id ?? '' }) })) as unknown as Response };
  },
  employee_days_off_read: async () => {
    const mod = await import('@/app/api/admin/employees/[id]/days-off/route');
    return { GET: async (request, params) => (await mod.GET(request, { params: Promise.resolve({ id: params.id ?? '' }) })) as unknown as Response };
  },
  employee_compensation_read: async () => {
    const mod = await import('@/app/api/admin/employees/[id]/compensation/route');
    return { GET: async (request, params) => (await mod.GET(request, { params: Promise.resolve({ id: params.id ?? '' }) })) as unknown as Response };
  },
};
