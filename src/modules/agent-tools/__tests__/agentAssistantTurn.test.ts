import { describe, expect, it, vi } from 'vitest';
import {
  ASSISTANT_TURN_TIMEOUT_MS,
  MAX_MODEL_ROUNDS,
  parseAssistantOutput,
  runCashierAssistantTurn,
  type AssistantModelRequest,
  type CashierAssistantDeps,
} from '../assistant/assistantTurn';
import type { AgentToolTurnResult } from '../turn';

const ENV = { NODE_ENV: 'test', GEMINI_API_KEY: 'test-key', GEMINI_MODEL: 'gemini-2.0-flash' } as NodeJS.ProcessEnv;

const request = {
  message: 'اعرض لي حضور اليوم',
  screen: '/income/pos',
  origin: 'https://casher.test',
  headers: new Headers({ cookie: 'session=abc' }),
  requestId: 'req-1',
};

function turnEnvelope(overrides: Partial<{ results: unknown[]; escalationId: string | null }> = {}): AgentToolTurnResult {
  return {
    status: 200,
    body: {
      ok: true,
      turnId: 'turn-1',
      caller: { userId: 7, tenantId: '8f14e45f-ceea-467a-9a3c-1b2f0b7e5d11', branchId: 3 },
      budget: { limit: 3, used: 1, remaining: 2 },
      requested: 1,
      truncated: false,
      escalationId: overrides.escalationId ?? null,
      results: (overrides.results ?? [
        { ok: true, tool: 'cashier_attendance_today', auditId: 'a-1', status: 200, data: { rows: 3 }, durationMs: 8 },
      ]) as never,
    },
  };
}

function harness(script: string[], overrides: Partial<CashierAssistantDeps> = {}) {
  const calls: AssistantModelRequest[] = [];
  let index = 0;
  const transport = vi.fn(async (input: AssistantModelRequest) => {
    calls.push(input);
    const text = script[Math.min(index, script.length - 1)];
    index += 1;
    return { text, model: input.model };
  });
  const runTools = vi.fn(async () => turnEnvelope());
  const deps: CashierAssistantDeps = {
    transport,
    runTools,
    env: ENV,
    today: '2026-12-21',
    ...overrides,
  };
  return { deps, transport, runTools, calls };
}

const answerOnly = JSON.stringify({ toolCalls: [], answer: 'الحضور 3 موظفين اليوم.' });
const askOneTool = JSON.stringify({
  toolCalls: [{ name: 'cashier_attendance_today', input: '{}' }],
  answer: '',
});

describe('assistant output parsing', () => {
  it('reads a final answer with no tool calls', () => {
    const parsed = parseAssistantOutput(answerOnly);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.answer).toBe('الحضور 3 موظفين اليوم.');
      expect(parsed.toolCalls).toHaveLength(0);
    }
  });

  it('reads tool calls and parses their JSON-string arguments', () => {
    const parsed = parseAssistantOutput(
      JSON.stringify({
        toolCalls: [{ name: 'cashier_sales_report', input: '{"date":"2026-12-21"}' }],
        answer: '',
      }),
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.toolCalls).toEqual([{ name: 'cashier_sales_report', input: { date: '2026-12-21' } }]);
  });

  it('drops tool names that are not shaped like tool names', () => {
    const parsed = parseAssistantOutput(
      JSON.stringify({ toolCalls: [{ name: 'DROP TABLE x', input: '{}' }, { name: 'ok_tool', input: '{}' }], answer: '' }),
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.toolCalls.map((call) => call.name)).toEqual(['ok_tool']);
  });

  it('treats unparseable arguments as empty instead of failing the call', () => {
    const parsed = parseAssistantOutput(
      JSON.stringify({ toolCalls: [{ name: 'cashier_x', input: 'not json' }], answer: '' }),
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.toolCalls[0].input).toEqual({});
  });

  it('refuses text that is not JSON, and JSON with nothing usable in it', () => {
    expect(parseAssistantOutput('تفضل، الحضور 3').ok).toBe(false);
    expect(parseAssistantOutput(JSON.stringify({ toolCalls: [], answer: '   ' })).ok).toBe(false);
    expect(parseAssistantOutput(JSON.stringify({ toolCalls: 'nope', answer: 'x' })).ok).toBe(false);
  });

  it('caps the number of proposals forwarded in one round', () => {
    const many = Array.from({ length: 15 }, (_value, index) => ({ name: `tool_${index}`, input: '{}' }));
    const parsed = parseAssistantOutput(JSON.stringify({ toolCalls: many, answer: '' }));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.toolCalls).toHaveLength(10);
  });
});

