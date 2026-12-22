import { describe, expect, it, vi } from 'vitest';

vi.mock('../service/shiftGuard', () => ({
  requireOwnOpenShift: vi.fn(async ({ shiftMoveId }: { shiftMoveId: number }) => ({
    ok: true,
    shiftMoveId,
  })),
}));

vi.mock('../service/identity', () => ({
  resolveServiceIdentity: vi.fn(),
  mintServiceSessionCookie: vi.fn(() => 'pos_session=minted'),
}));

import {
  AGENT_TOOL_SCOPES,
  agentToolsForScope,
  findAnyAgentTool,
} from '../catalogs';
import { USER_ADMIN_TOOL_CATALOG } from '../catalogs/userAdmin';
import { validateAgentToolInput } from '../inputSchema';
import { buildServiceToken, hashServiceTokenSecret } from '../service/serviceToken';
import { runServiceToolCall, type ServiceCallDeps } from '../service/serviceCall';
import { hashAgentToolArgs, redactAgentToolArgs, type AgentToolAuditEntry } from '../audit';
import type { ServiceRegistryLoad } from '../service/registry';
import type { LoopbackRequest, LoopbackResponse } from '../service/loopback';
import type { AgentServiceTokenEntry } from '../service/serviceToken';

const TENANT = '413d433e-f36b-1410-8820-009ec495c7e1';
const SECRET = 'p'.repeat(43);
const TOKEN = buildServiceToken('inst-user-proof-01', SECRET);
const PASSWORD = 'Sh0rt-and-crackable';

const createTool = USER_ADMIN_TOOL_CATALOG.find((tool) => tool.name === 'user_create')!;
const updateTool = USER_ADMIN_TOOL_CATALOG.find((tool) => tool.name === 'user_update')!;
const deleteTool = USER_ADMIN_TOOL_CATALOG.find((tool) => tool.name === 'user_delete')!;
const restoreTool = USER_ADMIN_TOOL_CATALOG.find((tool) => tool.name === 'user_restore')!;

describe('staff-user tools: catalog placement', () => {
  it('registers all three in the service-only scope and nowhere else', () => {
    for (const tool of [createTool, updateTool, deleteTool, restoreTool]) {
      expect(findAnyAgentTool(tool.name)).toBe(tool);
      expect(AGENT_TOOL_SCOPES.service_admin).toContain(tool);
      for (const scope of ['cashier', 'cashier_write', 'manager'] as const) {
        expect(agentToolsForScope(scope).some((entry) => entry.name === tool.name)).toBe(false);
      }
    }
  });

  it('declares every one a gated, admin-only write with a dry run and no shift', () => {
    for (const tool of [createTool, updateTool, deleteTool, restoreTool]) {
      expect(tool.risk).toBe('write');
      expect(tool.requiresApproval).toBe(true);
      expect(tool.serviceAdminOnly).toBe(true);
      expect(tool.dryRunSupported).toBe(true);
      expect(tool.shiftRequired).toBe(false);
      expect(tool.scope).toBe('tenant');
    }
  });

  it('marks the password as a secret field on the two tools that take one', () => {
    expect(createTool.secretFields).toEqual(['password']);
    expect(updateTool.secretFields).toEqual(['password']);
    expect(deleteTool.secretFields).toBeUndefined();
    expect(restoreTool.secretFields).toBeUndefined();
  });
});

describe('staff-user tools: what reaches the route', () => {
  it('sends the users route the field names its own screen sends', () => {
    const create = createTool.bodyMap!({
      userName: 'تجربة',
      loginName: 'probe.user',
      password: PASSWORD,
      userLevel: 'user',
      shiftId: '1',
    });
    expect(create).toEqual({
      UserName: 'تجربة',
      loginName: 'probe.user',
      Password: PASSWORD,
      UserLevel: 'user',
      ShiftID: 1,
    });

    const update = updateTool.bodyMap!({ userName: 'تجربة ٢', dryRun: 'true' });
    expect(update).toEqual({ UserName: 'تجربة ٢', dryRun: true });

    expect(deleteTool.bodyMap!({})).toEqual({});
    expect(deleteTool.bodyMap!({ dryRun: 'true' })).toEqual({ dryRun: true });
    expect(restoreTool.bodyMap!({})).toEqual({});
  });

  it('refuses a level the users screen does not offer, and an undeclared field', () => {
    expect(
      validateAgentToolInput(createTool, {
        userName: 'x',
        loginName: 'y',
        password: 'z',
        userLevel: 'owner',
      }).ok,
    ).toBe(false);
    expect(
      validateAgentToolInput(createTool, {
        userName: 'x',
        loginName: 'y',
        password: 'z',
        branchId: 3,
      }).ok,
    ).toBe(false);
  });
});

