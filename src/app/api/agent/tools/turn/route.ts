import { NextRequest, NextResponse } from 'next/server';
import { requireTenantSession } from '@/lib/api-auth';
import { executeAgentTool } from '@/modules/agent-tools/execute';
import { isAgentToolsP1Enabled } from '@/modules/agent-tools/featureFlag';
import { runAgentToolTurn, type AgentToolTurnCaller } from '@/modules/agent-tools/turn';

export const runtime = 'nodejs';

/**
 * POST /api/agent/tools/turn
 *
 * The bot's single entrypoint for reading through the tool catalog. The caller's own session is
 * what every tool runs as: this handler authenticates with `requireTenantSession` and nothing else,
 * then hands the resolved caller to the turn. Each tool re-runs the caller's own checks in the gate
 * and the wrapped route runs them again, so the handler makes no authorization decision of its own.
 *
 * Body: { "toolCalls": [{ "name": "admin_branches_list", "input": {} }] }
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

  const result = await runAgentToolTurn(
    await readJsonBody(request),
    {
      origin: request.nextUrl.origin,
      headers: request.headers,
      requestId: request.headers.get('x-request-id'),
    },
    {
      authenticate: async () => ({ ok: true, caller }),
      execute: executeAgentTool,
    },
  );

  return NextResponse.json(result.body, { status: result.status });
}

async function readJsonBody(request: NextRequest): Promise<unknown> {
  try {
    return (await request.json()) as unknown;
  } catch {
    return null;
  }
}
