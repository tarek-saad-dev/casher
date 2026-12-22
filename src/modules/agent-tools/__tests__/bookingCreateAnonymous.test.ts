import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('../service/shiftGuard', () => ({
  requireOwnOpenShift: vi.fn(async ({ shiftMoveId }: { shiftMoveId: number }) =>
    shiftMoveId === 14434
      ? { ok: true, shiftMoveId }
      : { ok: false, code: 'SHIFT_NOT_OWNED', message: 'not this identity shift' },
  ),
}));

vi.mock('../service/identity', () => ({
  resolveServiceIdentity: vi.fn(),
  mintServiceSessionCookie: vi.fn(() => 'pos_session=minted'),
}));

import { requireOwnOpenShift } from '../service/shiftGuard';
import {
  AGENT_TOOL_SCOPES,
  agentToolsForScope,
  findAnyAgentTool,
} from '../catalogs';
import { SERVICE_ADMIN_TOOL_CATALOG } from '../catalogs/serviceAdmin';
import { validateAgentToolInput } from '../inputSchema';
import { buildServiceToken, hashServiceTokenSecret } from '../service/serviceToken';
import { runServiceToolCall, type ServiceCallDeps } from '../service/serviceCall';
import type { AgentToolAuditEntry } from '../audit';
import type { ServiceRegistryLoad } from '../service/registry';
import type { LoopbackRequest, LoopbackResponse } from '../service/loopback';
import type { AgentServiceTokenEntry } from '../service/serviceToken';

const TENANT = '413d433e-f36b-1410-8820-009ec495c7e1';
const SECRET = 'p'.repeat(43);
const TOKEN = buildServiceToken('inst-proof-01', SECRET);
const TOOL = 'booking_create_anonymous';

const anonymous = SERVICE_ADMIN_TOOL_CATALOG.find((tool) => tool.name === TOOL)!;
const CANCEL = 'booking_cancel_anonymous';
const cancelTool = SERVICE_ADMIN_TOOL_CATALOG.find((tool) => tool.name === CANCEL)!;

describe('booking_create_anonymous catalog placement', () => {
  it('is reachable by name and sits in the service_admin scope only', () => {
    expect(findAnyAgentTool(TOOL)).toBe(anonymous);
    expect(AGENT_TOOL_SCOPES.service_admin).toContain(anonymous);
    expect(agentToolsForScope('cashier').some((tool) => tool.name === TOOL)).toBe(false);
    expect(agentToolsForScope('cashier_write').some((tool) => tool.name === TOOL)).toBe(false);
    expect(agentToolsForScope('manager').some((tool) => tool.name === TOOL)).toBe(false);
  });

  it('declares itself admin only, shift-free and a write', () => {
    expect(anonymous.serviceAdminOnly).toBe(true);
    expect(anonymous.shiftRequired).toBe(false);
    expect(anonymous.risk).toBe('write');
    expect(anonymous.method).toBe('POST');
    expect(anonymous.routePath).toBe('/api/bookings');
  });
});

describe('booking_cancel_anonymous', () => {
  it('is admin only, shift free and paired with the create tool', () => {
    expect(cancelTool.serviceAdminOnly).toBe(true);
    expect(cancelTool.shiftRequired).toBe(false);
    expect(findAnyAgentTool(CANCEL)).toBe(cancelTool);
    expect(agentToolsForScope('cashier').some((tool) => tool.name === CANCEL)).toBe(false);
    expect(agentToolsForScope('cashier_write').some((tool) => tool.name === CANCEL)).toBe(false);
  });

  it('cancels only a booking with no client', async () => {
    const ctxFor = (clientId: number | null, status = 200) =>
      ({
        tenantId: TENANT,
        branchId: 1,
        userId: 13,
        pathParams: { id: '9001' },
        call: async () => ({ status, data: { booking: { BookingID: 9001, ClientID: clientId } } }),
      }) as never;

    await expect(cancelTool.prepare!({}, ctxFor(null))).resolves.toEqual({});
    await expect(cancelTool.prepare!({}, ctxFor(41))).rejects.toThrow();
    await expect(cancelTool.prepare!({}, ctxFor(null, 404))).rejects.toThrow();
  });
});

