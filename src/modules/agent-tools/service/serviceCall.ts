/**
 * The read bridge: one service-token call, from bearer to audit row.
 *
 * Order of operations:
 *   1. flag — inert unless AGENT_TOOLS_P1 is on, exactly like the in-POS surface
 *   2. registry — no configured token means no bridge at all (404)
 *   3. bearer — id lookup, constant-time secret compare, revocation, expiry
 *   4. catalog — the tool must exist, must be a read, and must be in this token's set
 *   5. branch — the named branch must be one the token holds; the session is minted for it
 *   6. input — the tool's declared fields only, same validator the bot uses
 *   7. identity — a real user row and a real branch row, then an ordinary signed session
 *   8. route — the wrapped route runs over loopback with that session, so its own checks decide
 *   9. audit — one row, actor `instinct`, the token name, and the identity the call ran as
 *
 * There is no permission logic here beyond the token's own grant. The authorization is the route's,
 * unchanged; a leaked token reaches exactly the read tools of the branches it names, and nothing
 * else, because the URL comes from the catalog and never from the request.
 */
import 'server-only';
import { createLogger } from '@/lib/observability/logger';
import { agentToolsForScope, findAnyAgentTool } from '../catalogs';
import { resolveAgentToolPath, validateAgentToolInput, type AgentToolInput } from '../inputSchema';
import type { AgentToolDefinition } from '../types';
import {
  buildAuditEntry,
  redactAgentToolArgs,
  type AgentToolAuditEntry,
  type AgentToolAuditSink,
  type AgentToolAuditStatus,
} from '../audit';
import { selectAgentToolAuditSink } from '../sinkConfig';
import { isAgentToolsP1Enabled } from '../featureFlag';
import { loadServiceTokenRegistry, type ServiceRegistryLoad } from './registry';
import { verifyServiceBearer, type AgentServiceTokenEntry } from './serviceToken';
import { mintServiceSessionCookie, resolveServiceIdentity, type ServiceIdentityResult } from './identity';
import { requireOwnOpenShift } from './shiftGuard';
import {
  invokeRouteOverLoopback,
  type LoopbackRequest,
  type LoopbackResponse,
} from './loopback';

const serviceLogger = createLogger({ scope: 'agent-tools' });

export const AGENT_SERVICE_SCOPE = 'cashier' as const;

export type ServiceCallContext = {
  readonly authorization: string | null;
  readonly requestId: string | null;
  /** Public origin of the request, used only for the response envelope, never for the hop. */
  readonly origin: string;
};

export type ServiceCallOutcome = { readonly status: number; readonly body: Record<string, unknown> };

export type ServiceCallDeps = {
  readonly enabled?: () => boolean;
  readonly loadRegistry?: () => ServiceRegistryLoad;
  readonly findTool?: (name: string) => AgentToolDefinition | null;
  readonly toolsForToken?: (token: AgentServiceTokenEntry) => readonly AgentToolDefinition[];
  readonly resolveIdentity?: (input: {
    runAsUserId: number;
    branchId: number;
    tenantId: string;
  }) => Promise<ServiceIdentityResult>;
  readonly invoke?: (request: LoopbackRequest) => Promise<LoopbackResponse>;
  readonly audit?: AgentToolAuditSink;
  readonly now?: () => number;
  readonly loopbackOrigin?: () => string;
};

type ParsedCall = {
  readonly tool: string;
  readonly input: AgentToolInput;
  readonly branchId: number | null;
};

function notFound(): ServiceCallOutcome {
  return { status: 404, body: { ok: false, code: 'NOT_FOUND', message: 'Not found' } };
}

function parseCallBody(raw: unknown): ParsedCall | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const tool = typeof record.tool === 'string' ? record.tool.trim() : '';
  if (tool === '') return null;

  const rawInput = record.input;
  if (rawInput !== undefined && rawInput !== null && (typeof rawInput !== 'object' || Array.isArray(rawInput))) {
    return null;
  }
  const input: Record<string, string | number | boolean | null | undefined> = {};
  if (rawInput && typeof rawInput === 'object') {
    for (const [key, value] of Object.entries(rawInput as Record<string, unknown>)) {
      if (
        value === null ||
        typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean'
      ) {
        input[key] = value;
      }
    }
  }

  let branchId: number | null = null;
  if (record.branchId !== undefined && record.branchId !== null) {
    const value = typeof record.branchId === 'string' ? Number(record.branchId) : record.branchId;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return null;
    branchId = value;
  }

  return { tool, input, branchId };
}