describe('the password never reaches the audit trail', () => {
  it('masks a declared secret and anything that looks like one, and leaves the rest alone', () => {
    expect(
      redactAgentToolArgs(
        { userName: 'x', password: PASSWORD, Password: PASSWORD, shiftId: 1, note: 'ok' },
        ['password'],
      ),
    ).toEqual({
      userName: 'x',
      password: '***REDACTED***',
      Password: '***REDACTED***',
      shiftId: 1,
      note: 'ok',
    });
    // A tool that forgets secretFields is still covered by the name check.
    expect(redactAgentToolArgs({ password: PASSWORD })).toEqual({ password: '***REDACTED***' });
  });

  it('hashes the redacted arguments, so the row cannot be turned back into the password', async () => {
    const { deps, auditEntries, invocations } = harness({ approvedWrites: ['user_create'] });
    const input = {
      userName: 'تجربة',
      loginName: 'probe.user',
      password: PASSWORD,
      userLevel: 'user',
    };
    const result = await runServiceToolCall({ tool: 'user_create', branchId: 1, input }, ctx, deps);

    expect(result.status).toBe(201);
    // The route gets the real password: it is what the login is created with.
    expect(invocations[0]!.body).toMatchObject({ Password: PASSWORD });

    expect(auditEntries).toHaveLength(1);
    const entry = auditEntries[0]!;
    expect(entry).toMatchObject({ tool: 'user_create', status: 'success', actor: 'instinct' });
    expect(entry.argsHash).toBe(
      hashAgentToolArgs(redactAgentToolArgs(input, ['password'])),
    );
    expect(entry.argsHash).not.toBe(hashAgentToolArgs(input));
    expect(JSON.stringify(entry)).not.toContain(PASSWORD);
  });

  it('does not hash the password even when the call is refused', async () => {
    const { deps, auditEntries } = harness({ approvedWrites: [] });
    const result = await runServiceToolCall(
      {
        tool: 'user_create',
        branchId: 1,
        input: { userName: 'x', loginName: 'y', password: PASSWORD },
      },
      ctx,
      deps,
    );
    expect(result.status).toBe(403);
    expect(result.body.code).toBe('APPROVAL_REQUIRED');
    expect(JSON.stringify(auditEntries)).not.toContain(PASSWORD);
  });
});

