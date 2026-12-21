import {publicRecoveryQaRoute} from '@/lib/auth/staffOwnerPublicRecoveryQa';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const POST=publicRecoveryQaRoute('complete');
