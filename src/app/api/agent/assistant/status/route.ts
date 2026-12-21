import { NextResponse } from 'next/server';
import { requireTenantSession } from '@/lib/api-auth';
import { isAgentToolsP1Enabled } from '@/modules/agent-tools/featureFlag';
import { agentToolsForScope } from '@/modules/agent-tools/catalogs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/agent/assistant/status
 *
 * What the POS panel needs to know before it offers the assistant: whether the flag is on, whether
 * this caller has a session, and whether there is anything to read. The `reason` field exists so a
 * panel can say why it is unavailable instead of silently disappearing.
 */
export async function GET() {
  if (!isAgentToolsP1Enabled()) {
    return NextResponse.json({ ok: true, available: false, reason: 'flag_off' }, { status: 200 });
  }

  const session = await requireTenantSession();
  if (session instanceof NextResponse) {
    return NextResponse.json({ ok: true, available: false, reason: 'no_session' }, { status: 200 });
  }

  const readTools = agentToolsForScope('cashier').filter((tool) => tool.risk === 'read');
  if (readTools.length === 0) {
    return NextResponse.json({ ok: true, available: false, reason: 'no_tools' }, { status: 200 });
  }

  return NextResponse.json(
    { ok: true, available: true, reason: 'ok', toolCount: readTools.length },
    { status: 200 },
  );
}
