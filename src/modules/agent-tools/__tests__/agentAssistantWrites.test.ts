import { describe, expect, it, vi } from 'vitest';
import {
  MAX_TOOL_CALLS_WITH_WRITES,
  MAX_TOOL_CALLS_WITHOUT_WRITES,
  runCashierAssistantConfirm,
  runCashierAssistantTurn,
  type AssistantModelRequest,
  type CashierAssistantDeps,
} from '../assistant/assistantTurn';
import { resolveConfirmSecret, signPendingWrite, verifyPendingWrite } from '../assistant/confirmation';
import {
  cashierPanelWriteTools,
  CASHIER_PANEL_CONFIRM_TOOL_NAMES,
  CASHIER_PANEL_WRITE_TOOL_NAMES,
  requiresPanelConfirmation,
} from '../assistant/panelWrites';
import { buildAgentToolBody } from '../inputSchema';
import { findAnyAgentTool } from '../catalogs';
import type { AgentToolTurnResult } from '../turn';

const ENV = {
  NODE_ENV: 'test',
  GEMINI_API_KEY: 'test-key',
  GEMINI_MODEL: 'gemini-2.0-flash',
  AGENT_ASSISTANT_WRITES: 'true',
  SESSION_SECRET: 'test-session-secret',
} as unknown as NodeJS.ProcessEnv;

const request = {
  message: 'احجز لزياد بكرة ٣ العصر بروفين',
  screen: '/income/pos',
  origin: 'https://casher.test',
  headers: new Headers({ cookie: 'session=abc' }),
  requestId: 'req-1',
};

const caller = { userId: 21, branchId: 3 };

function turnEnvelope(results: unknown[] = []): AgentToolTurnResult {
  return {
    status: 200,
    body: {
      ok: true,
      turnId: 'turn-1',
      caller: { userId: caller.userId, tenantId: '8f14e45f-ceea-467a-9a3c-1b2f0b7e5d11', branchId: caller.branchId },
      budget: { limit: MAX_TOOL_CALLS_WITH_WRITES, used: results.length, remaining: 4 },
      requested: results.length,
      truncated: false,
      escalationId: null,
      results: results as never,
    },
  };
}

const okResult = (tool: string, data: unknown = { id: 9001 }) => ({
  ok: true,
  tool,
  auditId: 'a-1',
  status: 201,
  data,
  durationMs: 12,
});

function harness(script: string[], overrides: Partial<CashierAssistantDeps> = {}) {
  const calls: AssistantModelRequest[] = [];
  const toolBodies: { toolCalls: { name: string; input: Record<string, unknown> }[] }[] = [];
  let index = 0;
  const transport = vi.fn(async (input: AssistantModelRequest) => {
    calls.push(input);
    const text = script[Math.min(index, script.length - 1)];
    index += 1;
    return { text, model: input.model };
  });
  type RunToolsBody = Parameters<CashierAssistantDeps['runTools']>[0];
  const runTools: CashierAssistantDeps['runTools'] = vi.fn(async (body: RunToolsBody) => {
    toolBodies.push({ toolCalls: body.toolCalls.map((call) => ({ name: call.name, input: call.input })) });
    return turnEnvelope(body.toolCalls.map((call) => okResult(call.name)));
  });
  const deps: CashierAssistantDeps = {
    transport,
    runTools,
    env: ENV,
    today: '2026-12-22',
    caller,
    ...overrides,
  };
  return { deps, transport, runTools, calls, toolBodies };
}

const answerOnly = JSON.stringify({ toolCalls: [], answer: 'تمام.' });
const askCreate = JSON.stringify({
  toolCalls: [
    {
      name: 'booking_create',
      input: '{"bookingDate":"2026-12-23","startTime":"15:00","clientName":"زياد","empName":"حسن","serviceNames":"بروتين"}',
    },
  ],
  answer: '',
});
const askCancel = JSON.stringify({
  toolCalls: [{ name: 'booking_cancel', input: '{"id":7515,"cancelReason":"اختبار"}' }],
  answer: '',
});

describe('the panel write list', () => {
  it('resolves every named tool to a real catalog write', () => {
    const tools = cashierPanelWriteTools();
    expect(tools).toHaveLength(CASHIER_PANEL_WRITE_TOOL_NAMES.length);
    for (const tool of tools) {
      expect(tool.risk).toBe('write');
      expect(findAnyAgentTool(tool.name)).not.toBeNull();
    }
  });

  it('keeps admin and settings writes out of the panel', () => {
    const names = new Set(CASHIER_PANEL_WRITE_TOOL_NAMES as readonly string[]);
    for (const excluded of [
      'service_create',
      'package_update',
      'store_item_delete',
      'payroll_close',
      'whatsapp_inbox_send',
      'expense_delete',
      'income_delete',
      'sale_delete',
      'attendance_bulk_save',
    ]) {
      expect(names.has(excluded)).toBe(false);
    }
  });

  it('asks for confirmation on the actions that cannot be undone', () => {
    for (const name of CASHIER_PANEL_CONFIRM_TOOL_NAMES) {
      expect(requiresPanelConfirmation(name)).toBe(true);
    }
    expect(requiresPanelConfirmation('booking_create')).toBe(false);
    expect(requiresPanelConfirmation('sale_create')).toBe(false);
  });
});

