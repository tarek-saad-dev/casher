/**
 * POST /api/public/client/profile — the member's own record, and nothing else.
 *
 * It used to answer a bare phone number with the customer's name, mobile and registration date
 * for any caller on the internet. A phone number is not proof of identity, so typing numbers
 * returned other people's records.
 *
 * Now the caller's identity comes from the verified CUT CLUB session, the same gate as
 * /api/public/cut-club/wallet: the website BFF key plus an opaque session token. The request body
 * is ignored, so no phone or client id from the caller can choose whose record comes back, and the
 * record is read inside the session's own tenant.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getPool, sql } from '@/lib/db';
import { legacyCutClubPublicDenied } from '@/lib/cut-club/legacyPublicQuarantine';
import {
  ClubAuthError,
  getCutClubSession,
  secureBffKey,
  type VerifiedMemberIdentity,
} from '@/lib/cut-club/memberOtp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = {
  'Cache-Control': 'private, no-store, max-age=0',
  'X-Robots-Tag': 'noindex',
  'X-Content-Type-Options': 'nosniff',
};

/** The same 403 the other retired public client routes answer, for any caller we cannot verify. */
const denied = () => legacyCutClubPublicDenied();

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers });
}

export async function POST(req: NextRequest) {
  if (!secureBffKey(req.headers.get('authorization'))) return denied();

  let session: VerifiedMemberIdentity | null;
  try {
    session = await getCutClubSession(req.headers.get('x-cut-club-session'));
  } catch (err: unknown) {
    if (err instanceof ClubAuthError) {
      return NextResponse.json({ ok: false, code: err.code }, { status: err.status, headers });
    }
    console.error(
      '[public/client/profile] session error:',
      err instanceof Error ? err.message : err,
    );
    return NextResponse.json({ ok: false, code: 'CUT_CLUB_UNAVAILABLE' }, { status: 503, headers });
  }

  // No session, a suspended account, or a record still waiting for staff approval: nothing to read.
  if (!session || session.linkStatus !== 'ACTIVE' || !session.legacyClientId) return denied();

  try {
    const db = await getPool();
    const result = await db
      .request()
      .input('tenant', sql.UniqueIdentifier, session.tenantId)
      .input('clientId', sql.Int, session.legacyClientId)
      .query(`
        SELECT TOP (1)
          c.ClientID   AS id,
          c.Name       AS name,
          c.Mobile     AS phone,
          CONVERT(VARCHAR(10), c.RegisterDate, 120) AS registeredAt
        FROM dbo.TblClient c
        WHERE c.TenantId = @tenant AND c.ClientID = @clientId
      `);

    const row = result.recordset[0] as
      | { id: number; name: string | null; phone: string | null; registeredAt: string | null }
      | undefined;

    // The session points at a record that no longer exists: say nothing about it.
    if (!row) return denied();

    return NextResponse.json({ ok: true, client: row }, { headers });
  } catch (err: unknown) {
    console.error('[public/client/profile] error:', err instanceof Error ? err.message : err);
    return NextResponse.json(
      { ok: false, error: 'Failed to fetch client profile' },
      { status: 500, headers },
    );
  }
}
