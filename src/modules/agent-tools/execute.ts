/**
 * Tool executor.
 *
 * Order of operations for every call:
 *   1. flag check — inert unless AGENT_TOOLS_P1 is on
 *   2. per-turn budget — never more than MAX_AGENT_TOOL_CALLS_PER_TURN in one bot turn
 *   3. catalog lookup — unknown names are refused, never guessed
 *   4. input validation — declared fields only, canonical values
 *   5. permission gate — the caller's own checks, re-run at call time
 *   6. route invocation — the real handler, in-process, with the caller's headers
 *   7. one audit line — success or refusal, always
 *
 * Steps 5 and 6 both run: the gate fails fast and says which check failed, and the route still
 * enforces its own checks. Nothing here bypasses a check because the caller is a bot.
 *
 * If the audit sink itself fails the tool result is not thrown away with it: see
 * `finalizeAgentToolCall` for the read/write policy.
 */
import 'server-only';
import { NextRequest } from 'next/server';
import { isAgentToolsP1Enabled } from './featureFlag';
import { findAnyAgentTool, loadAnyAgentToolRoute } from './catalogs';
import { buildAgentToolBody, resolveAgentToolPath, validateAgentToolInput, type AgentToolInput } from './inputSchema';
import { checkAgentToolAccess, type AgentToolCaller, type AgentToolGateResult } from './permissionGate';
import { buildAuditEntry, type AgentToolActor, type AgentToolAuditEntry, type AgentToolAuditSink, type AgentToolAuditStatus } from './audit';
import { selectAgentToolAuditSink } from './sinkConfig';
import {
  AGENT_TOOL_PILOT_BRANCHES_ENV,
  isBranchInPilotScope,
  parsePilotBranchIds,
} from './pilotScope';
import { invokeRouteOverLoopback } from './service/loopback';
import { createLogger } from '@/lib/observability/logger';
import {
  MAX_AGENT_TOOL_CALLS_PER_TURN,
  type AgentToolDefinition,
  type AgentToolRisk,
  type AgentToolRouteModule,
} from './types';

const auditFailureLogger = createLogger({ scope: 'agent-tools' });

const ANONYMOUS_CALLER: AgentToolCaller = {
  userId: null,
  userName: null,
  tenantId: null,
  branchId: null,
};

/**
 * Where a tool's `prepare` step reaches the app from. Loopback by default, the same origin the
 * service bridge uses: on the box the app cannot always reach its own public hostname, and the
 * bridge's own hop proves this one works. `AGENT_SERVICE_ORIGIN` overrides both.
 */
function prepareLoopbackOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const configured = String(env.AGENT_SERVICE_ORIGIN ?? '').trim();
  return configured !== '' ? configured : 'http://127.0.0.1:3000';
}

export type AgentToolCallContext = {
  /** Absolute origin used to build the in-process request URL, e.g. https://casher.example */
  readonly origin: string;
  /** Headers of the originating request (cookie, authorization, x-request-id) forwarded to the route. */
  readonly headers?: Headers | null;
  readonly requestId?: string | null;
  /** Shared budget for one bot turn. Omit for a single ungoverned call. */
  readonly budget?: AgentToolTurnBudget | null;
};

export type AgentToolCallResult =
  | {
      readonly ok: true;
      readonly tool: string;
      readonly auditId: string;
      readonly status: number;
      readonly data: unknown;
      readonly durationMs: number;
    }
  | {
      readonly ok: false;
      readonly tool: string;
      readonly auditId: string;
      readonly status: number;
      readonly code: string;
      readonly message: string;
      readonly durationMs: number;
    };

/**
 * Turn one call into its result, and write the audit line for it.
 *
 * Audit is written once per call, success or refusal, exactly as before. What changed is what
 * happens when that write fails:
 *
 * - a **read** keeps its result. Losing a list of branches because a log sink hiccuped would be a
 *   worse outcome than a missing audit row, and the call changed nothing.
 * - a **write** is refused to the caller with `AUDIT_UNAVAILABLE`. An unrecorded mutation cannot be
 *   proven afterwards, so the caller must not be told it succeeded.
 *
 * Both cases emit one `agent_tool_audit_failed` line carrying the tool, status and audit id, so the
 * gap is visible in the log instead of silent.
 *
 * Phase 1 has no write tools, so the write branch is policy, not a live path. When the first write
 * tool arrives, note the ordering: the route has already run by the time this runs, so refusing the
 * result does not undo the mutation. A genuinely fail-closed write needs the audit record written
 * *before* the route, with a completion update after, which is a change to this order of
 * operations and not something to fake here.
 */
