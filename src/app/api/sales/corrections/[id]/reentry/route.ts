import { NextRequest,NextResponse } from 'next/server';
import { requirePageAccess,isAuthResult } from '@/lib/api-auth';
import { validateUserBranchAccess } from '@/lib/branch/access';
import { validateReplacementEventId,previewInvoiceReplacement } from '@/lib/sales/invoiceCorrectionReplacement';
import { InvoiceCorrectionError } from '@/lib/sales/invoiceCorrectionGuard';

export async function GET(_req:NextRequest,{params}:{params:Promise<{id:string}>}){
  try{
    const auth=await requirePageAccess('/income/pos');
    if(!isAuthResult(auth))return auth;
    const access=await validateUserBranchAccess(auth.userId,auth.activeBranchId);
    if(!access.canOperate)return NextResponse.json({error:'غير موجود'},{status:404});
    const correctionEventId=validateReplacementEventId((await params).id);
    if(!correctionEventId)return NextResponse.json({error:'غير موجود'},{status:404});
    const preview=await previewInvoiceReplacement({tenantId:auth.tenantId,branchId:auth.activeBranchId,correctionEventId});
    return NextResponse.json(preview,{headers:{'Cache-Control':'private, no-store'}});
  }catch(err){
    if(err instanceof InvoiceCorrectionError)return NextResponse.json({error:err.message},{status:409});
    return NextResponse.json({error:'تعذر إثبات الفاتورة الأصلية لإعادة التسجيل'},{status:503});
  }
}
