import {legacyCutClubPublicDenied} from '@/lib/cut-club/legacyPublicQuarantine';
export const runtime='nodejs';
export const dynamic='force-dynamic';
/** Retired unauthenticated synthetic referral API. */
export async function GET(){return legacyCutClubPublicDenied();}
export async function OPTIONS(){return legacyCutClubPublicDenied();}
