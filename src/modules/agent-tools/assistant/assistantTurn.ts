/**
 * One cashier assistant turn: message in, answer out, tools executed on the way.
 *
 * The model proposes, the turn endpoint executes, this module owns the loop between them:
 *
 *   round 1  model -> tool calls or answer
 *            calls are handed to `runAgentToolTurn`, which owns the per-call budget, the per-call
 *            permission gate, the pilot fence, the audit row and the escalation
 *   round 2  model -> answer, with the tool results as authoritative input
 *   round 3  only when writes are on: one more look after a write, then the answer
 *
 * Guard rails, all here and not in the prompt:
 *   - a fixed number of model calls per turn, so a confused model cannot loop
 *   - at most `maxToolCalls` calls forwarded in one turn, and only names this turn was offered:
 *     a tool the panel was not given is refused here, not looked up in the catalog
 *   - one write per turn, and never on the final round
 *   - an action that cannot be undone is not run at all: it comes back as a signed pending action
 *     and only a second request carrying that token runs it
 *   - a whole-turn timeout, with the model's own timeout inside it
 *   - the model never executes anything: a tool name it invents is refused by the executor as
 *     `UNKNOWN_TOOL`, audited like any other call
 *
 * Writes are a separate switch (`AGENT_ASSISTANT_WRITES`). Off, this module behaves exactly as it did
 * before writes existed: read tools only, two rounds, three calls, the read-only prompt.
 *
 * The transport is injected. Nothing here reads the control plane's module-level test override.
 */
import 'server-only';
import { randomUUID } from 'crypto';
import { getAiConfig } from '@/modules/messaging/ai/config';
import { getCairoBusinessDate } from '@/lib/businessDate';
import { agentToolsForScope } from '../catalogs';
import { MAX_TOOL_CALLS_PER_REQUEST, type AgentToolTurnResult } from '../turn';
import { MAX_AGENT_TOOL_CALLS_PER_TURN, type AgentToolDefinition } from '../types';
import { isAssistantWritesEnabled } from '../featureFlag';
import {
  cashierPanelWriteTools,
  describeConfirmedWrite,
  describePendingWrite,
  isPanelWriteTool,
  requiresPanelConfirmation,
} from './panelWrites';
import { resolveConfirmSecret, signPendingWrite, verifyPendingWrite } from './confirmation';
import {
  buildFirstRoundInput,
  buildToolManifest,
  buildToolResultInput,
  CASHIER_ASSISTANT_JSON_SCHEMA,
  CASHIER_ASSISTANT_SYSTEM_PROMPT,
  CASHIER_ASSISTANT_WRITE_SYSTEM_PROMPT,
} from './prompt';

/** Two model calls: one to plan, one to answer. */
export const MAX_MODEL_ROUNDS = 2;
/** With writes on, one more round: the write, then a look at its result before answering. */
export const MAX_MODEL_ROUNDS_WITH_WRITES = 3;
/** Whole-turn ceiling. The model call inside has its own, shorter, timeout. */
export const ASSISTANT_TURN_TIMEOUT_MS = 20_000;
/** A write reaches a real route and a real database, so the turn gets a little more room. */
export const ASSISTANT_WRITE_TURN_TIMEOUT_MS = 30_000;
/** Reads per turn when writes are off: unchanged from the read-only pilot. */
export const MAX_TOOL_CALLS_WITHOUT_WRITES = MAX_AGENT_TOOL_CALLS_PER_TURN;
/** With writes on, enough for a lookup plus the action it feeds, and no more. */
export const MAX_TOOL_CALLS_WITH_WRITES = 5;
/** Longest answer kept. The panel renders text, not documents. */
export const MAX_ANSWER_CHARS = 2000;

const TOOL_NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;

export type AssistantModelRequest = {
  readonly rawInput: string;
  readonly systemPrompt: string;
  readonly schema: Record<string, unknown>;
  readonly model: string;
  readonly apiKey: string;
  readonly timeoutMs: number;
};