describe('writes off', () => {
  it('offers reads only and keeps the read-only prompt', async () => {
    const { deps, calls } = harness([answerOnly], { writesEnabled: false });
    await runCashierAssistantTurn(request, deps);

    expect(calls[0].systemPrompt).toContain('للقراءة فقط');
    expect(calls[0].rawInput).not.toContain('"booking_create"');
  });

  it('refuses a write tool the model names anyway, without running it', async () => {
    const { deps, runTools, toolBodies } = harness([askCreate, answerOnly], { writesEnabled: false });
    const result = await runCashierAssistantTurn(request, deps);

    const ranNames = toolBodies.flatMap((body) => body.toolCalls.map((call) => call.name));
    expect(ranNames).not.toContain('booking_create');
    expect(runTools).not.toHaveBeenCalled();
    expect(result.ok).toBe(true);
  });
});

describe('writes on', () => {
  it('offers the panel writes and the write prompt', async () => {
    const { deps, calls } = harness([answerOnly]);
    await runCashierAssistantTurn(request, deps);

    expect(calls[0].systemPrompt).toContain('عملية كتابة واحدة');
    expect(calls[0].rawInput).toContain('"booking_create"');
    expect(calls[0].rawInput).toContain('"bookingDate"');
  });

  it('runs a write the cashier asked for, then answers from its result', async () => {
    const { deps, toolBodies, calls } = harness([askCreate, answerOnly]);
    const result = await runCashierAssistantTurn(request, deps);

    expect(toolBodies).toHaveLength(1);
    expect(toolBodies[0].toolCalls.map((call) => call.name)).toEqual(['booking_create']);
    expect(calls).toHaveLength(2);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.writesEnabled).toBe(true);
      expect(result.pendingConfirmation).toBeNull();
      expect(result.toolsUsed.map((tool) => tool.name)).toEqual(['booking_create']);
    }
  });

  it('does not run a confirmation-only action: it comes back as a pending action', async () => {
    const { deps, runTools } = harness([askCancel, answerOnly]);
    const result = await runCashierAssistantTurn(request, deps);

    expect(runTools).not.toHaveBeenCalled();
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.pendingConfirmation).not.toBeNull();
      expect(result.pendingConfirmation?.tool).toBe('booking_cancel');
      expect(result.pendingConfirmation?.summary).toContain('7515');
      expect(result.answer).toContain('تأكيد');
    }
  });

  it('runs only the first of two writes proposed in one turn', async () => {
    const twoWrites = JSON.stringify({
      toolCalls: [
        { name: 'booking_create', input: '{"bookingDate":"2026-12-23","startTime":"15:00"}' },
        { name: 'booking_create', input: '{"bookingDate":"2026-12-23","startTime":"16:00"}' },
      ],
      answer: '',
    });
    const { deps, toolBodies } = harness([twoWrites, answerOnly]);
    await runCashierAssistantTurn(request, deps);

    const ran = toolBodies.flatMap((body) => body.toolCalls);
    expect(ran).toHaveLength(1);
    expect(ran[0].input).toMatchObject({ startTime: '15:00' });
  });

  it('refuses a confirmation action when the server has no key to sign one', async () => {
    const { deps, runTools } = harness([askCancel, answerOnly], {
      env: { ...ENV, SESSION_SECRET: '' } as unknown as NodeJS.ProcessEnv,
    });
    const result = await runCashierAssistantTurn(request, deps);

    expect(runTools).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('CONFIRM_UNAVAILABLE');
  });

  it('gives a write turn more room than a read turn', () => {
    expect(MAX_TOOL_CALLS_WITH_WRITES).toBeGreaterThan(MAX_TOOL_CALLS_WITHOUT_WRITES);
  });
});

