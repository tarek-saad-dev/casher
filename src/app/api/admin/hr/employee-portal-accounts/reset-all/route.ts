import { NextResponse } from 'next/server';
import { requirePageAccess, isAuthResult } from '@/lib/api-auth';
export const runtime='nodejs';

// Retire the shared-password reset. No existing account is changed by this endpoint.
export async function POST() {
  const auth=await requirePageAccess('/admin/hr');
  if(!isAuthResult(auth))return auth;
  if(auth.userLevel!=='admin'&&!auth.isSuperAdmin)return NextResponse.json({error:'ADMIN_REQUIRED'},{status:403});
  return NextResponse.json({error:'BULK_RESET_RETIRED',message:'استخدم إعادة تعيين كلمة مرور الموظف بشكل فردي.'},{status:409,headers:{'Cache-Control':'no-store'}});
}
