import { NextRequest, NextResponse } from 'next/server';
import { requireServiceToolGrant, runServiceToolCall } from '@/modules/agent-tools/service/serviceCall';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/agent/service/tools/call
 *
 * The read bridge. One read tool per request, authenticated by a scoped service token.
 *
 * Body: { "tool": "cashier_sales_today", "input": { "date": "2026-12-21" }, "branchId": 1 }
 * Auth: `Authorization: Bearer csh_<id>_<secret>`
 *
 * `requireServiceToolGrant` decides whether the caller holds a live token; it is the only auth this
 * handler does. The tool then runs through the route that owns it, as the token's staff identity, so
 * that route's own tenant, branch and page checks are what allow or refuse the read. The in-POS
 * assistant and its session model are untouched.
 *
 * Inert while AGENT_TOOLS_P1 is off or no token is configured: a plain 404, before anything is read.
 */
export async function POST(request: NextRequest) {
  const grant = requireServiceToolGrant(request.headers.get('authorization'));
  if (!grant.ok) return NextResponse.json(grant.body, { status: grant.status });

  let body: unknown = null;
  try {
    body = await request.json();
  } catch {
    body = null;
  }

  const result = await runServiceToolCall(body, {
    authorization: request.headers.get('authorization'),
    requestId: request.headers.get('x-request-id'),
    origin: request.nextUrl.origin,
  });

  return NextResponse.json(result.body, { status: result.status });
}