describe('staff-user tools over the bridge', () => {
  it('refuses a real write until the token names it in approvedWrites', async () => {
    const { deps, invoke } = harness({ approvedWrites: [] });
    const result = await runServiceToolCall(
      {
        tool: 'user_create',
        branchId: 1,
        input: { userName: 'x', loginName: 'y', password: 'z' },
      },
      ctx,
      deps,
    );
    expect(result.status).toBe(403);
    expect(result.body.code).toBe('APPROVAL_REQUIRED');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('lets a dry run through without approval and without a shift', async () => {
    const { deps, invoke } = harness({ approvedWrites: [] });
    const result = await runServiceToolCall(
      {
        tool: 'user_create',
        branchId: 1,
        input: { userName: 'x', loginName: 'y', password: 'z', dryRun: true },
      },
      ctx,
      deps,
    );
    expect(result.status).toBe(200);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0]![0].body).toMatchObject({ dryRun: true });
  });

  it('runs the real write when the token is approved for it', async () => {
    const { deps } = harness({ approvedWrites: ['user_create'] });
    const result = await runServiceToolCall(
      {
        tool: 'user_create',
        branchId: 1,
        input: { userName: 'x', loginName: 'y', password: 'z' },
      },
      ctx,
      deps,
    );
    expect(result.status).toBe(201);
  });

  it('refuses a token that mints a branch-staff identity', async () => {
    const { deps, invoke } = harness({ userLevel: 'user', approvedWrites: ['user_create'] });
    const result = await runServiceToolCall(
      {
        tool: 'user_create',
        branchId: 1,
        input: { userName: 'x', loginName: 'y', password: 'z' },
      },
      ctx,
      deps,
    );
    expect(result.status).toBe(403);
    expect(result.body.code).toBe('ADMIN_REQUIRED');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('updates and removes through the same id path', async () => {
    const { deps, invocations } = harness({
      approvedWrites: ['user_update', 'user_delete', 'user_restore'],
    });
    const update = await runServiceToolCall(
      { tool: 'user_update', branchId: 1, input: { id: 4242, userName: 'جديد' } },
      ctx,
      deps,
    );
    expect(update.status).toBe(200);
    expect(invocations[0]).toMatchObject({ path: '/api/users/4242', method: 'PUT' });

    const remove = await runServiceToolCall(
      { tool: 'user_delete', branchId: 1, input: { id: 4242 } },
      ctx,
      deps,
    );
    expect(remove.status).toBe(200);
    expect(invocations[1]).toMatchObject({ path: '/api/users/4242', method: 'DELETE' });

    // Delete is reversible from the same surface: the restore tool is the way back.
    const restore = await runServiceToolCall(
      { tool: 'user_restore', branchId: 1, input: { id: 4242 } },
      ctx,
      deps,
    );
    expect(restore.status).toBe(200);
    expect(invocations[2]).toMatchObject({ path: '/api/users/4242/restore', method: 'POST' });
  });
});

const tokenEntry = (overrides: Partial<AgentServiceTokenEntry> = {}): AgentServiceTokenEntry => ({
  id: 'inst-user-proof-01',
  name: 'Instinct user proof (temporary)',
  secretSha256: hashServiceTokenSecret(SECRET),
  tenantId: TENANT,
  runAsUserId: 13,
  branchIds: [1],
  tools: ['user_create', 'user_update', 'user_delete', 'user_restore'],
  expiresAt: null,
  revoked: false,
  writes: true,
  approvedWrites: [],
  ...overrides,
});

const registry = (entry: AgentServiceTokenEntry): ServiceRegistryLoad => ({
  ok: true,
  source: 'test',
  registry: { version: 1, tokens: [entry] },
});

function harness(
  input: {
    readonly approvedWrites?: string[];
    readonly userLevel?: 'admin' | 'user';
  } = {},
) {
  const auditEntries: AgentToolAuditEntry[] = [];
  const invocations: LoopbackRequest[] = [];
  const invoke = vi.fn(async (request: LoopbackRequest): Promise<LoopbackResponse> => {
    invocations.push(request);
    if (request.method === 'DELETE') return { status: 200, data: { ok: true, before: {}, after: null } };
    if (request.path.endsWith('/restore')) {
      return { status: 200, data: { ok: true, action: 'restore', before: {}, after: {} } };
    }
    if ((request.body as Record<string, unknown> | undefined)?.dryRun) {
      return { status: 200, data: { ok: true, dryRun: true, before: null, after: {} } };
    }
    if (request.method === 'PUT') return { status: 200, data: { ok: true, before: {}, after: {} } };
    return { status: 201, data: { UserID: 4242, UserName: 'تجربة', loginName: 'probe.user' } };
  });
  const entry = tokenEntry({ approvedWrites: input.approvedWrites ?? [] });
  const deps: ServiceCallDeps = {
    enabled: () => true,
    loadRegistry: () => registry(entry),
    findTool: (name) => USER_ADMIN_TOOL_CATALOG.find((tool) => tool.name === name) ?? null,
    toolsForToken: (token) =>
      (token.tools ?? [])
        .map((name) => findAnyAgentTool(name))
        .filter((tool): tool is NonNullable<typeof tool> => tool !== null),
    invoke,
    audit: async (auditEntry) => {
      auditEntries.push(auditEntry);
    },
    resolveIdentity: async ({ runAsUserId, branchId }) => ({
      ok: true,
      identity: { userId: runAsUserId, userName: 'tarek', userLevel: input.userLevel ?? 'admin' },
      branchId,
      branchCode: 'GLM',
      tenantId: TENANT,
      membershipId: 'membership-1',
    }),
    now: (() => {
      let tick = 0;
      return () => (tick += 5);
    })(),
    loopbackOrigin: () => 'http://127.0.0.1:3000',
  };
  return { deps, auditEntries, invocations, invoke };
}

const ctx = {
  authorization: `Bearer ${TOKEN}`,
  requestId: 'req-user-1',
  origin: 'https://ops.cutsaloon.com',
};