export type AssistantModelResponse = { readonly text: string; readonly model: string };

export type AssistantTransport = (input: AssistantModelRequest) => Promise<AssistantModelResponse>;

export type AssistantToolCall = { readonly name: string; readonly input: Record<string, unknown> };

export type AssistantParsedOutput =
  | { readonly ok: true; readonly toolCalls: readonly AssistantToolCall[]; readonly answer: string }
  | { readonly ok: false; readonly reason: 'not_json' | 'bad_shape' };

export type CashierAssistantRefusal = {
  readonly code: string;
  readonly message: string;
};

export type AssistantToolUse = {
  readonly name: string;
  readonly ok: boolean;
  readonly status: number;
  readonly durationMs: number;
  readonly code: string | null;
};

/** An action the cashier has to approve before it runs. The token is what approves it. */
export type AssistantPendingConfirmation = {
  readonly token: string;
  readonly tool: string;
  readonly title: string;
  readonly summary: string;
};

export type CashierAssistantEnvelope =
  | {
      readonly ok: true;
      readonly turnId: string;
      readonly answer: string;
      readonly toolsUsed: readonly AssistantToolUse[];
      readonly refused: boolean;
      readonly refusalCodes: readonly string[];
      readonly escalationId: string | null;
      readonly reason: 'answered' | 'rounds_exceeded' | 'no_answer';
      /** Whether this turn was allowed to act, so the panel can say what it is. */
      readonly writesEnabled: boolean;
      /** Set when the turn stopped to ask: nothing ran, and this is what would run. */
      readonly pendingConfirmation: AssistantPendingConfirmation | null;
    }
  | { readonly ok: false; readonly code: string; readonly message: string };

export type CashierAssistantDeps = {
  readonly transport: AssistantTransport;
  /** The turn endpoint. Injected so tests never touch the real gate or routes. */
  readonly runTools: (
    body: { readonly toolCalls: readonly { readonly name: string; readonly input: Record<string, unknown> }[] },
    ctx: {
      readonly origin: string;
      readonly headers: Headers | null;
      readonly requestId: string | null;
      readonly requested: string | null;
      readonly screen: string | null;
    },
  ) => Promise<AgentToolTurnResult>;
  readonly env?: NodeJS.ProcessEnv;
  readonly scope?: 'cashier' | 'manager';
  readonly maxRounds?: number;
  readonly turnTimeoutMs?: number;
  readonly now?: () => number;
  /** Today in the business timezone, YYYY-MM-DD. Injected in tests. */
  readonly today?: string;
  /** Overrides `AGENT_ASSISTANT_WRITES`; the panel passes nothing and the flag decides. */
  readonly writesEnabled?: boolean;
  /** Overrides the per-turn call budget. */
  readonly maxToolCalls?: number;
  /** Overrides the key that signs a pending action. */
  readonly confirmSecret?: string | null;
  /** Who is signed in. A pending action is signed for this user and this branch. */
  readonly caller?: { readonly userId: number; readonly branchId: number | null };
};

export type CashierAssistantRequest = {
  readonly message: string;
  readonly screen: string | null;
  readonly origin: string;
  readonly headers: Headers | null;
  readonly requestId: string | null;
};

export type CashierAssistantConfirmRequest = {
  readonly token: string;
  readonly userId: number;
  readonly branchId: number | null;
  readonly origin: string;
  readonly headers: Headers | null;
  readonly requestId: string | null;
  readonly screen: string | null;
};

