import { describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

vi.mock('../service/shiftGuard', () => ({
  requireOwnOpenShift: vi.fn(async () => ({
    ok: false,
    code: 'SHIFT_NOT_OPEN',
    message: 'no open shift for this identity',
  })),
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

import { PARTNER_ADMIN_TOOL_CATALOG } from '../catalogs/partnerAdmin';
import { PARTNER_ADMIN_ROUTE_LOADERS } from '../catalogs/partnerAdminLoaders';
import { AGENT_TOOL_CATALOG } from '../catalog';
import { CASHIER_AGENT_TOOL_CATALOG } from '../catalogs/cashier';
import { CASHIER_REPORT_TOOL_CATALOG } from '../catalogs/cashierReports';
import { CASHIER_WRITE_TOOL_CATALOG } from '../catalogs/cashierWrites';
import { CASHIER_ADMIN_WRITE_TOOL_CATALOG } from '../catalogs/cashierAdminWrites';
import { SERVICE_ADMIN_TOOL_CATALOG } from '../catalogs/serviceAdmin';
import { USER_ADMIN_TOOL_CATALOG } from '../catalogs/userAdmin';
import { agentToolScopeOf, agentToolsForScope, findAnyAgentTool } from '../catalogs';
import { buildServiceToken, hashServiceTokenSecret } from '../service/serviceToken';
import { runServiceToolCall, type ServiceCallDeps } from '../service/serviceCall';
import type { ServiceRegistryLoad } from '../service/registry';
import type { LoopbackRequest, LoopbackResponse } from '../service/loopback';
import type { AgentToolAuditEntry } from '../audit';

const repoRoot = process.cwd();

function moduleToFile(routeModule: string): string {
  return path.join(repoRoot, `${routeModule.replace(/^@\//, 'src/')}.ts`);
}

describe('partner administration catalog', () => {
  it('exposes the partner tools with unique names', () => {
    expect(PARTNER_ADMIN_TOOL_CATALOG.map((tool) => tool.name).sort()).toEqual([
      'admin_partners_overrides_save',
      'partner_fee_get',
      'partner_fee_set',
      'partner_share_create',
      'partner_share_end',
      'partner_share_update',
      'partner_shares_list',
    ]);
  });

  it('reuses no name from any other scope', () => {
    const taken = new Set(
      [
        ...AGENT_TOOL_CATALOG,
        ...CASHIER_AGENT_TOOL_CATALOG,
        ...CASHIER_REPORT_TOOL_CATALOG,
        ...CASHIER_WRITE_TOOL_CATALOG,
        ...CASHIER_ADMIN_WRITE_TOOL_CATALOG,
        ...SERVICE_ADMIN_TOOL_CATALOG,
      ].map((tool) => tool.name),
    );
    for (const tool of PARTNER_ADMIN_TOOL_CATALOG) {
      expect(taken.has(tool.name), `${tool.name} collides`).toBe(false);
    }
  });

  it('ships every tool with a route file exporting the method it declares', () => {
    const exportByMethod: Record<string, RegExp> = {
      GET: /export\s+async\s+function\s+GET/,
      POST: /export\s+async\s+function\s+POST/,
      PATCH: /export\s+async\s+function\s+PATCH/,
      PUT: /export\s+async\s+function\s+PUT/,
      DELETE: /export\s+async\s+function\s+DELETE/,
    };
    for (const tool of PARTNER_ADMIN_TOOL_CATALOG) {
      const file = moduleToFile(tool.routeModule);
      expect(existsSync(file), `${tool.name}: missing ${file}`).toBe(true);
      expect(readFileSync(file, 'utf8'), `${tool.name}: ${tool.routeModule}`).toMatch(
        exportByMethod[tool.method]!,
      );
      const fromPath = path.join(
        repoRoot,
        'src/app',
        `${tool.routePath.replace(/^\//, '')}/route.ts`,
      );
      expect(moduleToFile(tool.routeModule)).toBe(fromPath);
    }
  });

  it('has a loader for every tool and nothing extra', () => {
    expect(Object.keys(PARTNER_ADMIN_ROUTE_LOADERS).sort()).toEqual(
      PARTNER_ADMIN_TOOL_CATALOG.map((tool) => tool.name).sort(),
    );
  });

  it('keeps reads read-only and makes every write approvable and dry-runnable', () => {
    for (const tool of PARTNER_ADMIN_TOOL_CATALOG) {
      expect(tool.checks.length).toBeGreaterThan(0);
      if (tool.risk === 'read') {
        expect(tool.method).toBe('GET');
        expect(tool.requiresApproval).toBeUndefined();
        expect(tool.serviceAdminOnly).toBeUndefined();
      } else {
        expect(tool.requiresApproval).toBe(true);
        expect(tool.serviceAdminOnly).toBe(true);
        expect(tool.dryRunSupported).toBe(true);
        const dryRun = (tool.body ?? []).find((field) => field.name === 'dryRun');
        expect(dryRun, `${tool.name} must accept dryRun`).toBeDefined();
        expect(dryRun?.type).toBe('boolean');
      }
    }
  });

  it('lives only in the service scope, so no assistant turn is offered it', () => {
    for (const tool of PARTNER_ADMIN_TOOL_CATALOG) {
      expect(agentToolScopeOf(tool.name)).toBe('service_admin');
      expect(findAnyAgentTool(tool.name)?.name).toBe(tool.name);
    }
    expect(agentToolsForScope('service_admin')).toEqual([
      ...SERVICE_ADMIN_TOOL_CATALOG,
      ...PARTNER_ADMIN_TOOL_CATALOG,
      ...USER_ADMIN_TOOL_CATALOG,
    ]);
    const offered = new Set(
      [...agentToolsForScope('cashier'), ...agentToolsForScope('cashier_write')].map((t) => t.name),
    );
    for (const tool of PARTNER_ADMIN_TOOL_CATALOG) {
      expect(offered.has(tool.name)).toBe(false);
    }
  });
});

const TENANT = '413d433e-f36b-1410-8820-009ec495c7e1';
const SECRET = 'p'.repeat(43);
const TOKEN = buildServiceToken('inst-partner-01', SECRET);

const dryRunWrite = PARTNER_ADMIN_TOOL_CATALOG.find((tool) => tool.name === 'partner_share_create')!;
const plainWrite = PARTNER_ADMIN_TOOL_CATALOG.find((tool) => tool.name === 'admin_partners_overrides_save')!;

const registry = (overrides: { approvedWrites?: string[]; writes?: boolean } = {}): ServiceRegistryLoad => ({
  ok: true,
  source: 'test',
  registry: {
    version: 1,
    tokens: [
      {
        id: 'inst-partner-01',
        name: 'Instinct partner',
        secretSha256: hashServiceTokenSecret(SECRET),
        tenantId: TENANT,
        runAsUserId: 13,
        branchIds: [1],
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
    return { status: 200, data: { ok: true, dryRun: true } };
  });
  const deps: ServiceCallDeps = {
    enabled: () => true,
    loadRegistry: () => registry(),
    findTool: (name) =>
      name === dryRunWrite.name || name === plainWrite.name ? (name === dryRunWrite.name ? dryRunWrite : plainWrite) : null,
    toolsForToken: () => [dryRunWrite, plainWrite],
    invoke,
    audit: async (entry) => {
      auditEntries.push(entry);
    },
    now: () => 1000,
    loopbackOrigin: () => 'http://127.0.0.1:3000',
  };
  return { deps, auditEntries, invocations, invoke };
}

const ctx = { authorization: `Bearer ${TOKEN}`, requestId: 'req-partner', origin: 'https://ops.cutsaloon.com' };

describe('dry runs on the partner writes', () => {
  it('lets a dry run past the approval gate and the open-shift gate', async () => {
    const { deps, invocations, auditEntries } = harness();
    const result = await runServiceToolCall(
      {
        tool: 'partner_share_create',
        branchId: 1,
        input: {
          partnerCode: 'P9',
          partnerName: 'Test Partner',
          sharePercent: '5',
          effectiveFrom: '2026-12-01',
          dryRun: true,
        },
      },
      ctx,
      deps,
    );

    expect(result.status).toBe(200);
    expect(invocations).toHaveLength(1);
    expect(invocations[0]).toMatchObject({ path: '/api/admin/partners/shares', method: 'POST' });
    expect(invocations[0]!.body).toMatchObject({ dryRun: true, sharePercent: 5 });
    expect((invocations[0]!.body as Record<string, unknown>).shiftMoveId).toBeUndefined();
    expect(auditEntries).toHaveLength(1);
    expect(auditEntries[0]).toMatchObject({ tool: 'partner_share_create', status: 'success', actor: 'instinct' });
  });

  it('still refuses the real write until the owner approves it', async () => {
    const { deps, invoke } = harness();
    const result = await runServiceToolCall(
      {
        tool: 'partner_share_create',
        branchId: 1,
        input: {
          partnerCode: 'P9',
          partnerName: 'Test Partner',
          sharePercent: '5',
          effectiveFrom: '2026-12-01',
          shiftMoveId: 14434,
        },
      },
      ctx,
      deps,
    );

    expect(result.status).toBe(403);
    expect(result.body.code).toBe('APPROVAL_REQUIRED');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('refuses a real write with no open shift even after approval', async () => {
    const { deps, invoke } = harness();
    const approved = registry({ approvedWrites: ['admin_partners_overrides_save'] });
    const result = await runServiceToolCall(
      {
        tool: 'admin_partners_overrides_save',
        branchId: 1,
        input: { year: 2026, month: 12, revision: 'abc', entries: '[]', shiftMoveId: 14434 },
      },
      ctx,
      { ...deps, loadRegistry: () => approved },
    );

    expect(result.status).toBe(403);
    expect(result.body.code).toBe('SHIFT_NOT_OPEN');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('refuses an approved write with no shiftMoveId at all', async () => {
    const { deps, invoke } = harness();
    const approved = registry({ approvedWrites: ['admin_partners_overrides_save'] });
    const result = await runServiceToolCall(
      {
        tool: 'admin_partners_overrides_save',
        branchId: 1,
        input: { year: 2026, month: 12, revision: 'abc', entries: '[]' },
      },
      ctx,
      { ...deps, loadRegistry: () => approved },
    );

    expect(result.status).toBe(400);
    expect(result.body.code).toBe('SHIFT_REQUIRED');
    expect(invoke).not.toHaveBeenCalled();
  });
});
