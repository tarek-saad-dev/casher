import { ownerEnrollmentRoute } from '@/lib/auth/staffOwnerEnrollmentApi';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const POST=ownerEnrollmentRoute('verify');