describe('the confirmation token', () => {
  const secret = 'confirm-secret';
  const action = { tool: 'booking_cancel', input: { id: 7515 } };

  it('round-trips for the same user and branch', () => {
    const token = signPendingWrite(action, { secret, userId: 21, branchId: 3 });
    const verified = verifyPendingWrite(token, { secret, userId: 21, branchId: 3 });
    expect(verified.ok).toBe(true);
    if (verified.ok) expect(verified.action).toEqual(action);
  });

  it('refuses another user, another branch, a tampered token and an expired one', () => {
    const token = signPendingWrite(action, { secret, userId: 21, branchId: 3 });
    expect(verifyPendingWrite(token, { secret, userId: 22, branchId: 3 })).toMatchObject({
      ok: false,
      code: 'CONFIRM_TOKEN_MISMATCH',
    });
    expect(verifyPendingWrite(token, { secret, userId: 21, branchId: 1 })).toMatchObject({
      ok: false,
      code: 'CONFIRM_TOKEN_MISMATCH',
    });
    expect(verifyPendingWrite(`${token}x`, { secret, userId: 21, branchId: 3 })).toMatchObject({
      ok: false,
      code: 'CONFIRM_TOKEN_INVALID',
    });

    const old = signPendingWrite(action, { secret, userId: 21, branchId: 3, now: 1_000, ttlMs: 10 });
    expect(verifyPendingWrite(old, { secret, userId: 21, branchId: 3, now: 5_000 })).toMatchObject({
      ok: false,
      code: 'CONFIRM_TOKEN_EXPIRED',
    });
  });

  it('prefers a dedicated key and falls back to the session secret', () => {
    expect(resolveConfirmSecret({ AGENT_ASSISTANT_CONFIRM_SECRET: 'k1', SESSION_SECRET: 'k2' } as unknown as NodeJS.ProcessEnv)).toBe('k1');
    expect(resolveConfirmSecret({ SESSION_SECRET: 'k2' } as unknown as NodeJS.ProcessEnv)).toBe('k2');
    expect(resolveConfirmSecret({} as unknown as NodeJS.ProcessEnv)).toBeNull();
  });
});

describe('running an approved action', () => {
  const token = signPendingWrite(
    { tool: 'booking_cancel', input: { id: 7515 } },
    { secret: 'test-session-secret', userId: 21, branchId: 3 },
  );

  it('runs exactly the action the token names and reports what the route did', async () => {
    const { deps, toolBodies } = harness([answerOnly]);
    const result = await runCashierAssistantConfirm(
      { token, userId: 21, branchId: 3, origin: 'https://casher.test', headers: null, requestId: 'r2', screen: '/income/pos' },
      { runTools: deps.runTools, env: ENV },
    );

    expect(toolBodies).toHaveLength(1);
    expect(toolBodies[0].toolCalls).toEqual([{ name: 'booking_cancel', input: { id: 7515 } }]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.answer).toContain('إلغاء حجز رقم 7515');
      expect(result.pendingConfirmation).toBeNull();
    }
  });

  it('refuses a token minted for another user', async () => {
    const { deps, runTools } = harness([answerOnly]);
    const result = await runCashierAssistantConfirm(
      { token, userId: 99, branchId: 3, origin: 'https://casher.test', headers: null, requestId: 'r2', screen: null },
      { runTools: deps.runTools, env: ENV },
    );

    expect(runTools).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('CONFIRM_TOKEN_MISMATCH');
  });

  it('does nothing when writes are off', async () => {
    const { deps, runTools } = harness([answerOnly]);
    const result = await runCashierAssistantConfirm(
      { token, userId: 21, branchId: 3, origin: 'https://casher.test', headers: null, requestId: 'r2', screen: null },
      { runTools: deps.runTools, env: ENV, writesEnabled: false },
    );

    expect(runTools).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('WRITES_DISABLED');
  });
});

describe('the route body a write sends', () => {
  it('types integers back and honours a bodyMap', () => {
    const booking = findAnyAgentTool('booking_create');
    expect(booking).not.toBeNull();
    if (booking) {
      const body = buildAgentToolBody(booking, {
        bookingDate: '2026-12-23',
        startTime: '15:00',
        clientId: '12',
      });
      expect(body).toMatchObject({ clientId: 12, bookingDate: '2026-12-23', startTime: '15:00' });
    }

    const transfer = findAnyAgentTool('treasury_transfer');
    if (transfer) {
      const body = buildAgentToolBody(transfer, {
        amount: '500',
        fromPaymentMethodId: '1',
        toPaymentMethodId: '2',
      });
      expect(body).toMatchObject({ amount: 500, fromPaymentMethodId: 1, toPaymentMethodId: 2 });
    }
  });
});

describe('exactly-once tip bridge identity',()=>{
 it('requires an explicit stable caller operation key and preserves it through route mapping',()=>{
  const tool=findAnyAgentTool('tip_create')!;
  expect(tool.body?.find(field=>field.name==='idempotencyKey')?.required).toBe(true);
  const input={empId:'7',invoiceTotal:'200',amountPaid:'215',paymentMethodId:'1',idempotencyKey:'tip-request-123'};
  expect(buildAgentToolBody(tool,input)).toEqual({empId:7,invoiceTotal:200,amountPaid:215,paymentMethodId:1,idempotencyKey:'tip-request-123'});
  expect(buildAgentToolBody(tool,input)).toEqual(buildAgentToolBody(tool,{...input}));
  expect(()=>buildAgentToolBody(tool,{...input,idempotencyKey:''})).toThrow(/Stable tip operation key/);
 });
});
