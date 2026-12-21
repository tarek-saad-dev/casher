/**
 * One cashier assistant turn: message in, answer out, tools executed on the way.
 *
 * The model proposes, the turn endpoint executes, this module owns the loop between them:
 *
 *   round 1  model -> tool calls or answer
 *            calls are handed to `runAgentToolTurn`, which owns the 3-call budget, the per-call
 *            permission gate, the pilot fence, the audit row and the escalation
 *   round 2  model -> answer, with the tool results as authoritative input, and no further calls
 *
 * Guard rails, all here and not in the prompt:
 *   - `MAX_MODEL_ROUNDS` model calls per turn, so a confused model cannot loop
 *   - at most `MAX_TOOL_CALLS_PER_REQUEST` proposals are forwarded in one round
 *   - `ASSISTANT_TURN_TIMEOUT_MS` around the whole turn, with the model's own timeout inside it
 *   - the model never executes anything: a tool name it invents is refused by the executor as
 *     `UNKNOWN_TOOL`, audited like any other call
 *
 * The transport is injected. Nothing here reads the control plane's module-level test override.
 */
import 'server-only';
import { randomUUID } from 'crypto';
import { getAiConfig } from '@/modules/messaging/ai/config';
import { getCairoBusinessDate } from '@/lib/businessDate';
import { agentToolsForScope } from '../catalogs';
import { MAX_TOOL_CALLS_PER_REQUEST, type AgentToolTurnResult } from '../turn';
import type { AgentToolDefinition } from '../types';
import {
  buildFirstRoundInput,
  buildToolManifest,
  buildToolResultInput,
  CASHIER_ASSISTANT_JSON_SCHEMA,
  CASHIER_ASSISTANT_SYSTEM_PROMPT,
} from './prompt';

/** Two model calls: one to plan, one to answer. */
export const MAX_MODEL_ROUNDS = 2;
/** Whole-turn ceiling. The model call inside has its own, shorter, timeout. */
export const ASSISTANT_TURN_TIMEOUT_MS = 20_000;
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
};

export type CashierAssistantRequest = {
  readonly message: string;
  readonly screen: string | null;
  readonly origin: string;
  readonly headers: Headers | null;
  readonly requestId: string | null;
};

/** Parse and bound the model's JSON. Anything unexpected is dropped, never repaired. */
export function parseAssistantOutput(text: string): AssistantParsedOutput {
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
  for (const candidate of rawCalls.slice(0, MAX_TOOL_CALLS_PER_REQUEST)) {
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

  const tools: readonly AgentToolDefinition[] = agentToolsForScope(deps.scope ?? 'cashier').filter(
    (tool) => tool.risk === 'read',
  );
  const manifest = buildToolManifest(tools);
  const maxRounds = deps.maxRounds ?? MAX_MODEL_ROUNDS;
  const turnTimeoutMs = deps.turnTimeoutMs ?? ASSISTANT_TURN_TIMEOUT_MS;
  const turnId = randomUUID();
  // The business runs on Cairo time, and tools with a required date need a real one.
  const today = deps.today ?? getCairoBusinessDate();

  const work = (async (): Promise<CashierAssistantEnvelope> => {
    let toolResultsJson: string | null = null;
    let toolsUsed: AssistantToolUse[] = [];
    let refusalCodes: string[] = [];
    let escalationId: string | null = null;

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
          systemPrompt: CASHIER_ASSISTANT_SYSTEM_PROMPT,
          schema: CASHIER_ASSISTANT_JSON_SCHEMA,
          model: config.geminiModel,
          apiKey: config.geminiApiKey,
          timeoutMs: config.modelTimeoutMs,
        });
        text = response.text;
      } catch {
        return { ok: false, code: 'ASSISTANT_MODEL_FAILED', message: 'The assistant model failed' };
      }

      const parsed = parseAssistantOutput(text);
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
        };
      }

      const turn = await deps.runTools(
        { toolCalls: parsed.toolCalls },
        {
          origin: request.origin,
          headers: request.headers,
          requestId: request.requestId,
          requested: request.message,
          screen: request.screen,
        },
      );
      const summary = summariseToolResults(turn);
      toolResultsJson = summary.toolResultsJson;
      toolsUsed = [...toolsUsed, ...summary.toolsUsed];
      refusalCodes = [...new Set([...refusalCodes, ...summary.refusalCodes])];
      escalationId = summary.escalationId ?? escalationId;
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
    };
  })();

  const outcome = await withTimeout(work, turnTimeoutMs);
  if (outcome === 'timeout') {
    return { ok: false, code: 'ASSISTANT_TIMEOUT', message: 'The assistant took too long' };
  }
  return outcome;
}