/** Origin for the internal hop. Loopback by default so the call never crosses the proxy. */
export function serviceLoopbackOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const configured = String(env.AGENT_SERVICE_ORIGIN ?? '').trim();
  return configured !== '' ? configured : 'http://127.0.0.1:3000';
}

/**
 * What a token may call.
 *
 * A token that names its tools gets exactly those, resolved across both catalogs, so a manager tool
 * is reachable when the registry names it and never otherwise. A token that names none falls back to
 * the cashier scope, which is the branch-bound surface. The registry is the list that decides; this
 * function only resolves names to definitions.
 */
function defaultToolsForToken(token: AgentServiceTokenEntry): readonly AgentToolDefinition[] {
  if (token.tools === null) return agentToolsForScope(AGENT_SERVICE_SCOPE);
  return token.tools
    .map((name) => findAnyAgentTool(name))
    .filter((definition): definition is AgentToolDefinition => definition !== null);
}

/** Body fields arrive validated as canonical strings; the route expects its own JSON types. */
function typedBody(
  definition: AgentToolDefinition,
  values: Readonly<Record<string, string>>,
): Record<string, unknown> {
  if (definition.bodyMap) return definition.bodyMap(values);
  const body: Record<string, unknown> = {};
  for (const field of definition.body ?? []) {
    const value = values[field.name];
    if (value === undefined) continue;
    body[field.name] = field.type === 'integer' ? Number(value) : value;
  }
  return body;
}

export type ServiceToolGrantResult =
  | { readonly ok: true; readonly token: AgentServiceTokenEntry; readonly source: string }
  | { readonly ok: false; readonly status: number; readonly body: Record<string, unknown> };

/**
 * The bridge's gate, as its own function so the route reads like every other route in the app:
 * authenticate first, then do the work.
 *
 * It is a non-tenant gate on purpose. The token resolves to a staff identity, and the route that
 * the call reaches then runs the full tenant gate (membership, active location, subscription, app
 * entitlement, branch and page permissions) as that identity. This function only decides whether
 * the caller holds a live, unrevoked, in-scope token at all.
 */
export function requireServiceToolGrant(
  authorization: string | null,
  deps: { readonly enabled?: () => boolean; readonly loadRegistry?: () => ServiceRegistryLoad; readonly now?: () => number } = {},
): ServiceToolGrantResult {
  const enabled = deps.enabled ?? (() => isAgentToolsP1Enabled());
  const loadRegistry = deps.loadRegistry ?? (() => loadServiceTokenRegistry());
  const now = deps.now ?? (() => Date.now());

  if (!enabled()) return { ok: false, status: 404, body: { ok: false, code: 'NOT_FOUND', message: 'Not found' } };

  const loaded = loadRegistry();
  if (!loaded.ok) {
    if (loaded.code === 'SERVICE_NOT_CONFIGURED') {
      return { ok: false, status: 404, body: { ok: false, code: 'NOT_FOUND', message: 'Not found' } };
    }
    serviceLogger.error('agent_service_registry_invalid', { message: loaded.message });
    return {
      ok: false,
      status: 503,
      body: { ok: false, code: 'SERVICE_REGISTRY_INVALID', message: 'Service bridge is misconfigured' },
    };
  }

  const verified = verifyServiceBearer(authorization, loaded.registry, now());
  if (!verified.ok) {
    return {
      ok: false,
      status: verified.status,
      body: { ok: false, code: verified.code, message: verified.message },
    };
  }
  return { ok: true, token: verified.token, source: loaded.source };
}

