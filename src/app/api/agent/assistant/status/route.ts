import { NextResponse } from 'next/server';
import { requireTenantSession } from '@/lib/api-auth';
import { isAgentToolsP1Enabled } from '@/modules/agent-tools/featureFlag';
import { agentToolsForScope } from '@/modules/agent-tools/catalogs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/agent/assistant/status
 *
 * Whether the cashier assistant should appear at all. The POS screen is a client component, so the
 * panel cannot read the flag at render time on the server; it asks here instead and renders nothing
 * when the answer is no.
 *
 * Requires a session so a flag-off deployment does not advertise itself to anonymous callers, and
 * reports nothing about a user's permissions: the tool list is the catalog's, not the caller's.
 */
export async function GET() {
  if (!isAgentToolsP1Enabled()) {
    return NextResponse.json({ ok: true, available: false }, { status: 200 });
  }

  const session = await requireTenantSession();
  if (session instanceof NextResponse) {
    return NextResponse.json({ ok: true, available: false }, { status: 200 });
  }

  const readTools = agentToolsForScope('cashier').filter((tool) => tool.risk === 'read');
  return NextResponse.json(
    { ok: true, available: readTools.length > 0, toolCount: readTools.length },
    { status: 200 },
  );
}
