/**
 * Route adapters for the cashier scope. Same rule as the manager scope: the tool calls the route's
 * own GET, so the route's checks, tenant guards and serialisation all run.
 */
import 'server-only';
import type { AgentToolRouteModule } from '../types';

export const CASHIER_AGENT_TOOL_ROUTE_LOADERS: Readonly<
  Record<string, () => Promise<AgentToolRouteModule>>
> = {
  cashier_branch_active: async () => {
    const mod = await import('@/app/api/branches/active/route');
    return { GET: () => mod.GET() };
  },
  cashier_my_access: async () => {
    const mod = await import('@/app/api/permissions/my-access/route');
    return { GET: () => mod.GET() };
  },
  cashier_day_status: async () => {
    const mod = await import('@/app/api/day/route');
    return { GET: () => mod.GET() };
  },
  cashier_current_shift: async () => {
    const mod = await import('@/app/api/shift/route');
    return { GET: () => mod.GET() };
  },
  cashier_team_attendance: async () => {
    const mod = await import('@/app/api/pos/team-attendance/route');
    return { GET: (request) => mod.GET(request) };
  },
  cashier_operations_overview: async () => {
    const mod = await import('@/app/api/operations/overview/route');
    return { GET: () => mod.GET() };
  },
  cashier_flow_board: async () => {
    const mod = await import('@/app/api/operations/flow-board/route');
    return { GET: (request) => mod.GET(request) };
  },
  cashier_queue: async () => {
    const mod = await import('@/app/api/queue/route');
    return { GET: (request) => mod.GET(request) };
  },
  cashier_bookings: async () => {
    const mod = await import('@/app/api/bookings/route');
    return { GET: (request) => mod.GET(request) };
  },
  cashier_sales_today: async () => {
    const mod = await import('@/app/api/sales/today/route');
    return { GET: (request) => mod.GET(request) };
  },
  cashier_recent_invoices: async () => {
    const mod = await import('@/app/api/sales/recent-invoices/route');
    return { GET: (request) => mod.GET(request) };
  },
  cashier_customer_lookup: async () => {
    const mod = await import('@/app/api/customers/lookup-phone/route');
    return { GET: (request) => mod.GET(request) };
  },
  cashier_services: async () => {
    const mod = await import('@/app/api/services/route');
    return { GET: (request) => mod.GET(request) };
  },
  cashier_packages: async () => {
    const mod = await import('@/app/api/packages/route');
    return { GET: (request) => mod.GET(request) };
  },
  cashier_shift_definitions: async () => {
    const mod = await import('@/app/api/shift/definitions/route');
    return { GET: () => mod.GET() };
  },
  cashier_loyalty_clients: async () => {
    const mod = await import('@/app/api/loyalty/clients/route');
    return { GET: (request) => mod.GET(request) };
  },
  cashier_client_inventory: async () => {
    const mod = await import('@/app/api/pos/client-inventory/route');
    return { GET: (request) => mod.GET(request) };
  },
  cashier_treasury_balance: async () => {
    const mod = await import('@/app/api/treasury/balance/route');
    return { GET: () => mod.GET() };
  },
  cashier_treasury_daily_summary: async () => {
    const mod = await import('@/app/api/treasury/daily-summary/route');
    return { GET: (request) => mod.GET(request) };
  },
  cashier_shift_summary: async () => {
    const mod = await import('@/app/api/shift/summary/route');
    return { GET: (request) => mod.GET(request) };
  },
  cashier_barber_availability: async () => {
    const mod = await import('@/app/api/bookings/estimate/route');
    return { POST: (request) => mod.POST(request) };
  },
  cashier_customer_search: async () => {
    const mod = await import('@/app/api/customers/route');
    return { GET: (request) => mod.GET(request) };
  },
  cashier_payment_methods: async () => {
    const mod = await import('@/app/api/payment-methods/route');
    return { GET: () => mod.GET() };
  },
  cashier_expense_categories: async () => {
    const mod = await import('@/app/api/expenses/categories/route');
    return { GET: () => mod.GET() };
  },
  cashier_employees: async () => {
    const mod = await import('@/app/api/employees/route');
    return { GET: (request) => mod.GET(request) };
  },
  employee_ledger_read: async () => {
    const mod = await import('@/app/api/admin/hr/employee-ledger/route');
    return { GET: (request) => mod.GET(request) };
  },
  employee_ledger_summary: async () => {
    const mod = await import('@/app/api/admin/hr/employee-ledger/summary/route');
    return { GET: (request) => mod.GET(request) };
  },
  payroll_readiness: async () => {
    const mod = await import('@/app/api/admin/hr/daily-payroll/readiness/route');
    return { GET: (request) => mod.GET(request) };
  },
};