export async function runServiceToolCall(
  rawBody: unknown,
  ctx: ServiceCallContext,
  deps: ServiceCallDeps = {},
): Promise<ServiceCallOutcome> {
  const enabled = deps.enabled ?? (() => isAgentToolsP1Enabled());
  const now = deps.now ?? (() => Date.now());
  const started = now();
  const audit = deps.audit ?? selectAgentToolAuditSink();
  const loadRegistry = deps.loadRegistry ?? (() => loadServiceTokenRegistry());
  const findTool = deps.findTool ?? findAnyAgentTool;
  const toolsForToken = deps.toolsForToken ?? defaultToolsForToken;
  const resolveIdentity = deps.resolveIdentity ?? resolveServiceIdentity;
  const invoke = deps.invoke ?? invokeRouteOverLoopback;
  const loopbackOrigin = deps.loopbackOrigin ?? (() => serviceLoopbackOrigin());

  if (!enabled()) return notFound();

  const loaded = loadRegistry();
  if (!loaded.ok) {
    if (loaded.code === 'SERVICE_NOT_CONFIGURED') return notFound();
    serviceLogger.error('agent_service_registry_invalid', { message: loaded.message });
    return {
      status: 503,
      body: { ok: false, code: 'SERVICE_REGISTRY_INVALID', message: 'Service bridge is misconfigured' },
    };
  }

  const verified = verifyServiceBearer(ctx.authorization, loaded.registry, now());
  if (!verified.ok) {
    return { status: verified.status, body: { ok: false, code: verified.code, message: verified.message } };
  }
  const token = verified.token;

  // Fields the resolved tool marked as secret. Empty until the tool is known, and the redaction
  // helper still masks anything that looks like a secret on its own.
  let secretFields: readonly string[] = [];

  const writeAudit = async (input: {
    readonly tool: string;
    readonly args: unknown;
    readonly status: AgentToolAuditStatus;
    readonly httpStatus: number | null;
    readonly code: string | null;
    readonly branchId: number | null;
  }): Promise<string> => {
    const entry: AgentToolAuditEntry = buildAuditEntry({
      tool: input.tool,
      caller: { userId: token.runAsUserId, tenantId: token.tenantId, branchId: input.branchId },
      args: redactAgentToolArgs(input.args, secretFields),
      status: input.status,
      httpStatus: input.httpStatus,
      errorCode: input.code,
      durationMs: Math.max(0, now() - started),
      requestId: ctx.requestId,
      actor: 'instinct',
      actorRef: token.name,
    });
    try {
      await audit(entry);
    } catch (error) {
      serviceLogger.error('agent_tool_audit_failed', {
        tool: input.tool,
        status: input.status,
        auditId: entry.auditId,
        error: error instanceof Error ? error.message : 'audit sink failed',
      });
    }
    return entry.auditId;
  };

  const refuse = async (input: {
    readonly status: number;
    readonly code: string;
    readonly message: string;
    readonly tool: string;
    readonly args?: unknown;
    readonly branchId?: number | null;
    readonly auditStatus?: AgentToolAuditStatus;
  }): Promise<ServiceCallOutcome> => {
    const auditId = await writeAudit({
      tool: input.tool,
      args: input.args ?? null,
      status: input.auditStatus ?? 'denied',
      httpStatus: input.status,
      code: input.code,
      branchId: input.branchId ?? null,
    });
    return {
      status: input.status,
      body: {
        ok: false,
        code: input.code,
        message: input.message,
        tool: input.tool,
        branchId: input.branchId ?? null,
        auditId,
      },
    };
  };

  const parsed = parseCallBody(rawBody);
  if (!parsed) {
    return refuse({
      status: 400,
      code: 'INVALID_REQUEST',
      message: 'Body must be {"tool":"<name>","input":{...},"branchId":<optional>}',
      tool: 'unknown',
      auditStatus: 'invalid_input',
    });
  }

  const definition = findTool(parsed.tool);
  if (definition) secretFields = definition.secretFields ?? [];
  if (!definition) {
    return refuse({
      status: 404,
      code: 'UNKNOWN_TOOL',
      message: `Unknown tool: ${parsed.tool}`,
      tool: parsed.tool,
      args: parsed.input,
      auditStatus: 'unknown_tool',
    });
  }

  if (definition.risk === 'write') {
    // A dry run commits nothing: it reaches the route's own validation and returns the before/after
    // it would produce. It needs no approval and no open shift, so a write can be previewed against
    // production before the owner approves the real one.
    const dryRun =
      definition.dryRunSupported === true &&
      (parsed.input.dryRun === true || parsed.input.dryRun === 'true');

    if (!token.writes) {
      return refuse({
        status: 403,
        code: 'WRITES_NOT_ENABLED',
        message: 'This token may read but not write',
        tool: definition.name,
        args: parsed.input,
      });
    }
    if (definition.requiresApproval && !dryRun && !token.approvedWrites.includes(definition.name)) {
      return refuse({
        status: 403,
        code: 'APPROVAL_REQUIRED',
        message: 'This write needs the owner explicit approval before it can run',
        tool: definition.name,
        args: parsed.input,
      });
    }
  }

  const allowedNames = new Set(toolsForToken(token).map((tool) => tool.name));
  if (!allowedNames.has(definition.name)) {
    return refuse({
      status: 403,
      code: 'TOOL_NOT_ALLOWED',
      message: 'This token may not call that tool',
      tool: definition.name,
      args: parsed.input,
    });
  }

  const branchId = parsed.branchId ?? token.branchIds[0] ?? null;
  if (branchId === null || !token.branchIds.includes(branchId)) {
    return refuse({
      status: 403,
      code: 'BRANCH_NOT_ALLOWED',
      message: 'This token may not read that branch',
      tool: definition.name,
      args: parsed.input,
    });
  }

  // The shift is the bridge's field, not the route's: it is validated here and never forwarded.
  let shiftMoveId: number | null = null;
  let routeInput = parsed.input;
  if (definition.risk === 'write') {
    const { shiftMoveId: _ignored, ...rest } = parsed.input as Record<string, unknown>;
    routeInput = rest as typeof parsed.input;

    // A dry run commits nothing: the route validates and returns the before/after it would
    // produce. It spends no shift and needs no approval, so a write can be previewed against
    // production before the owner approves the real one. The audit row is written either way.
    const isDryRunCall =
      definition.dryRunSupported === true &&
      (parsed.input.dryRun === true || parsed.input.dryRun === 'true');

    // A tool whose route has no shift gate may run without one. It is still a write: the minted
    // identity, the branch fence and the audit row are unchanged. Only a schedule entry uses this
    // (a booking, which the POS itself creates without a shift and which moves no money).
    if (!isDryRunCall && definition.shiftRequired !== false) {
      const rawShift = parsed.input.shiftMoveId;
      const numeric = typeof rawShift === 'number' ? rawShift : Number(String(rawShift ?? ''));
      if (!Number.isSafeInteger(numeric) || numeric <= 0) {
        return refuse({
          status: 400,
          code: 'SHIFT_REQUIRED',
          message: 'A write must name the open shift it runs under (shiftMoveId)',
          tool: definition.name,
          args: parsed.input,
          branchId,
          auditStatus: 'invalid_input',
        });
      }
      shiftMoveId = numeric;

      const shift = await requireOwnOpenShift({
        userId: token.runAsUserId,
        branchId,
        shiftMoveId,
      });
      if (!shift.ok) {
        return refuse({
          status: 403,
          code: shift.code,
          message: shift.message,
          tool: definition.name,
          args: parsed.input,
          branchId,
        });
      }
    }
  }

  const validation = validateAgentToolInput(definition, routeInput);
  // The token's branch is the fence. A route may accept its own branch parameter and honour it for
  // an admin, which would let one branch read or write another while the audit row recorded the
  // token's branch. Any branch parameter is dropped here, so the minted branch is the only one a
  // tool can reach.
  const fenceQuery = Object.fromEntries(
    Object.entries(validation.ok ? validation.query : {}).filter(
      ([key]) => !/^branch_?id$/i.test(key),
    ),
  );
  if (!validation.ok) {
    return refuse({
      status: 400,
      code: 'INVALID_INPUT',
      message: validation.errors.join('; '),
      tool: definition.name,
      args: parsed.input,
      branchId,
      auditStatus: 'invalid_input',
    });
  }

  const identity = await resolveIdentity({
    runAsUserId: token.runAsUserId,
    branchId,
    tenantId: token.tenantId,
  });
  if (!identity.ok) {
    return refuse({
      status: identity.status,
      code: identity.code,
      message: identity.message,
      tool: definition.name,
      args: parsed.input,
      branchId,
    });
  }

  // Admin-only tools are refused on the minted identity, not on the tool list: a token that runs as
  // branch staff reaches nothing here even if someone adds the name to its registry entry.
  if (definition.serviceAdminOnly && identity.identity.userLevel !== 'admin') {
    return refuse({
      status: 403,
      code: 'ADMIN_REQUIRED',
      message: 'This tool is admin only',
      tool: definition.name,
      args: parsed.input,
      branchId,
    });
  }

  const cookie = mintServiceSessionCookie({
    identity: identity.identity,
    tenantId: identity.tenantId,
    membershipId: identity.membershipId,
    branchId: identity.branchId,
    branchCode: identity.branchCode,
    nowMs: now(),
  });

  // A tool may need to resolve a name or a phone number into the id its route wants. That step runs
  // under the same minted session, so it sees exactly what the route call sees, and its own internal
  // calls are the same loopback hop as the final one.
  let bodyValues: Readonly<Record<string, string>> = Object.fromEntries(
    Object.entries(validation.body).filter(([key]) => !/^branch_?id$/i.test(key)),
  );
  if (definition.prepare) {
    const prepare = definition.prepare;
    try {
      bodyValues = await prepare(validation.body, {
        tenantId: token.tenantId,
        branchId,
        userId: token.runAsUserId,
        pathParams: validation.pathParams,
        call: async (input) => {
          const prepared = await invoke({
            origin: loopbackOrigin(),
            path: input.path,
            query: input.query ?? {},
            cookie,
            requestId: ctx.requestId,
            caller: token.name,
            method: input.method ?? 'GET',
            body: (input.method ?? 'GET') === 'GET' ? undefined : (input.body ?? {}),
          });
          return { status: prepared.status, data: prepared.data };
        },
      });
    } catch (error) {
      return refuse({
        status: 400,
        code: 'PREPARE_FAILED',
        message: error instanceof Error ? error.message : 'Could not resolve the request',
        tool: definition.name,
        args: parsed.input,
        branchId,
        auditStatus: 'invalid_input',
      });
    }
  }

  let response: LoopbackResponse;
  try {
    response = await invoke({
      origin: loopbackOrigin(),
      path: resolveAgentToolPath(definition, validation.pathParams),
      query: fenceQuery,
      cookie,
      requestId: ctx.requestId,
      caller: token.name,
      method: definition.method,
      body: definition.method === 'GET' ? undefined : typedBody(definition, bodyValues),
    });
  } catch (error) {
    return refuse({
      status: 502,
      code: 'UPSTREAM_UNAVAILABLE',
      message: error instanceof Error ? error.message : 'Route call failed',
      tool: definition.name,
      args: parsed.input,
      branchId,
      auditStatus: 'error',
    });
  }

  const succeeded = response.status >= 200 && response.status < 300;
  const auditStatus: AgentToolAuditStatus = succeeded
    ? 'success'
    : response.status === 401 || response.status === 403
      ? 'denied'
      : 'error';
  const errorCode = succeeded
    ? null
    : response.status === 401 || response.status === 403
      ? 'ROUTE_DENIED'
      : 'ROUTE_ERROR';

  const auditId = await writeAudit({
    tool: definition.name,
    args: parsed.input,
    status: auditStatus,
    httpStatus: response.status,
    code: errorCode,
    branchId,
  });

  return {
    status: response.status,
    body: {
      ok: succeeded,
      tool: definition.name,
      branchId,
      status: response.status,
      auditId,
      durationMs: Math.max(0, now() - started),
      ...(succeeded
        ? { data: response.data }
        : {
            code: errorCode,
            message: `Route returned HTTP ${response.status}`,
            data: response.data,
          }),
    },
  };
}