/** Parse and bound the model's JSON. Anything unexpected is dropped, never repaired. */
export function parseAssistantOutput(
  text: string,
  maxCalls: number = MAX_TOOL_CALLS_PER_REQUEST,
): AssistantParsedOutput {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'not_json' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: 'bad_shape' };
  }
  const record = parsed as { toolCalls?: unknown; answer?: unknown };
  const rawCalls = record.toolCalls === undefined ? [] : record.toolCalls;
  if (!Array.isArray(rawCalls)) return { ok: false, reason: 'bad_shape' };

  const toolCalls: AssistantToolCall[] = [];
  for (const candidate of rawCalls.slice(0, Math.max(0, maxCalls))) {
    if (typeof candidate !== 'object' || candidate === null) continue;
    const { name, input } = candidate as { name?: unknown; input?: unknown };
    if (typeof name !== 'string' || !TOOL_NAME_RE.test(name)) continue;
    toolCalls.push({ name, input: parseToolInput(input) });
  }

  const answer = typeof record.answer === 'string' ? record.answer.trim().slice(0, MAX_ANSWER_CHARS) : '';
  if (toolCalls.length === 0 && answer === '') return { ok: false, reason: 'bad_shape' };
  return { ok: true, toolCalls, answer };
}

/** Tool arguments arrive as a JSON string (or an object, tolerated). Non-objects become `{}`. */
function parseToolInput(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw !== 'string' || raw.trim() === '') return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T | 'timeout'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), ms);
  });
  return Promise.race([work, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function summariseToolResults(turn: AgentToolTurnResult): {
  toolResultsJson: string;
  toolsUsed: AssistantToolUse[];
  refusalCodes: string[];
  escalationId: string | null;
} {
  const body = turn.body;
  if (!('results' in body)) {
    return { toolResultsJson: '[]', toolsUsed: [], refusalCodes: [body.code], escalationId: null };
  }
  const toolsUsed: AssistantToolUse[] = body.results.map((result) => ({
    name: result.tool,
    ok: result.ok,
    status: result.status,
    durationMs: result.durationMs,
    code: result.ok ? null : result.code,
  }));
  const refusalCodes = [
    ...new Set(body.results.filter((result) => !result.ok).map((result) => (result.ok ? '' : result.code))),
  ].filter((code) => code !== '');
  return {
    toolResultsJson: JSON.stringify(
      body.results.map((result) => ({
        tool: result.tool,
        ok: result.ok,
        status: result.status,
        ...(result.ok ? {} : { code: result.code, message: result.message }),
        ...(result.ok ? { data: result.data } : {}),
      })),
    ),
    toolsUsed,
    refusalCodes,
    escalationId: body.escalationId,
  };
}

/**
 * Only the names this turn offered may run. The executor resolves a name across every catalog, so
 * without this a model that names a write tool the panel was never given would reach it; here that
 * call is refused and reported to the model as an unknown tool.
 */
function screenToolCalls(
  calls: readonly AssistantToolCall[],
  allowed: ReadonlySet<string>,
): { readonly allowed: AssistantToolCall[]; readonly rejected: string[] } {
  const allowedCalls: AssistantToolCall[] = [];
  const rejected: string[] = [];
  for (const call of calls) {
    if (allowed.has(call.name)) allowedCalls.push(call);
    else rejected.push(call.name);
  }
  return { allowed: allowedCalls, rejected };
}

type RoundPlan =
  | { readonly kind: 'reads'; readonly calls: readonly AssistantToolCall[] }
  | { readonly kind: 'write'; readonly call: AssistantToolCall; readonly reads: readonly AssistantToolCall[] }
  | { readonly kind: 'confirm'; readonly call: AssistantToolCall };

/** One write at most, and a confirmation-only action never runs in the round that proposes it. */
function planRound(
  calls: readonly AssistantToolCall[],
  writesEnabled: boolean,
): { readonly plan: RoundPlan; readonly dropped: readonly string[] } {
  if (!writesEnabled) return { plan: { kind: 'reads', calls }, dropped: [] };

  const writes = calls.filter((call) => isPanelWriteTool(call.name));
  if (writes.length === 0) return { plan: { kind: 'reads', calls }, dropped: [] };

  const [write, ...extraWrites] = writes;
  const reads = calls.filter((call) => !isPanelWriteTool(call.name));
  if (requiresPanelConfirmation(write.name)) {
    return { plan: { kind: 'confirm', call: write }, dropped: [...extraWrites.map((call) => call.name), ...reads.map((call) => call.name)] };
  }
  return { plan: { kind: 'write', call: write, reads }, dropped: extraWrites.map((call) => call.name) };
}

export async function runCashierAssistantTurn(
  request: CashierAssistantRequest,
  deps: CashierAssistantDeps,
): Promise<CashierAssistantEnvelope> {
  const env = deps.env ?? process.env;
  const config = getAiConfig(env);
  if (!config.geminiApiKey) {
    // Same key the messaging assistant uses. Missing here means the assistant is not configured,
    // which the panel shows as one Arabic line instead of an error.
    return {
      ok: false,
      code: 'AI_NOT_CONFIGURED',
      message: 'The assistant is not configured on this server',
    };
  }

  const writesEnabled = deps.writesEnabled ?? isAssistantWritesEnabled(env);
  const readTools: readonly AgentToolDefinition[] = agentToolsForScope(deps.scope ?? 'cashier').filter(
    (tool) => tool.risk === 'read',
  );
  const tools: readonly AgentToolDefinition[] = writesEnabled
    ? [...readTools, ...cashierPanelWriteTools()]
    : readTools;
  const allowedNames = new Set(tools.map((tool) => tool.name));
  const manifest = buildToolManifest(tools, { writes: writesEnabled });
  const systemPrompt = writesEnabled
    ? CASHIER_ASSISTANT_WRITE_SYSTEM_PROMPT
    : CASHIER_ASSISTANT_SYSTEM_PROMPT;
  const maxToolCalls =
    deps.maxToolCalls ?? (writesEnabled ? MAX_TOOL_CALLS_WITH_WRITES : MAX_TOOL_CALLS_WITHOUT_WRITES);
  const maxRounds = deps.maxRounds ?? (writesEnabled ? MAX_MODEL_ROUNDS_WITH_WRITES : MAX_MODEL_ROUNDS);
  const turnTimeoutMs =
    deps.turnTimeoutMs ?? (writesEnabled ? ASSISTANT_WRITE_TURN_TIMEOUT_MS : ASSISTANT_TURN_TIMEOUT_MS);
  const confirmSecret = writesEnabled
    ? deps.confirmSecret ?? resolveConfirmSecret(env)
    : null;
  const turnId = randomUUID();
  // The business runs on Cairo time, and tools with a required date need a real one.
  const today = deps.today ?? getCairoBusinessDate();

  const work = (async (): Promise<CashierAssistantEnvelope> => {
    let toolResultsJson: string | null = null;
    let toolsUsed: AssistantToolUse[] = [];
    let refusalCodes: string[] = [];
    let escalationId: string | null = null;
    let writeRan = false;

    for (let round = 1; round <= maxRounds; round += 1) {
      const lastRound = round === maxRounds;
      const rawInput =
        toolResultsJson === null
          ? buildFirstRoundInput(manifest, request.message, today)
          : buildToolResultInput(manifest, request.message, toolResultsJson, today);

      let text: string;
      try {
        const response = await deps.transport({
          rawInput,
          systemPrompt,
          schema: CASHIER_ASSISTANT_JSON_SCHEMA,
          model: config.geminiModel,
          apiKey: config.geminiApiKey,
          timeoutMs: config.modelTimeoutMs,
        });
        text = response.text;
      } catch {
        return { ok: false, code: 'ASSISTANT_MODEL_FAILED', message: 'The assistant model failed' };
      }

      const parsed = parseAssistantOutput(text, maxToolCalls);
      if (!parsed.ok) {
        return { ok: false, code: 'ASSISTANT_BAD_OUTPUT', message: 'The assistant returned an unusable reply' };
      }

      if (parsed.toolCalls.length === 0) {
        return {
          ok: true,
          turnId,
          answer: parsed.answer,
          toolsUsed,
          refused: refusalCodes.length > 0,
          refusalCodes,
          escalationId,
          reason: 'answered',
          writesEnabled,
          pendingConfirmation: null,
        };
      }

      if (lastRound) {
        // The model still wants tools on its final round. Do not run them: the cap is the point.
        return {
          ok: true,
          turnId,
          answer: parsed.answer,
          toolsUsed,
          refused: refusalCodes.length > 0,
          refusalCodes,
          escalationId,
          reason: 'rounds_exceeded',
          writesEnabled,
          pendingConfirmation: null,
        };
      }

      const screened = screenToolCalls(parsed.toolCalls, allowedNames);
      const { plan, dropped } = planRound(screened.allowed, writesEnabled);

      if (plan.kind === 'confirm') {
        // Nothing runs. The action comes back as words plus a token the cashier has to approve.
        if (confirmSecret === null) {
          return {
            ok: false,
            code: 'CONFIRM_UNAVAILABLE',
            message: 'This action needs confirmation, and this server has no key to sign one',
          };
        }
        const tool = tools.find((candidate) => candidate.name === plan.call.name);
        const token = signPendingWrite(
          { tool: plan.call.name, input: normalisePendingInput(plan.call.input) },
          { secret: confirmSecret, userId: currentUserId(deps), branchId: currentBranchId(deps) },
        );
        return {
          ok: true,
          turnId,
          answer: `محتاج تأكيدك قبل التنفيذ: ${describePendingWrite(plan.call.name, plan.call.input)}.`,
          toolsUsed,
          refused: false,
          refusalCodes,
          escalationId,
          reason: 'answered',
          writesEnabled,
          pendingConfirmation: {
            token,
            tool: plan.call.name,
            title: tool?.title ?? plan.call.name,
            summary: describePendingWrite(plan.call.name, plan.call.input),
          },
        };
      }

      if (plan.kind === 'write' && writeRan) {
        // One write per turn: the second one is reported, never run.
        toolResultsJson = JSON.stringify([
          { tool: plan.call.name, ok: false, code: 'ONE_WRITE_PER_TURN', message: 'Write one action at a time' },
        ]);
        refusalCodes = [...new Set([...refusalCodes, 'ONE_WRITE_PER_TURN'])];
        continue;
      }

      const calls =
        plan.kind === 'reads'
          ? plan.calls
          : [...plan.reads, plan.call];
      const notices = [
        ...screened.rejected.map((name) => ({
          tool: name,
          ok: false as const,
          code: 'UNKNOWN_TOOL',
          message: `Unknown tool: ${name}`,
        })),
        ...dropped.map((name) => ({
          tool: name,
          ok: false as const,
          code: 'ONE_WRITE_PER_TURN',
          message: `Write one action at a time: ${name}`,
        })),
      ];

      if (calls.length === 0) {
        // Everything this round proposed was refused before it reached the executor. Report that to
        // the model and let it answer, instead of sending an empty turn.
        toolResultsJson = JSON.stringify(notices);
        refusalCodes = [...new Set([...refusalCodes, ...notices.map((notice) => notice.code)])];
        continue;
      }

      const turn = await deps.runTools(
        { toolCalls: calls },
        {
          origin: request.origin,
          headers: request.headers,
          requestId: request.requestId,
          requested: request.message,
          screen: request.screen,
        },
      );
      const summary = summariseToolResults(turn);
      toolResultsJson =
        notices.length === 0
          ? summary.toolResultsJson
          : mergeToolResults(summary.toolResultsJson, notices);
      toolsUsed = [...toolsUsed, ...summary.toolsUsed];
      refusalCodes = [...new Set([...refusalCodes, ...summary.refusalCodes])];
      escalationId = summary.escalationId ?? escalationId;
      if (plan.kind === 'write') writeRan = true;
    }

    return {
      ok: true,
      turnId,
      answer: '',
      toolsUsed,
      refused: refusalCodes.length > 0,
      refusalCodes,
      escalationId,
      reason: 'no_answer',
      writesEnabled,
      pendingConfirmation: null,
    };
  })();

  const outcome = await withTimeout(work, turnTimeoutMs);
  if (outcome === 'timeout') {
    return { ok: false, code: 'ASSISTANT_TIMEOUT', message: 'The assistant took too long' };
  }
  return outcome;
}

/**
 * Run the action the cashier just approved. The model is not called: the token already says which
 * tool and which arguments, and the route answers with what it actually did.
 */
export async function runCashierAssistantConfirm(
  request: CashierAssistantConfirmRequest,
  deps: Pick<CashierAssistantDeps, 'runTools' | 'env' | 'confirmSecret' | 'writesEnabled'>,
): Promise<CashierAssistantEnvelope> {
  const env = deps.env ?? process.env;
  const writesEnabled = deps.writesEnabled ?? isAssistantWritesEnabled(env);
  if (!writesEnabled) {
    return { ok: false, code: 'WRITES_DISABLED', message: 'The assistant may not act on this server' };
  }
  const secret = deps.confirmSecret ?? resolveConfirmSecret(env);
  if (secret === null) {
    return { ok: false, code: 'CONFIRM_UNAVAILABLE', message: 'This server cannot verify a confirmation' };
  }

  const verified = verifyPendingWrite(request.token, {
    secret,
    userId: request.userId,
    branchId: request.branchId,
  });
  if (!verified.ok) {
    return { ok: false, code: verified.code, message: 'This confirmation is no longer valid' };
  }
  if (!isPanelWriteTool(verified.action.tool) || !requiresPanelConfirmation(verified.action.tool)) {
    return { ok: false, code: 'CONFIRM_TOKEN_INVALID', message: 'This action does not need a confirmation' };
  }

  const turn = await deps.runTools(
    { toolCalls: [{ name: verified.action.tool, input: { ...verified.action.input } }] },
    {
      origin: request.origin,
      headers: request.headers,
      requestId: request.requestId,
      requested: null,
      screen: request.screen,
    },
  );
  const summary = summariseToolResults(turn);
  const result = turn.body;
  const first = 'results' in result ? result.results[0] : undefined;
  const answer = describeConfirmedWrite(verified.action.tool, verified.action.input, {
    ok: first?.ok ?? false,
    data: first && first.ok ? first.data : null,
    message: first && !first.ok ? first.message : 'الطلب اترفض.',
  });

  return {
    ok: true,
    turnId: randomUUID(),
    answer,
    toolsUsed: summary.toolsUsed,
    refused: summary.refusalCodes.length > 0,
    refusalCodes: summary.refusalCodes,
    escalationId: summary.escalationId,
    reason: 'answered',
    writesEnabled: true,
    pendingConfirmation: null,
  };
}

/** A pending action carries flat primitives only; anything else would not survive validation anyway. */
function normalisePendingInput(
  input: Readonly<Record<string, unknown>>,
): Readonly<Record<string, string | number | boolean | null>> {
  const out: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      out[key] = value;
    }
  }
  return out;
}

function mergeToolResults(
  toolResultsJson: string,
  notices: readonly { tool: string; ok: false; code: string; message: string }[],
): string {
  try {
    const parsed: unknown = JSON.parse(toolResultsJson);
    return JSON.stringify([...(Array.isArray(parsed) ? parsed : []), ...notices]);
  } catch {
    return JSON.stringify(notices);
  }
}

/**
 * The caller a pending action belongs to. The panel route passes the session's user and branch in;
 * tests do not, and a token that is not bound to anyone is useless, which is the safe default.
 */
function currentUserId(deps: CashierAssistantDeps): number {
  return deps.caller?.userId ?? 0;
}

function currentBranchId(deps: CashierAssistantDeps): number | null {
  return deps.caller?.branchId ?? null;
}
