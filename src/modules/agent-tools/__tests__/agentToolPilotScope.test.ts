import { describe, expect, it, vi } from 'vitest';
import {
  AGENT_TOOL_PILOT_BRANCHES_ENV,
  isBranchInPilotScope,
  parsePilotBranchIds,
} from '../pilotScope';
import { executeAgentTool, type AgentToolExecuteDeps } from '../execute';
import { escalationReasonForResult } from '../escalation';
import type { AgentToolAuditEntry } from '../audit';
import type { AgentToolGateResult } from '../permissionGate';

const callerFor = (branchId: number | null): AgentToolGateResult => ({
  ok: true,
  caller: { userId: 7, userName: 'manager', tenantId: '8f14e45f-ceea-467a-9a3c-1b2f0b7e5d11', branchId },
});

const baseCtx = { origin: 'https://casher.test', headers: new Headers({ cookie: 'session=abc' }), requestId: 'req-1' };

function harness(branchId: number | null, pilot: ReadonlySet<number> | null) {
  const route = vi.fn(async () => Response.json({ ok: true }));
  const audit = vi.fn(async (_entry: AgentToolAuditEntry) => {});
  const deps: AgentToolExecuteDeps = {
    enabled: () => true,
    checkAccess: async () => callerFor(branchId),
    loadRoute: async () => ({ GET: route }),
    audit,
    pilotBranches: () => pilot,
    now: (() => {
      let tick = 0;
      return () => (tick += 5);
    })(),
  };
  return { deps, route, audit };
}

describe('pilot branch allowlist parsing', () => {
  it('treats an unset or empty variable as no fence', () => {
    expect(parsePilotBranchIds(undefined)).toBeNull();
    expect(parsePilotBranchIds(null)).toBeNull();
    expect(parsePilotBranchIds('')).toBeNull();
    expect(parsePilotBranchIds('   ')).toBeNull();
    expect(parsePilotBranchIds(' , , ')).toBeNull();
  });

  it('reads one id, several ids, and ignores stray whitespace', () => {
    expect([...parsePilotBranchIds('12')!]).toEqual([12]);
    expect([...parsePilotBranchIds(' 12 , 14 ')!]).toEqual([12, 14]);
    expect([...parsePilotBranchIds('12,14,12')!]).toEqual([12, 14]);
  });

  it('fails closed when the variable is set but nothing in it is a branch id', () => {
    const parsed = parsePilotBranchIds('branch-twelve');
    expect(parsed).not.toBeNull();
    expect(parsed?.size).toBe(0);
    expect(parsePilotBranchIds('12a, 0, -3')?.size).toBe(0);
  });

  it('keeps the valid ids out of a partly invalid list', () => {
    expect([...parsePilotBranchIds('12, oops, 14')!]).toEqual([12, 14]);
  });
});

describe('pilot scope decision', () => {
  it('allows every branch when there is no fence', () => {
    expect(isBranchInPilotScope(3, null)).toBe(true);
    expect(isBranchInPilotScope(null, null)).toBe(true);
  });

  it('allows only listed branches when there is a fence', () => {
    const allow = new Set([3]);
    expect(isBranchInPilotScope(3, allow)).toBe(true);
    expect(isBranchInPilotScope(4, allow)).toBe(false);
  });

  it('refuses a session with no active branch while a fence is set', () => {
    expect(isBranchInPilotScope(null, new Set([3]))).toBe(false);
  });

  it('refuses every branch when the fence parsed to nothing', () => {
    expect(isBranchInPilotScope(3, new Set())).toBe(false);
  });
});

describe('executeAgentTool under a pilot fence', () => {
  it('runs the tool for the pilot branch', async () => {
    const { deps, route } = harness(3, new Set([3]));
    const result = await executeAgentTool('admin_branches_list', {}, baseCtx, deps);
    expect(result.ok).toBe(true);
    expect(route).toHaveBeenCalledTimes(1);
  });

  it('refuses another branch before the route runs, and audits the refusal', async () => {
    const { deps, route, audit } = harness(4, new Set([3]));
    const result = await executeAgentTool('admin_branches_list', {}, baseCtx, deps);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('BRANCH_NOT_IN_PILOT');
      expect(result.status).toBe(403);
    }
    expect(route).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit.mock.calls[0][0]).toMatchObject({ status: 'denied', tool: 'admin_branches_list' });
  });

  it('refuses a session with no active branch while the fence is set', async () => {
    const { deps, route } = harness(null, new Set([3]));
    const result = await executeAgentTool('admin_branches_list', {}, baseCtx, deps);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('BRANCH_NOT_IN_PILOT');
    expect(route).not.toHaveBeenCalled();
  });

  it('changes nothing when no fence is configured', async () => {
    const { deps, route } = harness(9, null);
    const result = await executeAgentTool('admin_branches_list', {}, baseCtx, deps);
    expect(result.ok).toBe(true);
    expect(route).toHaveBeenCalledTimes(1);
  });

  it('reads the fence from the environment when no override is given', async () => {
    const previous = process.env[AGENT_TOOL_PILOT_BRANCHES_ENV];
    process.env[AGENT_TOOL_PILOT_BRANCHES_ENV] = '3';
    try {
      const { deps, route } = harness(4, null);
      delete (deps as { pilotBranches?: unknown }).pilotBranches;
      const result = await executeAgentTool('admin_branches_list', {}, baseCtx, deps);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('BRANCH_NOT_IN_PILOT');
      expect(route).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env[AGENT_TOOL_PILOT_BRANCHES_ENV];
      else process.env[AGENT_TOOL_PILOT_BRANCHES_ENV] = previous;
    }
  });
});

describe('pilot refusal is not an escalation', () => {
  it('is treated as configuration, like the flag being off', () => {
    const refused = {
      ok: false as const,
      tool: 'admin_branches_list',
      auditId: 'a-1',
      status: 403,
      code: 'BRANCH_NOT_IN_PILOT',
      message: 'not available',
      durationMs: 3,
    };
    expect(escalationReasonForResult(refused)).toBeNull();
  });
});