describe('booking_create_anonymous input', () => {
  const ok = {
    empId: 12,
    proId: 3,
    bookingDate: '2026-12-31',
    startTime: '21:30',
    displayName: 'زياد',
  };

  it('accepts exactly branch, barber, service, date, time and a name', () => {
    const result = validateAgentToolInput(anonymous, ok);
    expect(result.ok).toBe(true);
  });

  it('refuses a phone number, a client id or a client name', () => {
    for (const extra of [{ clientPhone: '01000000000' }, { clientId: 5 }, { clientName: 'زياد' }]) {
      const result = validateAgentToolInput(anonymous, { ...ok, ...extra });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.join(' ')).toContain('unknown input');
    }
  });

  it('takes no name when nobody named the client, and still needs a service', async () => {
    const noName = validateAgentToolInput(anonymous, { ...ok, displayName: '' });
    const noService = validateAgentToolInput(anonymous, { ...ok, proId: undefined });
    expect(noName.ok).toBe(true);
    expect(noService.ok).toBe(true);
    await expect(
      anonymous.prepare!(
        { bookingDate: '2026-12-31', startTime: '21:30', empId: '12' },
        { call: async () => ({ status: 200, data: { services: [] } }) } as never,
      ),
    ).rejects.toThrow();
    const body = anonymous.bodyMap!({ ...ok, displayName: '' } as unknown as Record<string, string>);
    expect(body.notes).toBeUndefined();
    expect(body.clientId).toBeUndefined();
  });

  it('carries the catalog price and duration of every service', async () => {
    const ctx = {
      call: async () => ({
        status: 200,
        data: {
          services: [
            { ProID: 16, SPrice: 1500, DurationMinutes: 90 },
            { ProID: 9, SPrice: 200, DurationMinutes: 30 },
          ],
        },
      }),
    } as never;
    const prepared = await anonymous.prepare!(
      { empId: '12', serviceIds: '16,9', bookingDate: '2026-12-22', startTime: '21:00' },
      ctx,
    );
    const body = anonymous.bodyMap!(prepared as Record<string, string>);
    expect(body.services).toEqual([
      { proId: 16, price: 1500, durationMinutes: 90 },
      { proId: 9, price: 200, durationMinutes: 30 },
    ]);
  });

  it('carries more than one service when asked', () => {
    const body = anonymous.bodyMap!({
      empId: '12',
      serviceIds: '16, 9',
      bookingDate: '2026-12-22',
      startTime: '21:00',
      displayName: '',
    } as unknown as Record<string, string>);
    expect(body.services).toEqual([{ proId: 16 }, { proId: 9 }]);
    expect(body.notes).toBeUndefined();
  });

  it('sends no client field at all, and keeps the name on the booking', () => {
    const body = anonymous.bodyMap!(ok as unknown as Record<string, string>);
    expect(Object.keys(body).sort()).toEqual(['bookingDate', 'empId', 'notes', 'services', 'source', 'startTime', 'status']);
    expect(body.status).toBe('confirmed');
    expect(body.clientId).toBeUndefined();
    expect(body.notes).toBe('الاسم: زياد');
    expect(body.services).toEqual([{ proId: 3 }]);
    expect(body.source).toBe('admin');
  });
});

