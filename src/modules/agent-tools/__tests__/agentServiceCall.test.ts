import { describe, expect, it, vi } from 'vitest';

vi.mock('../service/shiftGuard', () => ({
  requireOwnOpenShift: vi.fn(async ({ shiftMoveId }: { shiftMoveId: number }) =>
    shiftMoveId === 14434
      ? { ok: true, shiftMoveId }
      : { ok: false, code: 'SHIFT_NOT_OWNED', message: 'not this identity shift' },
  ),
}));

vi.mock('../service/identity', () => ({
  resolveServiceIdentity: vi.fn(async ({ branchId }: { runAsUserId: number; branchId: number }) => ({
    ok: true,
    identity: { userId: 13, userName: 'owner', userLevel: 'admin' },
    branchId,
    branchCode: 'GLM',
    tenantId: '413d433e-f36b-1410-8820-009ec495c7e1',
    membershipId: 'membership-1',
  })),
  mintServiceSessionCookie: vi.fn(() => 'pos_session=minted'),
}));

import { buildServiceToken, hashServiceTokenSecret } from '../service/serviceToken';
import { runServiceToolCall, listServiceTools, type ServiceCallDeps } from '../service/serviceCall';
import type { AgentToolAuditEntry } from '../audit';
import type { AgentToolDefinition } from '../types';
import type { ServiceRegistryLoad } from '../service/registry';
import type { LoopbackRequest, LoopbackResponse } from '../service/loopback';

const TENANT = '413d433e-f36b-1410-8820-009ec495c7e1';
const SECRET = 's'.repeat(43);
const TOKEN = buildServiceToken('inst-tg-01', SECRET);

const salesToday: AgentToolDefinition = {
  name: 'cashier_sales_today',
  title: 'مبيعات اليوم',
  description: 'Sales for the branch on a date.',
  method: 'GET',
  routePath: '/api/sales/today',
  routeModule: '@/app/api/sales/today/route',
  pathParams: [],
  query: [{ name: 'date', type: 'date', required: false, description: 'Date (YYYY-MM-DD)' }],
  checks: [{ kind: 'active_branch' }],
  scope: 'branch',
  risk: 'read',
  useCase: 'مبيعات اليوم',
};

const writeTool: AgentToolDefinition = {
  ...salesToday,
  name: 'booking_arrive',
  title: 'تسجيل وصول حجز',
  method: 'POST',
  routePath: '/api/operations/bookings/[id]/arrive',
  pathParams: [{ name: 'id', type: 'integer', required: true, minimum: 1, description: 'Booking id' }],
  query: [],
  body: [{ name: 'priority', type: 'integer', required: false, minimum: 0, maximum: 2, description: 'Queue priority' }],
  risk: 'write',
  requiresApproval: false,
};

const approvalWriteTool: AgentToolDefinition = {
  ...writeTool,
  name: 'cashier_day_close',
  requiresApproval: true,
};

const loaded = (): ServiceRegistryLoad => ({
  ok: true,
  source: 'test',
  registry: {
    version: 1,
    tokens: [
      {
        id: 'inst-tg-01',
        name: 'Instinct Telegram',
        secretSha256: hashServiceTokenSecret(SECRET),
        tenantId: TENANT,
        runAsUserId: 13,
        branchIds: [1],
        tools: null,
        expiresAt: null,
        revoked: false,
        writes: true,
        approvedWrites: [],
      },
    ],
  },
});

function harness(overrides: Partial<ServiceCallDeps> = {}) {
  const auditEntries: AgentToolAuditEntry[] = [];
  const invocations: LoopbackRequest[] = [];
  const invoke = vi.fn(async (request: LoopbackRequest): Promise<LoopbackResponse> => {
    invocations.push(request);
    return { status: 200, data: { total: 1234 } };
  });
  const deps: ServiceCallDeps = {
    enabled: () => true,
    loadRegistry: loaded,
    findTool: (name) =>
      name === writeTool.name
        ? writeTool
        : name === approvalWriteTool.name
          ? approvalWriteTool
          : name === salesToday.name
            ? salesToday
            : null,
    toolsForToken: () => [salesToday, writeTool, approvalWriteTool],
    invoke,
    audit: async (entry) => {
      auditEntries.push(entry);
    },
    now: (() => {
      let tick = 0;
      return () => (tick += 5);
    })(),
    loopbackOrigin: () => 'http://127.0.0.1:3000',
    ...overrides,
  };
  return { deps, auditEntries, invocations, invoke };
}

