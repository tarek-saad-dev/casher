/**
 * One bot turn.
 *
 * A turn is one authenticated request carrying up to MAX_TOOL_CALLS_PER_REQUEST tool calls. The
 * turn owns the only per-turn budget, so the cap cannot be reset by sending several requests: each
 * request gets a fresh budget of MAX_AGENT_TOOL_CALLS_PER_TURN and calls past it are refused.
 *
 * The turn makes no authorization decision of its own. Authentication belongs to the route that
 * owns the HTTP session; every tool then re-runs the caller's own checks in the gate, as it does
 * for any other call.
 */
import 'server-only';
import { randomUUID } from 'crypto';
import {
  executeAgentTool as executeAgentToolDefault,
  AgentToolTurnBudget,
  type AgentToolCallContext,
  type AgentToolCallResult,
  type AgentToolExecuteDeps,
} from './execute';
import {
  buildAgentEscalation,
  escalationReasonForResult,
  type AgentEscalationSink,
} from './escalation';
import { selectAgentToolEscalationSink } from './sinkConfig';
import { createLogger } from '@/lib/observability/logger';
import { isAgentToolsP1Enabled } from './featureFlag';
import type { AgentToolInput } from './inputSchema';
import { MAX_AGENT_TOOL_CALLS_PER_TURN } from './types';

/** Hard ceiling on calls in one request, well above the turn budget, so a bad client cannot flood. */
export const MAX_TOOL_CALLS_PER_REQUEST = 10;

const turnLogger = createLogger({ scope: 'agent-tools' });

const TOOL_NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;

export type AgentToolTurnCaller = {
  readonly userId: number;
  readonly tenantId: string;
  readonly branchId: number | null;
};

export type AgentToolTurnCall = {
  readonly name: string;
  readonly input: AgentToolInput;
};

export type AgentToolTurnEnvelope = {
  readonly ok: true;
  readonly turnId: string;
  readonly caller: AgentToolTurnCaller;
  readonly budget: { readonly limit: number; readonly used: number; readonly remaining: number };
  readonly requested: number;
  readonly truncated: boolean;
  /** Set when the turn raised an escalation; null when every call the turn ran succeeded. */
  readonly escalationId: string | null;
  readonly results: AgentToolCallResult[];
};

export type AgentToolTurnError = {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
};

export type AgentToolTurnResult = {
  readonly status: number;
  readonly body: AgentToolTurnEnvelope | AgentToolTurnError;
};

export type AgentToolTurnAuthResult =
  | { readonly ok: true; readonly caller: AgentToolTurnCaller }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly message: string };

export type AgentToolExecutor = (
  toolName: string,
  input: AgentToolInput,
  ctx: AgentToolCallContext,
  deps?: AgentToolExecuteDeps,
) => Promise<AgentToolCallResult>;

export type AgentToolTurnRequestContext = {
  readonly origin: string;
  readonly headers: Headers | null;
  readonly requestId: string | null;
  /** What the requester asked for, in their words. Recorded only if the turn escalates. */
  readonly requested?: string | null;
  /** The route or screen the request came from, for the escalation record. */
  readonly screen?: string | null;
};

export type AgentToolTurnDeps = {
  /** Required: the route owns the session and maps it to a caller, or to a refusal. */
  readonly authenticate: () => Promise<AgentToolTurnAuthResult>;
  readonly enabled?: () => boolean;
  readonly execute?: AgentToolExecutor;
  readonly escalate?: AgentEscalationSink;
  readonly newTurnId?: () => string;
  /**
   * Calls allowed in this turn. Defaults to the messaging registry's three. A surface that offers
   * more tools per turn (the cashier panel with writes on) says so here; the ceiling below still
   * bounds any single request.
   */
  readonly maxToolCalls?: number;
};

/**
 * Tool inputs are flat primitives: a nested object or an array is refused here rather than being
 * stringified somewhere downstream.
 */
function parseToolInput(
  rawInput: unknown,
  index: number,
): { readonly ok: true; readonly input: AgentToolInput } | { readonly ok: false; readonly message: string } {
  if (rawInput === undefined) return { ok: true, input: {} };
  if (typeof rawInput !== 'object' || rawInput === null || Array.isArray(rawInput)) {
    return { ok: false, message: `toolCalls[${index}].input must be an object` };
  }
  const input: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(rawInput as Record<string, unknown>)) {
    if (value === null) {
      input[key] = null;
      continue;
    }
    const type = typeof value;
    if (type !== 'string' && type !== 'number' && type !== 'boolean') {
      return {
        ok: false,
        message: `toolCalls[${index}].input.${key} must be a string, number, boolean or null`,
      };
    }
    input[key] = value as string | number | boolean;
  }
  return { ok: true, input };
}

type ParsedBody =
  | { readonly ok: true; readonly calls: AgentToolTurnCall[] }
  | { readonly ok: false; readonly code: string; readonly message: string };

