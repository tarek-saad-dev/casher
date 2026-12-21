import { NextRequest, NextResponse } from 'next/server';
import { listServiceTools, requireServiceToolGrant } from '@/modules/agent-tools/service/serviceCall';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/agent/service/tools
 *
 * What this token may call: names, descriptions and input fields only. No data, no permission, and
 * the same 404 the call route gives when the bridge is off or unconfigured.
 */
export async function GET(request: NextRequest) {
  const grant = requireServiceToolGrant(request.headers.get('authorization'));
  if (!grant.ok) return NextResponse.json(grant.body, { status: grant.status });

  const result = await listServiceTools({
    authorization: request.headers.get('authorization'),
    requestId: request.headers.get('x-request-id'),
    origin: request.nextUrl.origin,
  });
  return NextResponse.json(result.body, { status: result.status });
}