export async function finalizeAgentToolCall(input: {
  readonly tool: string;
  readonly caller: AgentToolCaller;
  readonly args: unknown;
  readonly status: AgentToolAuditStatus;
  readonly httpStatus: number | null;
  readonly code: string | null;
  readonly message: string;
  readonly data: unknown;
  readonly durationMs: number;
  readonly requestId: string | null;
  readonly risk: AgentToolRisk;
  readonly audit: AgentToolAuditSink;
  /** Who asked: `staff` for the in-POS assistant, `instinct` for the bridge. Defaults to staff. */
  readonly actor?: AgentToolActor;
}): Promise<AgentToolCallResult> {
  const entry: AgentToolAuditEntry = buildAuditEntry({
    tool: input.tool,
    caller: input.caller,
    args: input.args,
    status: input.status,
    httpStatus: input.httpStatus,
    errorCode: input.code,
    durationMs: input.durationMs,
    requestId: input.requestId,
    actor: input.actor,
    actorName: input.caller.userName,
  });

  let auditError: string | null = null;
  try {
    await input.audit(entry);
  } catch (error) {
    auditError = error instanceof Error ? error.message : 'audit sink failed';
  }

  if (auditError !== null) {
    auditFailureLogger.error('agent_tool_audit_failed', {
      tool: input.tool,
      status: input.status,
      auditId: entry.auditId,
      risk: input.risk,
      error: auditError,
    });
    if (input.risk === 'write') {
      return {
        ok: false,
        tool: input.tool,
        auditId: entry.auditId,
        status: 503,
        code: 'AUDIT_UNAVAILABLE',
        message: 'Tool call refused: its audit record could not be written',
        durationMs: input.durationMs,
      };
    }
  }

  if (input.status === 'success') {
    return {
      ok: true,
      tool: input.tool,
      auditId: entry.auditId,
      status: input.httpStatus ?? 200,
      data: input.data,
      durationMs: input.durationMs,
    };
  }
  return {
    ok: false,
    tool: input.tool,
    auditId: entry.auditId,
    status: input.httpStatus ?? 500,
    code: input.code ?? 'ERROR',
    message: input.message,
    durationMs: input.durationMs,
  };
}

export type AgentToolExecuteDeps = {
  readonly enabled?: () => boolean;
  readonly checkAccess?: (definition: AgentToolDefinition) => Promise<AgentToolGateResult>;
  readonly loadRoute?: (definition: AgentToolDefinition) => Promise<AgentToolRouteModule>;
  readonly audit?: AgentToolAuditSink;
  readonly now?: () => number;
  /** Branch allowlist for a pilot. Defaults to `AGENT_TOOL_PILOT_BRANCH_IDS`; `null` means no fence. */
  readonly pilotBranches?: () => ReadonlySet<number> | null;
};

/** Mirrors the messaging read-tool registry: a fixed number of tool calls per turn. */
export class AgentToolTurnBudget {
  private used = 0;

  constructor(private readonly max: number = MAX_AGENT_TOOL_CALLS_PER_TURN) {}

  /** The ceiling this turn was created with. */
  get limit(): number {
    return this.max;
  }

  get remaining(): number {
    return Math.max(0, this.max - this.used);
  }

  consume(): boolean {
    if (this.used >= this.max) return false;
    this.used += 1;
    return true;
  }
}

const FORWARDED_HEADER_DENYLIST = new Set(['host', 'content-length', 'connection']);

function forwardHeaders(source?: Headers | null): Headers {
  const headers = new Headers();
  if (!source) return headers;
  source.forEach((value, key) => {
    if (!FORWARDED_HEADER_DENYLIST.has(key.toLowerCase())) headers.set(key, value);
  });
  return headers;
}

function buildRouteUrl(
  definition: AgentToolDefinition,
  pathParams: Readonly<Record<string, string>>,
  query: Readonly<Record<string, string>>,
  origin: string,
): URL {
  const url = new URL(resolveAgentToolPath(definition, pathParams), origin);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return url;
}

async function readResponseBody(response: Response): Promise<unknown> {
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('json')) return null;
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

function statusToAuditStatus(httpStatus: number): 'success' | 'denied' | 'error' {
  if (httpStatus >= 200 && httpStatus < 300) return 'success';
  if (httpStatus === 401 || httpStatus === 403) return 'denied';
  return 'error';
}

