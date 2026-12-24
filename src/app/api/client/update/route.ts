/**
 * PATCH /api/client/update — retired.
 *
 * It wrote name, mobile, phone, address and email for any clientId the caller sent, with no proof
 * that the caller is that customer. Changing a member's mobile also pushes their verified CUT CLUB
 * session into review, so a stranger could lock a customer out of their coins. The public lookup is
 * masked, so the website form could not save through this route anyway.
 *
 * It now returns the same 403 as the other retired public client routes and never opens the
 * database. A profile edit must come from a verified CUT CLUB session, not from a clientId.
 */
import { legacyCutClubPublicDenied } from '@/lib/cut-club/legacyPublicQuarantine';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH() {
  return legacyCutClubPublicDenied();
}
