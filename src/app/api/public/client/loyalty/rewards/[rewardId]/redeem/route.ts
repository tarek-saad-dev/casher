/**
 * Retired unauthenticated redemption endpoint. Its former implementation
 * trusted query clientId, read balance outside the write transaction, and
 * generated a code without a persisted redeemable entitlement.
 * Use the verified CUT CLUB BFF catalog; purchases remain disabled until
 * atomic settlement and POS fulfillment are released.
 */
import {legacyCutClubPublicDenied} from '@/lib/cut-club/legacyPublicQuarantine';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function POST(){return legacyCutClubPublicDenied();}
export async function OPTIONS(){return legacyCutClubPublicDenied();}