export async function executeAgentTool(
  toolName: string,
  input: AgentToolInput,
  ctx: AgentToolCallContext,
  deps: AgentToolExecuteDeps = {},
): Promise<AgentToolCallResult> {
  const enabled = deps.enabled ?? (() => isAgentToolsP1Enabled());
  const checkAccess = deps.checkAccess ?? checkAgentToolAccess;
  const loadRoute = deps.loadRoute ?? ((definition: AgentToolDefinition) =>
    loadAnyAgentToolRoute(definition.name));
  const audit = deps.audit ?? selectAgentToolAuditSink();
  const now = deps.now ?? (() => Date.now());
  const pilotBranches =
    deps.pilotBranches ?? (() => parsePilotBranchIds(process.env[AGENT_TOOL_PILOT_BRANCHES_ENV]));
  const started = now();

  const finish = async (
    caller: AgentToolCaller,
    status: AgentToolAuditStatus,
    httpStatus: number | null,
    code: string | null,
    message: string,
    data: unknown,
    risk: AgentToolRisk = 'read',
  ): Promise<AgentToolCallResult> =>
    finalizeAgentToolCall({
      tool: toolName,
      caller,
      args: input,
      status,
      httpStatus,
      code,
      message,
      data,
      durationMs: Math.max(0, now() - started),
      requestId: ctx.requestId ?? null,
      risk,
      audit,
    });

  if (!enabled()) {
    return finish(ANONYMOUS_CALLER, 'disabled', 503, 'AGENT_TOOLS_DISABLED', 'Agent tools are disabled', null);
  }

  if (ctx.budget && !ctx.budget.consume()) {
    return finish(ANONYMOUS_CALLER, 'rate_limited', 429, 'TOOL_CALL_LIMIT', 'Tool call limit reached for this turn', null);
  }

  const definition = findAnyAgentTool(toolName);
  if (!definition) {
    return finish(ANONYMOUS_CALLER, 'unknown_tool', 404, 'UNKNOWN_TOOL', `Unknown tool: ${toolName}`, null);
  }

  const validation = validateAgentToolInput(definition, input);
  if (!validation.ok) {
    return finish(
      ANONYMOUS_CALLER,
      'invalid_input',
      400,
      'INVALID_INPUT',
      validation.errors.join('; '),
      null,
    );
  }

  const gate = await checkAccess(definition);
  if (!gate.ok) {
    return finish(ANONYMOUS_CALLER, 'denied', gate.status, gate.code, gate.message, null);
  }

  // The pilot fence sits after the gate because the gate is what resolves the caller's active
  // branch, and before the route because a call outside the pilot must never touch data.
  if (!isBranchInPilotScope(gate.caller.branchId, pilotBranches())) {
    return finish(
      gate.caller,
      'denied',
      403,
      'BRANCH_NOT_IN_PILOT',
      'This tool is not available for your branch during the pilot',
      null,
    );
  }

  try {
    // The caller's own branch is the fence, exactly as it is on the bridge: a branch parameter the
    // model invents is dropped, so a tool can only reach the branch the session is signed into.
    const fencedQuery = Object.fromEntries(
      Object.entries(validation.query).filter(([key]) => !/^branch_?id$/i.test(key)),
    );
    let bodyValues: Readonly<Record<string, string>> = Object.fromEntries(
      Object.entries(validation.body).filter(([key]) => !/^branch_?id$/i.test(key)),
    );

    // A tool may need to resolve a name or a phone number into the id its route wants. That step
    // runs as the same signed-in user, over the same session cookie the route call uses.
    if (definition.prepare) {
      try {
        bodyValues = await definition.prepare(validation.body, {
          tenantId: gate.caller.tenantId ?? '',
          branchId: gate.caller.branchId ?? 0,
          userId: gate.caller.userId ?? 0,
          pathParams: validation.pathParams,
          call: async (prepareCall) => {
            const prepared = await invokeRouteOverLoopback({
              origin: prepareLoopbackOrigin(),
              path: prepareCall.path,
              query: prepareCall.query ?? {},
              cookie: ctx.headers?.get('cookie') ?? '',
              requestId: ctx.requestId ?? null,
              caller: 'pos-assistant',
              method: prepareCall.method ?? 'GET',
              body: prepareCall.body,
            });
            return { status: prepared.status, data: prepared.data };
          },
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Could not resolve the request';
        return finish(gate.caller, 'invalid_input', 400, 'INVALID_INPUT', message, null, definition.risk);
      }
    }

    const url = buildRouteUrl(definition, validation.pathParams, fencedQuery, ctx.origin);
    const headers = forwardHeaders(ctx.headers);
    // A write route reads its JSON body from the request. Reads never carry one, so the request
    // shape they have always used is unchanged.
    let body: string | undefined;
    if (definition.method !== 'GET' && (definition.body !== undefined || definition.bodyMap !== undefined)) {
      try {
        body = JSON.stringify(buildAgentToolBody(definition, bodyValues));
      } catch (error) {
        const message = error instanceof Error ? error.message : 'body could not be built';
        return finish(gate.caller, 'invalid_input', 400, 'INVALID_INPUT', message, null, definition.risk);
      }
      headers.set('content-type', 'application/json');
    }
    const request = new NextRequest(url, {
      method: definition.method,
      headers,
      ...(body === undefined ? {} : { body }),
    });
    const route = await loadRoute(definition);
    const invoker =
      definition.method === 'POST'
        ? route.POST
        : definition.method === 'PATCH'
          ? route.PATCH
          : route.GET;
    if (!invoker) {
      throw new Error(`Route for ${definition.name} does not export ${definition.method}`);
    }
    const response = await invoker(request, validation.pathParams);
    const httpStatus = response.status;
    const data = await readResponseBody(response);
    const status = statusToAuditStatus(httpStatus);
    if (status === 'success') {
      return finish(gate.caller, 'success', httpStatus, null, 'ok', data, definition.risk);
    }
    return finish(
      gate.caller,
      status,
      httpStatus,
      status === 'denied' ? 'ROUTE_DENIED' : 'ROUTE_ERROR',
      `Route returned HTTP ${httpStatus}`,
      data,
      definition.risk,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Tool execution failed';
    return finish(gate.caller, 'error', 500, 'TOOL_EXECUTION_FAILED', message, null, definition.risk);
  }
}
