import { NextResponse } from 'next/server';
import { requireTenantSession } from '@/lib/api-auth';
import { isAgentToolsP1Enabled, isAssistantWritesEnabled } from '@/modules/agent-tools/featureFlag';
import { agentToolsForScope } from '@/modules/agent-tools/catalogs';
import { cashierPanelWriteTools } from '@/modules/agent-tools/assistant/panelWrites';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/agent/assistant/status
 *
 * What the POS panel needs to know before it offers the assistant: whether the flag is on, whether
 * this caller has a session, and whether there is anything to read. `writes` says whether the panel
 * may also act, so the panel can describe itself honestly instead of promising a read-only assistant
 * on a server that can write. The `reason` field exists so a panel can say why it is unavailable
 * instead of silently disappearing.
 */
export async function GET() {
  if (!isAgentToolsP1Enabled()) {
    return NextResponse.json({ ok: true, available: false, reason: 'flag_off', writes: false }, { status: 200 });
  }

  const session = await requireTenantSession();
  if (session instanceof NextResponse) {
    return NextResponse.json({ ok: true, available: false, reason: 'no_session', writes: false }, { status: 200 });
  }

  const readTools = agentToolsForScope('cashier').filter((tool) => tool.risk === 'read');
  if (readTools.length === 0) {
    return NextResponse.json({ ok: true, available: false, reason: 'no_tools', writes: false }, { status: 200 });
  }

  const writes = isAssistantWritesEnabled();
  return NextResponse.json(
    {
      ok: true,
      available: true,
      reason: 'ok',
      toolCount: readTools.length + (writes ? cashierPanelWriteTools().length : 0),
      writes,
    },
    { status: 200 },
  );
}