const tokenEntry = (overrides: Partial<AgentServiceTokenEntry> = {}): AgentServiceTokenEntry => ({
  id: 'inst-proof-01',
  name: 'Instinct proof (temporary)',
  secretSha256: hashServiceTokenSecret(SECRET),
  tenantId: TENANT,
  runAsUserId: 13,
  branchIds: [1],
  tools: [TOOL],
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

function harness(input: {
  readonly entry?: AgentServiceTokenEntry;
  readonly userLevel?: 'admin' | 'user';
} = {}) {
  const auditEntries: AgentToolAuditEntry[] = [];
  const invocations: LoopbackRequest[] = [];
  const invoke = vi.fn(async (request: LoopbackRequest): Promise<LoopbackResponse> => {
    invocations.push(request);
    if (request.method === 'GET' && request.path === '/api/services') {
      return {
        status: 200,
        data: { services: [{ ProID: 3, SPrice: 200, DurationMinutes: 30 }] },
      };
    }
    return { status: 201, data: { bookingId: 9001 } };
  });
  const entry = input.entry ?? tokenEntry();
  const deps: ServiceCallDeps = {
    enabled: () => true,
    loadRegistry: () => registry(entry),
    findTool: (name) => (name === TOOL ? anonymous : null),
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
  requestId: 'req-anon-1',
  origin: 'https://ops.cutsaloon.com',
};

const call = {
  tool: TOOL,
  branchId: 1,
  input: {
    empId: 12,
    proId: 3,
    bookingDate: '2026-12-31',
    startTime: '21:30',
    displayName: 'زياد',
  },
};

describe('booking_create_anonymous over the bridge', () => {
  beforeEach(() => {
    vi.mocked(requireOwnOpenShift).mockClear();
  });

  it('creates the booking with no client and audits the call as Instinct', async () => {
    const { deps, auditEntries, invocations } = harness();
    const result = await runServiceToolCall(call, ctx, deps);

    expect(result.status).toBe(201);
    expect(result.body).toMatchObject({ ok: true, tool: TOOL, branchId: 1, data: { bookingId: 9001 } });
    expect(invocations).toHaveLength(2);
    expect(invocations[1]).toMatchObject({
      path: '/api/bookings',
      method: 'POST',
      cookie: 'pos_session=minted',
      caller: 'Instinct proof (temporary)',
    });
    const body = invocations[1]!.body as Record<string, unknown>;
    expect(body.clientId).toBeUndefined();
    expect(body.notes).toBe('الاسم: زياد');
    // No shift is named or looked up: the route has no shift gate and a booking is not money.
    expect(requireOwnOpenShift).not.toHaveBeenCalled();
    expect(auditEntries).toHaveLength(1);
    expect(auditEntries[0]).toMatchObject({
      tool: TOOL,
      status: 'success',
      httpStatus: 201,
      actor: 'instinct',
      actorRef: 'Instinct proof (temporary)',
      userId: 13,
      branchId: 1,
    });
  });

  it('refuses a token that runs as branch staff, before the route is reached', async () => {
    const { deps, invoke, auditEntries } = harness({ userLevel: 'user' });
    const result = await runServiceToolCall(call, ctx, deps);

    expect(result.status).toBe(403);
    expect(result.body.code).toBe('ADMIN_REQUIRED');
    expect(invoke).not.toHaveBeenCalled();
    expect(auditEntries[0]).toMatchObject({ tool: TOOL, status: 'denied', errorCode: 'ADMIN_REQUIRED' });
  });

  it('refuses a token whose tool list does not name it', async () => {
    const { deps, invoke } = harness({
      entry: tokenEntry({ tools: ['cashier_bookings'] }),
    });
    const result = await runServiceToolCall(call, ctx, deps);

    expect(result.status).toBe(403);
    expect(result.body.code).toBe('TOOL_NOT_ALLOWED');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('refuses a token with no tool list, which is the branch cashier scope', async () => {
    const { deps, invoke } = harness({ entry: tokenEntry({ tools: null }) });
    const result = await runServiceToolCall(call, ctx, deps);

    expect(result.status).toBe(403);
    expect(result.body.code).toBe('TOOL_NOT_ALLOWED');
    expect(invoke).not.toHaveBeenCalled();
  });
});