/** What this token may call, for discovery. Metadata only: no data, no permission. */
export async function listServiceTools(
  ctx: ServiceCallContext,
  deps: ServiceCallDeps = {},
): Promise<ServiceCallOutcome> {
  const enabled = deps.enabled ?? (() => isAgentToolsP1Enabled());
  const loadRegistry = deps.loadRegistry ?? (() => loadServiceTokenRegistry());
  const toolsForToken = deps.toolsForToken ?? defaultToolsForToken;
  const now = deps.now ?? (() => Date.now());

  if (!enabled()) return notFound();
  const loaded = loadRegistry();
  if (!loaded.ok) {
    if (loaded.code === 'SERVICE_NOT_CONFIGURED') return notFound();
    return {
      status: 503,
      body: { ok: false, code: 'SERVICE_REGISTRY_INVALID', message: 'Service bridge is misconfigured' },
    };
  }
  const verified = verifyServiceBearer(ctx.authorization, loaded.registry, now());
  if (!verified.ok) {
    return { status: verified.status, body: { ok: false, code: verified.code, message: verified.message } };
  }
  const token = verified.token;
  const allowed = token.tools === null
    ? toolsForToken(token)
    : toolsForToken(token).filter((tool) => token.tools?.includes(tool.name));

  return {
    status: 200,
    body: {
      ok: true,
      token: token.name,
      branches: token.branchIds,
      expiresAt: token.expiresAt,
      tools: allowed.map((tool) => ({
        name: tool.name,
        title: tool.title,
        description: tool.description,
        scope: tool.scope,
        risk: tool.risk,
        requiresApproval: tool.requiresApproval === true,
        pathParams: tool.pathParams,
        query: tool.query,
        body: tool.body ?? [],
      })),
    },
  };
}
