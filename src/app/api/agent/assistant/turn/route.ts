import { NextRequest, NextResponse } from 'next/server';
import { requireTenantSession } from '@/lib/api-auth';
import { executeAgentTool } from '@/modules/agent-tools/execute';
import { isAgentToolsP1Enabled } from '@/modules/agent-tools/featureFlag';
import { runCashierAssistantTurn, type AssistantTransport } from '@/modules/agent-tools/assistant/assistantTurn';
import { runAgentToolTurn, type AgentToolTurnCaller } from '@/modules/agent-tools/turn';
import { defaultGeminiTransport } from '@/modules/ai-control-plane/application/geminiLearningInterpreter';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/agent/assistant/turn
 *
 * One cashier question, answered with read tools.
 *
 * Body: { "message": "...", "screen": "/income/pos" }
 *
 * The route authenticates with the caller's own session and nothing else. The model proposes tool
 * calls; `runAgentToolTurn` executes them as that caller, which is where the 3-call budget, the
 * per-call permission gate, the pilot fence, the audit row and the escalation live. The model never
 * executes anything and never sees a credential.
 *
 * Inert while AGENT_TOOLS_P1 is off: a plain 404, before any session is read.
 */
export async function POST(request: NextRequest) {
  if (!isAgentToolsP1Enabled()) {
    return NextResponse.json({ ok: false, code: 'NOT_FOUND', message: 'Not found' }, { status: 404 });
  }

  const session = await requireTenantSession();
  if (session instanceof NextResponse) {
    return NextResponse.json(
      { ok: false, code: 'SESSION_REQUIRED', message: 'غير مصرح — يرجى تسجيل الدخول' },
      { status: session.status },
    );
  }

  const caller: AgentToolTurnCaller = {
    userId: session.UserID,
    tenantId: session.TenantId,
    branchId: session.ActiveBranchID ?? null,
  };

  const body = await readJsonBody(request);
  const message = readMessage(body);
  if (message === null) {
    return NextResponse.json(
      { ok: false, code: 'INVALID_REQUEST', message: 'message is required' },
      { status: 400 },
    );
  }
  const screen = readScreen(body);

  const envelope = await runCashierAssistantTurn(
    {
      message,
      screen,
      origin: request.nextUrl.origin,
      headers: request.headers,
      requestId: request.headers.get('x-request-id'),
    },
    {
      transport: defaultTransport,
      runTools: (turnBody, ctx) =>
        runAgentToolTurn(
          turnBody,
          ctx,
          { authenticate: async () => ({ ok: true, caller }), execute: executeAgentTool },
        ),
    },
  );

  return NextResponse.json(envelope, { status: envelope.ok ? 200 : 503 });
}

/**
 * The model call: the control plane's own Gemini transport, so the app keeps one model integration
 * and one timeout policy. Injected here rather than reached through that module's global override.
 */
const defaultTransport: AssistantTransport = (input) =>
  defaultGeminiTransport({
    rawInput: input.rawInput,
    systemPrompt: input.systemPrompt,
    schema: input.schema,
    model: input.model,
    apiKey: input.apiKey,
    timeoutMs: input.timeoutMs,
  });

const MAX_MESSAGE_CHARS = 1000;

function readMessage(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const value = (body as { message?: unknown }).message;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed === '') return null;
  return trimmed.slice(0, MAX_MESSAGE_CHARS);
}

function readScreen(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const value = (body as { screen?: unknown }).screen;
  return typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, 200) : null;
}

async function readJsonBody(request: NextRequest): Promise<unknown> {
  try {
    return (await request.json()) as unknown;
  } catch {
    return null;
  }
}