function parseTurnBody(raw: unknown): ParsedBody {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, code: 'INVALID_TURN_REQUEST', message: 'body must be a JSON object' };
  }
  const toolCalls = (raw as { toolCalls?: unknown }).toolCalls;
  if (!Array.isArray(toolCalls)) {
    return { ok: false, code: 'INVALID_TURN_REQUEST', message: 'toolCalls must be an array' };
  }
  if (toolCalls.length === 0) {
    return { ok: false, code: 'NO_TOOL_CALLS', message: 'toolCalls is empty' };
  }
  if (toolCalls.length > MAX_TOOL_CALLS_PER_REQUEST) {
    return {
      ok: false,
      code: 'TOO_MANY_TOOL_CALLS',
      message: `at most ${MAX_TOOL_CALLS_PER_REQUEST} tool calls per request`,
    };
  }

  const calls: AgentToolTurnCall[] = [];
  for (let index = 0; index < toolCalls.length; index += 1) {
    const entry: unknown = toolCalls[index];
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      return {
        ok: false,
        code: 'INVALID_TURN_REQUEST',
        message: `toolCalls[${index}] must be an object`,
      };
    }
    const name = (entry as { name?: unknown }).name;
    if (typeof name !== 'string' || !TOOL_NAME_RE.test(name)) {
      return {
        ok: false,
        code: 'INVALID_TURN_REQUEST',
        message: `toolCalls[${index}].name must be a tool name`,
      };
    }
    const parsedInput = parseToolInput((entry as { input?: unknown }).input, index);
    if (!parsedInput.ok) {
      return { ok: false, code: 'INVALID_TURN_REQUEST', message: parsedInput.message };
    }
    calls.push({ name, input: parsedInput.input });
  }
  return { ok: true, calls };
}

export async function runAgentToolTurn(
  rawBody: unknown,
  ctx: AgentToolTurnRequestContext,
  deps: AgentToolTurnDeps,
): Promise<AgentToolTurnResult> {
  const enabled = deps.enabled ?? (() => isAgentToolsP1Enabled());
  if (!enabled()) {
    // Inert: nothing authenticates, nothing is read, and the route does not advertise itself.
    return { status: 404, body: { ok: false, code: 'NOT_FOUND', message: 'Not found' } };
  }

  const auth = await deps.authenticate();
  if (!auth.ok) {
    return { status: auth.status, body: { ok: false, code: auth.code, message: auth.message } };
  }

  const parsed = parseTurnBody(rawBody);
  if (!parsed.ok) {
    return { status: 400, body: { ok: false, code: parsed.code, message: parsed.message } };
  }

  const execute = deps.execute ?? executeAgentToolDefault;
  const escalate = deps.escalate ?? selectAgentToolEscalationSink();
  const newTurnId = deps.newTurnId ?? randomUUID;
  const turnId = newTurnId();
  const budget = new AgentToolTurnBudget(deps.maxToolCalls ?? MAX_AGENT_TOOL_CALLS_PER_TURN);
  const results: AgentToolCallResult[] = [];

  for (const call of parsed.calls) {
    results.push(
      await execute(
        call.name,
        call.input,
        { origin: ctx.origin, headers: ctx.headers, requestId: ctx.requestId, budget },
      ),
    );
  }

  const escalationId = await raiseEscalationIfNeeded(results, ctx, auth.caller, turnId, escalate);

  // One budget consume per executed call, so the count is exact without reading the budget.
  const used = results.length;
  return {
    status: 200,
    body: {
      ok: true,
      turnId,
      caller: auth.caller,
      budget: {
        limit: budget.limit,
        used,
        remaining: Math.max(0, budget.limit - used),
      },
      requested: parsed.calls.length,
      truncated: parsed.calls.length > MAX_AGENT_TOOL_CALLS_PER_TURN,
      escalationId,
      results,
    },
  };
}

/**
 * One escalation per turn, on the first failure that means the bot could not act. The record
 * carries every call the turn attempted, so the developer bot sees the whole turn, not just the
 * call that failed.
 */
async function raiseEscalationIfNeeded(
  results: readonly AgentToolCallResult[],
  ctx: AgentToolTurnRequestContext,
  caller: AgentToolTurnCaller,
  turnId: string,
  escalate: AgentEscalationSink,
): Promise<string | null> {
  const failed = results.find((result) => !result.ok);
  if (!failed || failed.ok) return null;
  const reason = escalationReasonForResult(failed);
  if (!reason) return null;
  const record = buildAgentEscalation({
    reason,
    requested: ctx.requested ?? null,
    attempted: results,
    refusal: failed.message,
    screen: ctx.screen ?? null,
    session: { userId: caller.userId, tenantId: caller.tenantId, branchId: caller.branchId },
    turnId,
    requestId: ctx.requestId,
    tool: failed.tool,
  });
  try {
    await escalate(record);
  } catch (error) {
    // The turn's results are what the requester asked for; a failed escalation write must not
    // destroy them. The record is lost, so the envelope reports no escalation id rather than one
    // that points at nothing, and the failure is logged for the operator.
    turnLogger.error('agent_escalation_write_failed', {
      escalationId: record.escalationId,
      reason: record.reason,
      error: error instanceof Error ? error.message : 'escalation sink failed',
    });
    return null;
  }
  return record.escalationId;
}
