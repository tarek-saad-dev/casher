/**
 * GET /api/client/lookup — retired.
 *
 * It answered a bare mobile number with a customer record for any caller on the public internet:
 * the client id and full name, plus masked phone, address and email. Nothing proved the caller
 * held that number, so typing numbers turned the route into a customer-enumeration oracle —
 * "is this person a customer, and what is their name" — one guess at a time.
 *
 * It now returns the same 403 as the other retired public client routes and never opens the
 * database. A customer reads their own record from the verified CUT CLUB session
 * (/api/public/cut-club/wallet); staff look a customer up by phone through the authenticated,
 * tenant-scoped /api/customers/lookup-phone.
 */
import { legacyCutClubPublicDenied } from '@/lib/cut-club/legacyPublicQuarantine';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return legacyCutClubPublicDenied();
}
