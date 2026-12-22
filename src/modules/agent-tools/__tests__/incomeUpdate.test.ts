import { describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

vi.mock('../service/shiftGuard', () => ({
  requireOwnOpenShift: vi.fn(
    async (_input: { userId: number; branchId: number; shiftMoveId: number }): Promise<
      { ok: true; shiftMoveId: number } | { ok: false; code: string; message: string }
    > => ({ ok: false, code: 'SHIFT_NOT_OPEN', message: 'no open shift for this identity' }),
  ),
}));

vi.mock('../service/identity', () => ({
  resolveServiceIdentity: vi.fn(async ({ branchId }: { runAsUserId: number; branchId: number }) => ({
    ok: true,
    identity: { userId: 13, userName: 'owner', userLevel: 'admin' },
    branchId,
    branchCode: 'GLB',
    tenantId: '413d433e-f36b-1410-8820-009ec495c7e1',
    membershipId: 'membership-1',
  })),
  mintServiceSessionCookie: vi.fn(() => 'pos_session=minted'),
}));

import { CASHIER_ADMIN_WRITE_TOOL_CATALOG } from '../catalogs/cashierAdminWrites';
import { CASHIER_ADMIN_WRITE_ROUTE_LOADERS } from '../catalogs/cashierAdminWriteLoaders';
import { agentToolScopeOf, agentToolsForScope, findAnyAgentTool } from '../catalogs';
import { validateAgentToolInput } from '../inputSchema';
import { buildServiceToken, hashServiceTokenSecret } from '../service/serviceToken';
import { runServiceToolCall, type ServiceCallDeps } from '../service/serviceCall';
import type { ServiceRegistryLoad } from '../service/registry';
import type { LoopbackRequest, LoopbackResponse } from '../service/loopback';
import type { AgentToolAuditEntry } from '../audit';

const TOOL = 'income_update';
const tool = CASHIER_ADMIN_WRITE_TOOL_CATALOG.find((entry) => entry.name === TOOL)!;

const row = {
  ID: 9001,
  invDate: '2026-12-20T00:00:00.000Z',
  ExpINID: 4,
  Amount: 500,
  PaymentMethodID: 2,
  Notes: 'كاش',
};

describe('income_update catalog entry', () => {
  it('wraps the income PATCH route as a branch write', () => {
    expect(findAnyAgentTool(TOOL)).toBe(tool);
    expect(agentToolScopeOf(TOOL)).toBe('cashier_write');
    expect(tool.method).toBe('PATCH');
    expect(tool.routePath).toBe('/api/incomes/[id]');
    expect(tool.risk).toBe('write');
    expect(tool.requiresApproval).toBe(false);
    expect(tool.dryRunSupported).toBe(true);
    expect(tool.pathParams.map((param) => param.name)).toEqual(['id']);
  });

  it('ships a route file that exports PATCH', () => {
    const file = path.join(process.cwd(), `${tool.routeModule.replace(/^@\//, 'src/')}.ts`);
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, 'utf8')).toMatch(/export\s+async\s+function\s+PATCH/);
  });

  it('is registered in the loader map', () => {
    expect(typeof CASHIER_ADMIN_WRITE_ROUTE_LOADERS[TOOL]).toBe('function');
  });

  it('keeps the delete tool and gains one name without colliding', () => {
    const names = CASHIER_ADMIN_WRITE_TOOL_CATALOG.map((entry) => entry.name);
    expect(names).toContain('income_delete');
    expect(new Set(names).size).toBe(names.length);
    expect(agentToolsForScope('cashier_write').some((entry) => entry.name === TOOL)).toBe(true);
  });
});

describe('income_update prepare', () => {
  const ctxFor = (data: unknown, status = 200) =>
    ({
      tenantId: '413d433e-f36b-1410-8820-009ec495c7e1',
      branchId: 3,
      userId: 13,
      pathParams: { id: '9001' },
      call: async () => ({ status, data }),
    }) as never;

  it('fills the fields the caller left out from the row itself', async () => {
    await expect(tool.prepare!({ amount: '600' }, ctxFor(row))).resolves.toEqual({
      invDate: '2026-12-20',
      amount: '600',
      expInId: '4',
      paymentMethodId: '2',
    });
  });

  it('keeps a note the caller sends, including an empty one that clears it', async () => {
    await expect(tool.prepare!({ amount: '600', notes: '' }, ctxFor(row))).resolves.toMatchObject({
      notes: '',
    });
  });

  it('passes a full set straight through without reading the row', async () => {
    const call = vi.fn();
    const ctx = {
      tenantId: '413d433e-f36b-1410-8820-009ec495c7e1',
      branchId: 3,
      userId: 13,
      pathParams: { id: '9001' },
      call,
    } as never;
    const full = { invDate: '2026-12-21', amount: '700', expInId: '4', paymentMethodId: '2' };
    await expect(tool.prepare!(full, ctx)).resolves.toEqual(full);
    expect(call).not.toHaveBeenCalled();
  });

  it('refuses a call that changes nothing', async () => {
    await expect(tool.prepare!({}, ctxFor(row))).rejects.toThrow(/Nothing to change/);
  });

  it('refuses when the row cannot be read', async () => {
    await expect(tool.prepare!({ amount: '600' }, ctxFor(null, 404))).rejects.toThrow(/HTTP 404/);
  });

  it('refuses when the row has no value to keep', async () => {
    await expect(
      tool.prepare!({ amount: '600' }, ctxFor({ ...row, PaymentMethodID: null })),
    ).rejects.toThrow(/paymentMethodId/);
  });

  it('turns the validated fields into the body the route wants', () => {
    const validation = validateAgentToolInput(tool, {
      id: 9001,
      invDate: '2026-12-21',
      amount: '600',
      expInId: 4,
      paymentMethodId: 2,
      dryRun: true,
    });
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;
    expect(validation.pathParams).toEqual({ id: '9001' });
    expect(tool.bodyMap!(validation.body)).toEqual({
      invDate: '2026-12-21',
      amount: 600,
      expInId: 4,
      paymentMethodId: 2,
      dryRun: true,
    });
  });
});