function writeRegistry(overrides: { writes: boolean; approvedWrites?: string[] }): ServiceRegistryLoad {
  const base = loaded();
  if (!base.ok) return base;
  return {
    ...base,
    registry: {
      version: 1,
      tokens: [
        {
          ...base.registry.tokens[0]!,
          writes: overrides.writes,
          approvedWrites: overrides.approvedWrites ?? [],
        },
      ],
    },
  };
}

const ctx = { authorization: `Bearer ${TOKEN}`, requestId: 'req-9', origin: 'https://ops.cutsaloon.com' };

describe('service read bridge', () => {
  it('calls the wrapped route over loopback and records the caller as Instinct', async () => {
    const { deps, auditEntries, invocations } = harness();
    const result = await runServiceToolCall(
      { tool: 'cashier_sales_today', input: { date: '2026-12-21' }, branchId: 1 },
      ctx,
      deps,
    );

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ ok: true, tool: 'cashier_sales_today', branchId: 1, data: { total: 1234 } });
    expect(invocations).toHaveLength(1);
    expect(invocations[0]).toMatchObject({
      origin: 'http://127.0.0.1:3000',
      path: '/api/sales/today',
      query: { date: '2026-12-21' },
      cookie: 'pos_session=minted',
      requestId: 'req-9',
      caller: 'Instinct Telegram',
    });
    expect(auditEntries).toHaveLength(1);
    expect(auditEntries[0]).toMatchObject({
      tool: 'cashier_sales_today',
      status: 'success',
      httpStatus: 200,
      actor: 'instinct',
      actorRef: 'Instinct Telegram',
      userId: 13,
      tenantId: TENANT,
      branchId: 1,
    });
  });

  it('refuses a branch the token does not hold, without touching the route', async () => {
    const { deps, invoke, auditEntries } = harness();
    const result = await runServiceToolCall({ tool: 'cashier_sales_today', branchId: 2 }, ctx, deps);

    expect(result.status).toBe(403);
    expect(result.body.code).toBe('BRANCH_NOT_ALLOWED');
    expect(invoke).not.toHaveBeenCalled();
    expect(auditEntries[0]).toMatchObject({ status: 'denied', errorCode: 'BRANCH_NOT_ALLOWED', actor: 'instinct' });
  });

  it('refuses a write when the token has no write grant', async () => {
    const { deps, invoke } = harness({ loadRegistry: () => writeRegistry({ writes: false }) });
    const result = await runServiceToolCall(
      { tool: 'booking_arrive', input: { id: 12, shiftMoveId: 14434 } },
      ctx,
      deps,
    );

    expect(result.status).toBe(403);
    expect(result.body.code).toBe('WRITES_NOT_ENABLED');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('refuses a write that needs approval until the token names it', async () => {
    const { deps, invoke } = harness();
    const result = await runServiceToolCall(
      { tool: 'cashier_day_close', input: { id: 12, shiftMoveId: 14434 } },
      ctx,
      deps,
    );

    expect(result.status).toBe(403);
    expect(result.body.code).toBe('APPROVAL_REQUIRED');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('refuses a write with no shift', async () => {
    const { deps, invoke } = harness();
    const result = await runServiceToolCall({ tool: 'booking_arrive', input: { id: 12 } }, ctx, deps);

    expect(result.status).toBe(400);
    expect(result.body.code).toBe('SHIFT_REQUIRED');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('refuses a shift that is not the identity open shift', async () => {
    const { deps, invoke } = harness();
    const result = await runServiceToolCall(
      { tool: 'booking_arrive', input: { id: 12, shiftMoveId: 999 } },
      ctx,
      deps,
    );

    expect(result.status).toBe(403);
    expect(result.body.code).toBe('SHIFT_NOT_OWNED');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('runs a write as a POST with its own shift, and audits it', async () => {
    const { deps, auditEntries, invocations } = harness();
    const result = await runServiceToolCall(
      { tool: 'booking_arrive', input: { id: 12, priority: 1, shiftMoveId: 14434 } },
      ctx,
      deps,
    );

    expect(result.status).toBe(200);
    expect(invocations[0]).toMatchObject({
      method: 'POST',
      path: '/api/operations/bookings/12/arrive',
      body: { priority: 1 },
    });
    expect(invocations[0]!.body).not.toHaveProperty('shiftMoveId');
    expect(auditEntries[0]).toMatchObject({ tool: 'booking_arrive', status: 'success', actor: 'instinct' });
  });

  it('refuses a tool the token does not name', async () => {
    const { deps, invoke } = harness({
      toolsForToken: () => [writeTool],
    });
    const result = await runServiceToolCall({ tool: 'cashier_sales_today' }, ctx, deps);

    expect(result.status).toBe(403);
    expect(result.body.code).toBe('TOOL_NOT_ALLOWED');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('refuses an unknown tool', async () => {
    const { deps } = harness();
    const result = await runServiceToolCall({ tool: 'drop_database' }, ctx, deps);
    expect(result.status).toBe(404);
    expect(result.body.code).toBe('UNKNOWN_TOOL');
  });

  it('refuses input the tool does not declare', async () => {
    const { deps, invoke } = harness();
    const result = await runServiceToolCall(
      { tool: 'cashier_sales_today', input: { sql: 'SELECT 1' } },
      ctx,
      deps,
    );
    expect(result.status).toBe(400);
    expect(result.body.code).toBe('INVALID_INPUT');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('refuses a missing or wrong bearer before anything else', async () => {
    const { deps } = harness();
    const missing = await runServiceToolCall({ tool: 'cashier_sales_today' }, { ...ctx, authorization: null }, deps);
    const wrong = await runServiceToolCall(
      { tool: 'cashier_sales_today' },
      { ...ctx, authorization: `Bearer ${buildServiceToken('inst-tg-01', 'x'.repeat(43))}` },
      deps,
    );
    expect(missing.status).toBe(401);
    expect(missing.body.code).toBe('SERVICE_TOKEN_MISSING');
    expect(wrong.status).toBe(401);
    expect(wrong.body.code).toBe('SERVICE_TOKEN_INVALID');
  });

  it('stays invisible when the flag is off or no token is configured', async () => {
    const disabled = await runServiceToolCall({ tool: 'cashier_sales_today' }, ctx, harness({ enabled: () => false }).deps);
    const unconfigured = await runServiceToolCall(
      { tool: 'cashier_sales_today' },
      ctx,
      harness({ loadRegistry: () => ({ ok: false, code: 'SERVICE_NOT_CONFIGURED', message: 'none' }) }).deps,
    );
    expect(disabled.status).toBe(404);
    expect(unconfigured.status).toBe(404);
  });

  it('reports a route refusal as a denial in the audit row', async () => {
    const { deps, auditEntries } = harness({
      invoke: async () => ({ status: 403, data: { error: 'no' } }),
    });
    const result = await runServiceToolCall({ tool: 'cashier_sales_today' }, ctx, deps);
    expect(result.status).toBe(403);
    expect(result.body).toMatchObject({ ok: false, code: 'ROUTE_DENIED' });
    expect(auditEntries[0]).toMatchObject({ status: 'denied', httpStatus: 403, actor: 'instinct' });
  });

  it('lists only the read tools the token may call', async () => {
    const { deps } = harness();
    const result = await listServiceTools(ctx, deps);
    expect(result.status).toBe(200);
    const names = (result.body.tools as { name: string }[]).map((tool) => tool.name);
    expect(names).toContain('cashier_sales_today');
    expect(names).not.toContain('cashier_close_day');
  });
});
