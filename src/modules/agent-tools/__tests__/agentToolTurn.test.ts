import { describe, expect, it, vi } from 'vitest';
import {
  MAX_TOOL_CALLS_PER_REQUEST,
  runAgentToolTurn,
  type AgentToolTurnAuthResult,
} from '../turn';
import { executeAgentTool, type AgentToolCallResult } from '../execute';
import type { AgentToolGateResult } from '../permissionGate';
import type { AgentEscalation } from '../escalation';
import type { AgentToolRouteModule } from '../types';

const caller = { userId: 7, tenantId: 'tenant-1', branchId: 3 };
const authed: AgentToolTurnAuthResult = { ok: true, caller };
const unauthenticated: AgentToolTurnAuthResult = {
  ok: false,
  status: 401,
  code: 'SESSION_REQUIRED',
  message: 'غير مصرح',
};
const allowed: AgentToolGateResult = { ok: true, caller: { ...caller, userName: 'manager' } };
const denied: AgentToolGateResult = {
  ok: false,
  status: 403,
  code: 'BRANCH_OPERATION_FORBIDDEN',
  message: 'غير مصرح',
};

const ctx = {
  origin: 'https://casher.test',
  headers: new Headers({ cookie: 'session=abc' }),
  requestId: 'req-1',
};

const okResult = (name: string): AgentToolCallResult => ({
  ok: true,
  tool: name,
  auditId: 'audit-1',
  status: 200,
  data: { ok: true },
  durationMs: 1,
});

const fakeRoute = (): AgentToolRouteModule => ({
  GET: async () => Response.json({ ok: true }),
});

function body(calls: Array<{ name: string; input?: Record<string, unknown> }>) {
  return { toolCalls: calls };
}