describe('runCashierAssistantTurn', () => {
  it('answers without running a tool when the model needs none', async () => {
    const { deps, runTools } = harness([answerOnly]);
    const result = await runCashierAssistantTurn(request, deps);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.answer).toBe('الحضور 3 موظفين اليوم.');
      expect(result.toolsUsed).toHaveLength(0);
      expect(result.reason).toBe('answered');
      expect(result.refused).toBe(false);
    }
    expect(runTools).not.toHaveBeenCalled();
  });

  it('runs the proposed tools through the turn endpoint and answers from their results', async () => {
    const { deps, runTools, calls } = harness([askOneTool, answerOnly]);
    const result = await runCashierAssistantTurn(request, deps);

    expect(runTools).toHaveBeenCalledTimes(1);
    const [body, ctx] = runTools.mock.calls[0] as unknown as [ { toolCalls: { name: string }[] }, { requested: string; screen: string } ];
    expect(body.toolCalls.map((call) => call.name)).toEqual(['cashier_attendance_today']);
    expect(ctx.requested).toBe('اعرض لي حضور اليوم');
    expect(ctx.screen).toBe('/income/pos');

    expect(calls).toHaveLength(2);
    expect(calls[1].rawInput).toContain('نتائج الأدوات');

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.toolsUsed.map((tool) => tool.name)).toEqual(['cashier_attendance_today']);
      expect(result.reason).toBe('answered');
    }
  });

  it('never runs tools the model asks for on the final round', async () => {
    const { deps, runTools, transport } = harness([askOneTool, askOneTool]);
    const result = await runCashierAssistantTurn(request, deps);

    expect(transport).toHaveBeenCalledTimes(MAX_MODEL_ROUNDS);
    expect(runTools).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.reason).toBe('rounds_exceeded');
  });

  it('reports a refusal in Arabic-mappable codes without losing the answer', async () => {
    const refused = turnEnvelope({
      results: [
        {
          ok: false,
          tool: 'cashier_sales_report',
          auditId: 'a-2',
          status: 403,
          code: 'BRANCH_NOT_IN_PILOT',
          message: 'not available',
          durationMs: 4,
        },
      ],
      escalationId: null,
    });
    const { deps } = harness([askOneTool, answerOnly], { runTools: vi.fn(async () => refused) });
    const result = await runCashierAssistantTurn(request, deps);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.refused).toBe(true);
      expect(result.refusalCodes).toEqual(['BRANCH_NOT_IN_PILOT']);
      expect(result.toolsUsed[0].ok).toBe(false);
      expect(result.answer).not.toBe('');
    }
  });

  it('surfaces an escalation id from the turn', async () => {
    const escalated = turnEnvelope({
      results: [
        { ok: false, tool: 'cashier_x', auditId: 'a-3', status: 403, code: 'PAGE_FORBIDDEN', message: 'no', durationMs: 2 },
      ],
      escalationId: 'esc-9',
    });
    const { deps } = harness([askOneTool, answerOnly], { runTools: vi.fn(async () => escalated) });
    const result = await runCashierAssistantTurn(request, deps);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.escalationId).toBe('esc-9');
  });

  it('returns AI_NOT_CONFIGURED instead of calling the model without a key', async () => {
    const { deps, transport } = harness([answerOnly], {
      env: { NODE_ENV: 'test' } as NodeJS.ProcessEnv,
    });
    const result = await runCashierAssistantTurn(request, deps);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('AI_NOT_CONFIGURED');
    expect(transport).not.toHaveBeenCalled();
  });

  it('reports a model failure as a code, not a stack trace', async () => {
    const { deps } = harness([answerOnly], {
      transport: vi.fn(async () => {
        throw new Error('boom');
      }),
    });
    const result = await runCashierAssistantTurn(request, deps);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('ASSISTANT_MODEL_FAILED');
  });

  it('reports unusable model output as a code', async () => {
    const { deps } = harness(['مرحبا، كيف أساعدك؟']);
    const result = await runCashierAssistantTurn(request, deps);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('ASSISTANT_BAD_OUTPUT');
  });

  it('times out the whole turn and says so', async () => {
    const slow = vi.fn(
      () => new Promise<never>(() => {
        /* never settles */
      }),
    );
    const result = await runCashierAssistantTurn(request, {
      transport: slow,
      runTools: vi.fn(),
      env: ENV,
      turnTimeoutMs: 20,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('ASSISTANT_TIMEOUT');
    expect(ASSISTANT_TURN_TIMEOUT_MS).toBeGreaterThan(1000);
  });

  it('offers only read tools from the cashier scope to the model', async () => {
    const { deps, calls } = harness([answerOnly]);
    await runCashierAssistantTurn(request, deps);
    const manifest = calls[0].rawInput;
    expect(manifest).toContain('الأدوات المتاحة');
    expect(manifest).toContain('تاريخ اليوم');
    expect(manifest).toContain('"name"');
    expect(calls[0].systemPrompt).toContain('للقراءة فقط');
    expect(calls[0].schema).toBeTypeOf('object');
  });
});
