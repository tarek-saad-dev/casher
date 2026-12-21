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
 */
import 'server-only';
import { NextRequest } from 'next/server';
import { isAgentToolsP1Enabled } from './featureFlag';
import { findAgentTool } from './catalog';
import { resolveAgentToolPath, validateAgentToolInput, type AgentToolInput } from './inputSchema';
import { checkAgentToolAccess, type AgentToolCaller, type AgentToolGateResult } from './permissionGate';
import { buildAuditEntry, logAgentToolAudit, type AgentToolAuditSink } from './audit';
import { loadAgentToolRoute } from './routeLoaders';
import {
  MAX_AGENT_TOOL_CALLS_PER_TURN,
  type AgentToolDefinition,
  type AgentToolRouteModule,
} from './types';

const ANONYMOUS_CALLER: AgentToolCaller = {
  userId: null,
  userName: null,
  tenantId: null,
  branchId: null,
};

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

export type AgentToolExecuteDeps = {
  readonly enabled?: () => boolean;
  readonly checkAccess?: (definition: AgentToolDefinition) => Promise<AgentToolGateResult>;
  readonly loadRoute?: (definition: AgentToolDefinition) => Promise<AgentToolRouteModule>;
  readonly audit?: AgentToolAuditSink;
  readonly now?: () => number;
};

/** Mirrors the messaging read-tool registry: a fixed number of tool calls per turn. */
export class AgentToolTurnBudget {
  private used = 0;

  constructor(private readonly max: number = MAX_AGENT_TOOL_CALLS_PER_TURN) {}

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
    loadAgentToolRoute(definition.name));
  const audit = deps.audit ?? logAgentToolAudit;
  const now = deps.now ?? (() => Date.now());
  const started = now();

  const finish = async (
    caller: AgentToolCaller,
    status: 'success' | 'denied' | 'error' | 'invalid_input' | 'unknown_tool' | 'disabled' | 'rate_limited',
    httpStatus: number | null,
    code: string | null,
    message: string,
    data: unknown,
  ): Promise<AgentToolCallResult> => {
    const durationMs = Math.max(0, now() - started);
    const entry = buildAuditEntry({
      tool: toolName,
      caller,
      args: input,
      status,
      httpStatus,
      errorCode: code,
      durationMs,
      requestId: ctx.requestId ?? null,
    });
    await audit(entry);
    if (status === 'success') {
      return {
        ok: true,
        tool: toolName,
        auditId: entry.auditId,
        status: httpStatus ?? 200,
        data,
        durationMs,
      };
    }
    return {
      ok: false,
      tool: toolName,
      auditId: entry.auditId,
      status: httpStatus ?? 500,
      code: code ?? 'ERROR',
      message,
      durationMs,
    };
  };

  if (!enabled()) {
    return finish(ANONYMOUS_CALLER, 'disabled', 503, 'AGENT_TOOLS_DISABLED', 'Agent tools are disabled', null);
  }

  if (ctx.budget && !ctx.budget.consume()) {
    return finish(ANONYMOUS_CALLER, 'rate_limited', 429, 'TOOL_CALL_LIMIT', 'Tool call limit reached for this turn', null);
  }

  const definition = findAgentTool(toolName);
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

  try {
    const url = buildRouteUrl(definition, validation.pathParams, validation.query, ctx.origin);
    const request = new NextRequest(url, { method: definition.method, headers: forwardHeaders(ctx.headers) });
    const route = await loadRoute(definition);
    const response = await route.GET(request, validation.pathParams);
    const httpStatus = response.status;
    const data = await readResponseBody(response);
    const status = statusToAuditStatus(httpStatus);
    if (status === 'success') {
      return finish(gate.caller, 'success', httpStatus, null, 'ok', data);
    }
    return finish(
      gate.caller,
      status,
      httpStatus,
      status === 'denied' ? 'ROUTE_DENIED' : 'ROUTE_ERROR',
      `Route returned HTTP ${httpStatus}`,
      data,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Tool execution failed';
    return finish(gate.caller, 'error', 500, 'TOOL_EXECUTION_FAILED', message, null);
  }
}
