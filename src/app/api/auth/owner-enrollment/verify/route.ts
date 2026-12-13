import { authenticate } from '@/lib/api-auth';
import { ownerEnrollmentRoute } from '@/lib/auth/staffOwnerEnrollmentApi';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function POST(req:Request){
  // Factory defers the authoritative gate until QA/DB/signature preflight passes.
  return ownerEnrollmentRoute('verify',()=>authenticate())(req);
}
