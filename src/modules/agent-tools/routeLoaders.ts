/**
 * Route adapters.
 *
 * Each entry loads one existing route module and normalises its handler signature to
 * `AgentToolRouteInvoker`. The imports are static strings so the bundler resolves them; nothing is
 * imported until a tool is actually called.
 *
 * The adapter never re-implements a handler: it calls the route's own GET, so the route's own
 * permission checks, tenant guards and serialisation all run exactly as they do for the browser.
 */
import 'server-only';
import type { AgentToolRouteModule } from './types';

export const AGENT_TOOL_ROUTE_LOADERS: Readonly<
  Record<string, () => Promise<AgentToolRouteModule>>
> = {
  admin_branches_list: async () => {
    const mod = await import('@/app/api/admin/branches/route');
    return { GET: () => mod.GET() };
  },
  admin_branch_readiness: async () => {
    const mod = await import('@/app/api/admin/branches/[id]/readiness/route');
    return {
      GET: (request, params) =>
        mod.GET(request, { params: Promise.resolve({ id: params.id ?? '' }) }),
    };
  },
  day_history_list: async () => {
    const mod = await import('@/app/api/day/history/route');
    return { GET: () => mod.GET() };
  },
  admin_full_day_report: async () => {
    const mod = await import('@/app/api/admin/reports/full-day/route');
    return { GET: (request) => mod.GET(request) };
  },
  reports_monthly: async () => {
    const mod = await import('@/app/api/reports/monthly/route');
    return { GET: (request) => mod.GET(request) };
  },
  treasury_group_daily: async () => {
    const mod = await import('@/app/api/treasury/group-daily/route');
    return { GET: (request) => mod.GET(request) };
  },
  treasury_period_summary: async () => {
    const mod = await import('@/app/api/treasury/period-summary/route');
    return { GET: (request) => mod.GET(request) };
  },
  payroll_daily: async () => {
    const mod = await import('@/app/api/payroll/daily/route');
    return { GET: (request) => mod.GET(request) };
  },
  payroll_monthly: async () => {
    const mod = await import('@/app/api/payroll/monthly/route');
    return { GET: (request) => mod.GET(request) };
  },
  admin_hr_daily_payroll_readiness: async () => {
    const mod = await import('@/app/api/admin/hr/daily-payroll/readiness/route');
    return { GET: (request) => mod.GET(request) };
  },
  admin_hr_employee_ledger: async () => {
    const mod = await import('@/app/api/admin/hr/employee-ledger/route');
    return { GET: (request) => mod.GET(request) };
  },
  admin_attendance_list: async () => {
    const mod = await import('@/app/api/admin/attendance/route');
    return { GET: (request) => mod.GET(request) };
  },
  admin_hr_employee_monthly_sheet: async () => {
    const mod = await import('@/app/api/admin/hr/employee-monthly-sheet/route');
    return { GET: (request) => mod.GET(request) };
  },
  admin_partners_real_report: async () => {
    const mod = await import('@/app/api/admin/reports/partners-real/route');
    return { GET: (request) => mod.GET(request) };
  },
  admin_partners_overrides_list: async () => {
    const mod = await import('@/app/api/admin/reports/partners-overrides/route');
    return { GET: (request) => mod.GET(request) };
  },
  admin_audit_log_list: async () => {
    const mod = await import('@/app/api/admin/audit-log/route');
    return { GET: (request) => mod.GET(request) };
  },
  admin_approvals_list: async () => {
    const mod = await import('@/app/api/admin/approvals/route');
    return { GET: (request) => mod.GET(request) };
  },
  admin_inventory_dashboard: async () => {
    const mod = await import('@/app/api/admin/inventory/dashboard/route');
    return { GET: () => mod.GET() };
  },
  admin_hr_late_deduction_cases: async () => {
    const mod = await import('@/app/api/admin/hr/late-deduction/cases/route');
    return { GET: (request) => mod.GET(request) };
  },
  admin_store_stats: async () => {
    const mod = await import('@/app/api/admin/store/stats/route');
    return { GET: () => mod.GET() };
  },
};

export async function loadAgentToolRoute(name: string): Promise<AgentToolRouteModule> {
  const loader = AGENT_TOOL_ROUTE_LOADERS[name];
  if (!loader) throw new Error(`No route loader registered for agent tool "${name}"`);
  return loader();
}
