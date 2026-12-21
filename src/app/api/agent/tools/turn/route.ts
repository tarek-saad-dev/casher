import { NextRequest, NextResponse } from 'next/server';
import { requireTenantSession } from '@/lib/api-auth';
import { executeAgentTool } from '@/modules/agent-tools/execute';
import { isAgentToolsP1Enabled } from '@/modules/agent-tools/featureFlag';
import { runAgentToolTurn, type AgentToolTurnAuthResult } from '@/modules/agent-tools/turn';

export const runtime = 'nodejs';

/**
 * POST /api/agent/tools/turn
 *
 * The bot's single entrypoint for reading through the tool catalog. The caller's own session is
 * what every tool runs as: this handler only authenticates and maps the session to a caller, and
 * each tool re-runs its own checks in the gate. The proxy already requires a session cookie on
 * /api/*; this handler is authoritative.
 *
 * Body: { "toolCalls": [{ "name": "admin_branches_list", "input": {} }] }
 *
 * Inert while AGENT_TOOLS_P1 is off: the response is a plain 404 and nothing is authenticated.
 */
export async function POST(request: NextRequest) {
  const requestId = request.headers.get('x-request-id');

  const result = await runAgentToolTurn(
    await readJsonBody(request),
    { origin: request.nextUrl.origin, headers: request.headers, requestId },
    {
      enabled: () => isAgentToolsP1Enabled(),
      authenticate: authenticateCaller,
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

async function authenticateCaller(): Promise<AgentToolTurnAuthResult> {
  const session = await requireTenantSession();
  if (session instanceof NextResponse) {
    return {
      ok: false,
      status: session.status,
      code: 'SESSION_REQUIRED',
      message: 'غير مصرح — يرجى تسجيل الدخول',
    };
  }
  return {
    ok: true,
    caller: {
      userId: session.UserID,
      tenantId: session.TenantId,
      branchId: session.ActiveBranchID ?? null,
    },
  };
}