const TENANT = '413d433e-f36b-1410-8820-009ec495c7e1';
const SECRET = 'p'.repeat(43);
const TOKEN = buildServiceToken('inst-rev-test', SECRET);

const registry = (overrides: { approvedWrites?: string[]; writes?: boolean } = {}): ServiceRegistryLoad => ({
  ok: true,
  source: 'test',
  registry: {
    version: 1,
    tokens: [
      {
        id: 'inst-rev-test',
        name: 'Instinct revenue edit',
        secretSha256: hashServiceTokenSecret(SECRET),
        tenantId: TENANT,
        runAsUserId: 13,
        branchIds: [3],
        tools: null,
        expiresAt: null,
        revoked: false,
        writes: overrides.writes ?? true,
        approvedWrites: overrides.approvedWrites ?? [],
      },
    ],
  },
});

function harness() {
  const auditEntries: AgentToolAuditEntry[] = [];
  const invocations: LoopbackRequest[] = [];
  const invoke = vi.fn(async (request: LoopbackRequest): Promise<LoopbackResponse> => {
    invocations.push(request);
    if (request.method === 'GET') return { status: 200, data: row };
    return {
      status: 200,
      data: { success: true, dryRun: false, before: row, after: { ...row, Amount: 600 } },
    };
  });
  const deps: ServiceCallDeps = {
    enabled: () => true,
    loadRegistry: () => registry(),
    findTool: (name) => (name === TOOL ? tool : null),
    toolsForToken: () => [tool],
    invoke,
    audit: async (entry) => {
      auditEntries.push(entry);
    },
    now: () => 1000,
    loopbackOrigin: () => 'http://127.0.0.1:3000',
  };
  return { deps, auditEntries, invocations, invoke };
}

const ctx = { authorization: `Bearer ${TOKEN}`, requestId: 'req-income', origin: 'https://ops.cutsaloon.com' };

describe('income_update over the bridge', () => {
  it('lets a dry run past the approval and shift gates and sends the whole row', async () => {
    const { deps, invocations, auditEntries } = harness();
    const result = await runServiceToolCall(
      { tool: TOOL, branchId: 3, input: { id: 9001, amount: '600', dryRun: true } },
      ctx,
      deps,
    );

    expect(result.status).toBe(200);
    expect(invocations.map((call) => `${call.method} ${call.path}`)).toEqual([
      'GET /api/incomes/9001',
      'PATCH /api/incomes/9001',
    ]);
    expect(invocations[1]!.body).toMatchObject({
      invDate: '2026-12-20',
      amount: 600,
      expInId: 4,
      paymentMethodId: 2,
      dryRun: true,
    });
    expect((invocations[1]!.body as Record<string, unknown>).shiftMoveId).toBeUndefined();
    expect(auditEntries).toHaveLength(1);
    expect(auditEntries[0]).toMatchObject({ tool: TOOL, status: 'success', actor: 'instinct' });
  });

  it('runs the real edit with a shift and answers with the before/after pair', async () => {
    const { requireOwnOpenShift } = await import('../service/shiftGuard');
    vi.mocked(requireOwnOpenShift).mockResolvedValueOnce({ ok: true, shiftMoveId: 14434 });
    const { deps, invocations, auditEntries } = harness();
    const result = await runServiceToolCall(
      { tool: TOOL, branchId: 3, input: { id: 9001, amount: '600', shiftMoveId: 14434 } },
      ctx,
      deps,
    );

    expect(result.status).toBe(200);
    expect(invocations.map((call) => `${call.method} ${call.path}`)).toEqual([
      'GET /api/incomes/9001',
      'PATCH /api/incomes/9001',
    ]);
    expect((invocations[1]!.body as Record<string, unknown>).shiftMoveId).toBeUndefined();
    const data = (result.body as { data: Record<string, unknown> }).data;
    expect(data.before).toMatchObject({ Amount: 500 });
    expect(data.after).toMatchObject({ Amount: 600 });
    expect(auditEntries).toHaveLength(1);
  });

  it('refuses an edit with no open shift', async () => {
    const { deps, invoke } = harness();
    const result = await runServiceToolCall(
      { tool: TOOL, branchId: 3, input: { id: 9001, amount: '600', shiftMoveId: 14434 } },
      ctx,
      deps,
    );

    expect(result.status).toBe(403);
    expect(result.body.code).toBe('SHIFT_NOT_OPEN');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('refuses a token that may read but not write', async () => {
    const { deps, invoke } = harness();
    const result = await runServiceToolCall(
      { tool: TOOL, branchId: 3, input: { id: 9001, amount: '600' } },
      ctx,
      { ...deps, loadRegistry: () => registry({ writes: false }) },
    );

    expect(result.status).toBe(403);
    expect(result.body.code).toBe('WRITES_NOT_ENABLED');
    expect(invoke).not.toHaveBeenCalled();
  });
});
