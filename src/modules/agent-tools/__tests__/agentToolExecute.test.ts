import { describe, expect, it, vi } from 'vitest';
import { executeAgentTool, AgentToolTurnBudget, type AgentToolExecuteDeps } from '../execute';
import type { AgentToolAuditEntry } from '../audit';
import type { AgentToolRouteModule } from '../types';
import type { AgentToolGateResult } from '../permissionGate';

const allowed: AgentToolGateResult = {
  ok: true,
  caller: { userId: 7, userName: 'manager', tenantId: 'tenant-1', branchId: 3 },
};

const denied: AgentToolGateResult = {
  ok: false,
  status: 403,
  code: 'BRANCH_OPERATION_FORBIDDEN',
  message: 'غير مصرح',
};

const baseCtx = {
  origin: 'https://casher.test',
  headers: new Headers({ cookie: 'session=abc' }),
  requestId: 'req-1',
};

function harness(overrides: Partial<AgentToolExecuteDeps> = {}) {
  const audit = vi.fn(async (_entry: AgentToolAuditEntry) => {});
  const deps: AgentToolExecuteDeps = {
    enabled: () => true,
    checkAccess: async () => allowed,
    loadRoute: async () => ({ GET: async () => Response.json({ ok: true }) }),
    audit,
    now: (() => {
      let tick = 0;
      return () => (tick += 5);
    })(),
    ...overrides,
  };
  return { deps, audit };
}

describe('executeAgentTool', () => {
  it('refuses every call while the flag is off, and still audits it', async () => {
    const { deps, audit } = harness({ enabled: () => false });
    const result = await executeAgentTool('admin_branches_list', {}, baseCtx, deps);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('AGENT_TOOLS_DISABLED');
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit.mock.calls[0][0]).toMatchObject({ status: 'disabled', tool: 'admin_branches_list' });
  });

  it('refuses an unknown tool name', async () => {
    const { deps } = harness();
    const result = await executeAgentTool('drop_everything', {}, baseCtx, deps);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('UNKNOWN_TOOL');
      expect(result.status).toBe(404);
    }
  });

  it('refuses invalid input before the gate runs', async () => {
    const checkAccess = vi.fn(async () => allowed);
    const { deps, audit } = harness({ checkAccess });
    const result = await executeAgentTool('admin_branch_readiness', {}, baseCtx, deps);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('INVALID_INPUT');
    expect(checkAccess).not.toHaveBeenCalled();
    expect(audit.mock.calls[0][0]).toMatchObject({ status: 'invalid_input' });
  });

  it('refuses when the permission gate denies, without touching the route', async () => {
    const loadRoute = vi.fn(async (): Promise<AgentToolRouteModule> => ({
      GET: async () => Response.json({ ok: true }),
    }));
    const { deps, audit } = harness({ checkAccess: async () => denied, loadRoute });
    const result = await executeAgentTool('admin_attendance_list', { date: '2026-12-21' }, baseCtx, deps);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(403);
      expect(result.code).toBe('BRANCH_OPERATION_FORBIDDEN');
    }
    expect(loadRoute).not.toHaveBeenCalled();
    expect(audit.mock.calls[0][0]).toMatchObject({ status: 'denied', errorCode: 'BRANCH_OPERATION_FORBIDDEN' });
  });

  it('calls the real route with the caller headers and validated query', async () => {
    const seen: { url: string; cookie: string | null; params: Record<string, string> } = {
      url: '',
      cookie: null,
      params: {},
    };
    const { deps, audit } = harness({
      loadRoute: async () => ({
        GET: async (request, params) => {
          seen.url = request.url;
          seen.cookie = request.headers.get('cookie');
          seen.params = { ...params };
          return Response.json({ ok: true, rows: 2 });
        },
      }),
    });
    const result = await executeAgentTool(
      'admin_full_day_report',
      { date: '2026-12-21', scope: 'ALL' },
      baseCtx,
      deps,
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data).toEqual({ ok: true, rows: 2 });
    expect(seen.url).toBe('https://casher.test/api/admin/reports/full-day?date=2026-12-21&scope=all');
    expect(seen.cookie).toBe('session=abc');
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit.mock.calls[0][0]).toMatchObject({
      status: 'success',
      httpStatus: 200,
      userId: 7,
      tenantId: 'tenant-1',
      branchId: 3,
      requestId: 'req-1',
    });
  });

  it('fills path parameters into the route path', async () => {
    let seenUrl = '';
    const { deps } = harness({
      loadRoute: async () => ({
        GET: async (request) => {
          seenUrl = request.url;
          return Response.json({ ok: true });
        },
      }),
    });
    await executeAgentTool('admin_branch_readiness', { id: 12 }, baseCtx, deps);
    expect(seenUrl).toBe('https://casher.test/api/admin/branches/12/readiness');
  });

  it('reports a route 403 as a denial', async () => {
    const { deps, audit } = harness({
      loadRoute: async () => ({ GET: async () => Response.json({ error: 'no' }, { status: 403 }) }),
    });
    const result = await executeAgentTool('admin_store_stats', {}, baseCtx, deps);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('ROUTE_DENIED');
    expect(audit.mock.calls[0][0]).toMatchObject({ status: 'denied', httpStatus: 403 });
  });

  it('reports a route 500 as an error', async () => {
    const { deps } = harness({
      loadRoute: async () => ({ GET: async () => Response.json({ error: 'boom' }, { status: 500 }) }),
    });
    const result = await executeAgentTool('admin_branches_list', {}, baseCtx, deps);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('ROUTE_ERROR');
  });

  it('stops after the per-turn budget is spent', async () => {
    const { deps } = harness();
    const budget = new AgentToolTurnBudget(1);
    const first = await executeAgentTool('admin_branches_list', {}, { ...baseCtx, budget }, deps);
    const second = await executeAgentTool('admin_branches_list', {}, { ...baseCtx, budget }, deps);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.code).toBe('TOOL_CALL_LIMIT');
    expect(budget.remaining).toBe(0);
  });

  it('audits exactly once even when the route throws', async () => {
    const { deps, audit } = harness({
      loadRoute: async () => ({
        GET: async () => {
          throw new Error('db down');
        },
      }),
    });
    const result = await executeAgentTool('admin_branches_list', {}, baseCtx, deps);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('TOOL_EXECUTION_FAILED');
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit.mock.calls[0][0]).toMatchObject({ status: 'error' });
  });
});