describe('runAgentToolTurn', () => {
  it('is inert while the flag is off: 404, no authentication, no tool call', async () => {
    const authenticate = vi.fn(async () => authed);
    const execute = vi.fn(async (name: string) => okResult(name));
    const result = await runAgentToolTurn(body([{ name: 'admin_branches_list' }]), ctx, {
      enabled: () => false,
      authenticate,
      execute,
    });
    expect(result.status).toBe(404);
    expect(result.body).toEqual({ ok: false, code: 'NOT_FOUND', message: 'Not found' });
    expect(authenticate).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  it('refuses an unauthenticated caller before reading the body', async () => {
    const execute = vi.fn(async (name: string) => okResult(name));
    const result = await runAgentToolTurn('not even an object', ctx, {
      enabled: () => true,
      authenticate: async () => unauthenticated,
      execute,
    });
    expect(result.status).toBe(401);
    if (result.body.ok === false) expect(result.body.code).toBe('SESSION_REQUIRED');
    expect(execute).not.toHaveBeenCalled();
  });

  it('refuses a body that is not an object', async () => {
    const result = await runAgentToolTurn('nope', ctx, {
      enabled: () => true,
      authenticate: async () => authed,
      execute: async (name) => okResult(name),
    });
    expect(result.status).toBe(400);
    if (result.body.ok === false) expect(result.body.code).toBe('INVALID_TURN_REQUEST');
  });

  it('refuses a turn with no tool calls', async () => {
    const result = await runAgentToolTurn(body([]), ctx, {
      enabled: () => true,
      authenticate: async () => authed,
      execute: async (name) => okResult(name),
    });
    expect(result.status).toBe(400);
    if (result.body.ok === false) expect(result.body.code).toBe('NO_TOOL_CALLS');
  });

  it('refuses more calls in one request than the request ceiling', async () => {
    const calls = Array.from({ length: MAX_TOOL_CALLS_PER_REQUEST + 1 }, () => ({
      name: 'admin_branches_list',
    }));
    const execute = vi.fn(async (name: string) => okResult(name));
    const result = await runAgentToolTurn(body(calls), ctx, {
      enabled: () => true,
      authenticate: async () => authed,
      execute,
    });
    expect(result.status).toBe(400);
    if (result.body.ok === false) expect(result.body.code).toBe('TOO_MANY_TOOL_CALLS');
    expect(execute).not.toHaveBeenCalled();
  });

  it('refuses a malformed tool name', async () => {
    const result = await runAgentToolTurn(body([{ name: 'Admin Branches!' }]), ctx, {
      enabled: () => true,
      authenticate: async () => authed,
      execute: async (name) => okResult(name),
    });
    expect(result.status).toBe(400);
    if (result.body.ok === false) expect(result.body.code).toBe('INVALID_TURN_REQUEST');
  });

  it('refuses a nested object in a tool input', async () => {
    const result = await runAgentToolTurn(
      body([{ name: 'admin_branches_list', input: { filter: { branch: 1 } } }]),
      ctx,
      {
        enabled: () => true,
        authenticate: async () => authed,
        execute: async (name) => okResult(name),
      },
    );
    expect(result.status).toBe(400);
    if (result.body.ok === false) expect(result.body.code).toBe('INVALID_TURN_REQUEST');
  });

  it('runs one tool with the caller context and one turn budget', async () => {
    const seen: Record<string, unknown> = {};
    const result = await runAgentToolTurn(body([{ name: 'admin_branches_list' }]), ctx, {
      enabled: () => true,
      authenticate: async () => authed,
      newTurnId: () => 'turn-1',
      execute: async (name, input, callCtx) => {
        seen.name = name;
        seen.input = input;
        seen.origin = callCtx.origin;
        seen.requestId = callCtx.requestId;
        seen.cookie = callCtx.headers?.get('cookie');
        seen.hasBudget = Boolean(callCtx.budget);
        return okResult(name);
      },
    });
    expect(result.status).toBe(200);
    if (result.body.ok !== true) throw new Error('expected an envelope');
    expect(result.body.turnId).toBe('turn-1');
    expect(result.body.caller).toEqual(caller);
    expect(result.body.requested).toBe(1);
    expect(result.body.truncated).toBe(false);
    expect(result.body.budget).toEqual({ limit: 3, used: 1, remaining: 2 });
    expect(result.body.results).toHaveLength(1);
    expect(seen).toMatchObject({
      name: 'admin_branches_list',
      input: {},
      origin: 'https://casher.test',
      requestId: 'req-1',
      cookie: 'session=abc',
      hasBudget: true,
    });
  });

  it('stops at the turn cap and reports the refused calls', async () => {
    const calls = [
      { name: 'admin_branches_list' },
      { name: 'admin_branches_list' },
      { name: 'admin_branches_list' },
      { name: 'admin_branches_list' },
      { name: 'admin_branches_list' },
    ];
    const result = await runAgentToolTurn(body(calls), ctx, {
      enabled: () => true,
      authenticate: async () => authed,
      newTurnId: () => 'turn-2',
      escalate: () => {},
      execute: (name, input, callCtx) =>
        executeAgentTool(name, input, callCtx, {
          enabled: () => true,
          checkAccess: async () => allowed,
          loadRoute: async () => fakeRoute(),
          audit: () => {},
        }),
    });
    expect(result.status).toBe(200);
    if (result.body.ok !== true) throw new Error('expected an envelope');
    expect(result.body.requested).toBe(5);
    expect(result.body.truncated).toBe(true);
    expect(result.body.budget).toEqual({ limit: 3, used: 5, remaining: 0 });
    expect(result.body.results.map((r) => r.ok)).toEqual([true, true, true, false, false]);
    const refused = result.body.results.slice(3);
    for (const entry of refused) {
      if (entry.ok === false) expect(entry.code).toBe('TOOL_CALL_LIMIT');
    }
  });

  it('returns a tool denial as a result and raises one escalation for the turn', async () => {
    const escalations: AgentEscalation[] = [];
    const result = await runAgentToolTurn(
      body([{ name: 'admin_attendance_list', input: { date: '2026-12-21' } }]),
      { ...ctx, requested: 'اعرض لي حضور اليوم', screen: '/api/agent/tools/turn' },
      {
        enabled: () => true,
        authenticate: async () => authed,
        newTurnId: () => 'turn-3',
        escalate: (record) => {
          escalations.push(record);
        },
        execute: (name, input, callCtx) =>
          executeAgentTool(name, input, callCtx, {
            enabled: () => true,
            checkAccess: async () => denied,
            loadRoute: async () => fakeRoute(),
            audit: () => {},
          }),
      },
    );
    expect(result.status).toBe(200);
    if (result.body.ok !== true) throw new Error('expected an envelope');
    const first = result.body.results[0];
    expect(first.ok).toBe(false);
    if (first.ok === false) {
      expect(first.code).toBe('BRANCH_OPERATION_FORBIDDEN');
      expect(first.status).toBe(403);
    }
    expect(escalations).toHaveLength(1);
    expect(escalations[0]).toMatchObject({
      reason: 'permission_denied',
      requested: 'اعرض لي حضور اليوم',
      screen: '/api/agent/tools/turn',
      turnId: 'turn-3',
      ticketRef: null,
    });
    expect(escalations[0].tag).toBe('permission_denied:admin_attendance_list');
    expect(escalations[0].session).toEqual(caller);
    expect(result.body.escalationId).toBe(escalations[0].escalationId);
  });

  it('raises no escalation when every call succeeds', async () => {
    let raised = 0;
    const result = await runAgentToolTurn(body([{ name: 'admin_branches_list' }]), ctx, {
      enabled: () => true,
      authenticate: async () => authed,
      escalate: () => {
        raised += 1;
      },
      execute: (name, input, callCtx) =>
        executeAgentTool(name, input, callCtx, {
          enabled: () => true,
          checkAccess: async () => allowed,
          loadRoute: async () => fakeRoute(),
          audit: () => {},
        }),
    });
    expect(result.status).toBe(200);
    if (result.body.ok !== true) throw new Error('expected an envelope');
    expect(raised).toBe(0);
    expect(result.body.escalationId).toBeNull();
  });

  it('escalates a turn that ran out of budget as turn_limit', async () => {
    const escalations: AgentEscalation[] = [];
    const calls = Array.from({ length: 4 }, () => ({ name: 'admin_branches_list' }));
    const result = await runAgentToolTurn(body(calls), ctx, {
      enabled: () => true,
      authenticate: async () => authed,
      newTurnId: () => 'turn-4',
      escalate: (record) => {
        escalations.push(record);
      },
      execute: (name, input, callCtx) =>
        executeAgentTool(name, input, callCtx, {
          enabled: () => true,
          checkAccess: async () => allowed,
          loadRoute: async () => fakeRoute(),
          audit: () => {},
        }),
    });
    expect(result.status).toBe(200);
    if (result.body.ok !== true) throw new Error('expected an envelope');
    expect(escalations).toHaveLength(1);
    expect(escalations[0].reason).toBe('turn_limit');
    expect(escalations[0].attempted).toHaveLength(4);
  });
});
