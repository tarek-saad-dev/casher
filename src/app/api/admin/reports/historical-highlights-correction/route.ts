import { NextRequest,NextResponse } from 'next/server';
import { isAuthResult,requireAdmin,requireTenantSession } from '@/lib/api-auth';
import { validateUserBranchAccess } from '@/lib/branch/access';
import { executeAuditedAction,isAuditedActionError } from '@/lib/sensitiveActionAudit';
import {
  HISTORICAL_HIGHLIGHTS_CORRECTION as C, HistoricalTypeError, historicalHighlightsEnabled,
  historicalFingerprint, lockHistoricalHighlights, updateHistoricalHighlightsType, previewHistoricalHighlights,
  type HistoricalTypeScope,type HistoricalTypeState,
} from '@/lib/sales/historicalHighlightsTypeCorrection';
import { historicalTypeReplay,recordHistoricalTypeEvent } from '@/lib/sales/historicalHighlightsTypeEvent';

export const dynamic='force-dynamic';
const noStore={'Cache-Control':'private, no-store'};
const deny=()=>NextResponse.json({error:'الفاتورة غير موجودة في الفرع المصرح'}, {status:404,headers:noStore});
async function scopeForRequest(){
  const auth=await requireAdmin();
  if(!isAuthResult(auth))return auth;
  if(auth.activeBranchCode!==C.branchCode)return deny();
  const access=await validateUserBranchAccess(auth.userId,auth.activeBranchId);
  if(!access.canOperate)return deny();
  const session=await requireTenantSession();
  if(session instanceof NextResponse)return session;
  if(session.UserID!==auth.userId||String(session.TenantId).toLowerCase()!==auth.tenantId.toLowerCase()||
     Number(session.ActiveBranchID)!==auth.activeBranchId)return deny();
  const scope:HistoricalTypeScope={tenantId:auth.tenantId,branchId:auth.activeBranchId,actorUserId:auth.userId,actorName:auth.userName};
  return {scope,session};
}
function failure(error:unknown){
  if(error instanceof HistoricalTypeError||isAuditedActionError(error))
    return NextResponse.json({error:error.message},{status:error.statusCode,headers:noStore});
  return NextResponse.json({error:'تعذر إثبات التصحيح التاريخي؛ لم يتم تعديل البيانات'},{status:503,headers:noStore});
}
export async function GET(){
  try{
    const a=await scopeForRequest();
    if(a instanceof NextResponse)return a;
    const p=await previewHistoricalHighlights(a.scope);
    return NextResponse.json({...p,applyEnabled:historicalHighlightsEnabled(),authority:C.authority},{headers:noStore});
  }catch(error){return failure(error);}
}
export async function POST(req:NextRequest){
  try{
    if(!historicalHighlightsEnabled())return NextResponse.json({error:'التصحيح التاريخي معطل؛ المعاينة فقط'},{status:409,headers:noStore});
    const a=await scopeForRequest();
    if(a instanceof NextResponse)return a;
    const body=await req.json().catch(()=>({}));
    const requestId=String(body.requestId??'').toLowerCase(),expectedFingerprint=String(body.expectedFingerprint??'');
    const reason=typeof body.reason==='string'?body.reason.trim():'';
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(requestId)||
      !/^[0-9a-f]{64}$/.test(expectedFingerprint)||body.confirmation!=='CONFIRM_12128_39331_SERVICE'||!reason||reason.length>500)
      return NextResponse.json({error:'المعاينة والتأكيد المحدد وسبب التصحيح مطلوبة'},{status:400,headers:noStore});
    const replay=await historicalTypeReplay(a.scope,requestId,expectedFingerprint);
    if(replay)return NextResponse.json(replay,{headers:noStore});
    let before:HistoricalTypeState,after:HistoricalTypeState;
    const audit=await executeAuditedAction({
      actionType:'historical_invoice_line_type_correction',entityType:'TblinvServDetail',entityId:C.detailId,
      user:a.session,request:req,requestId,actionMethod:'POST',endpointPath:'/api/admin/reports/historical-highlights-correction',reason,
      loadOldData:async tx=>{
        before=await lockHistoricalHighlights(tx,a.scope,expectedFingerprint);
        return {tenantId:a.scope.tenantId,branchId:a.scope.branchId,authority:C.authority,...before};
      },
      execute:async tx=>{
        after=await updateHistoricalHighlightsType(tx,a.scope,before);
        return {invoiceType:after.head.InvoiceType,invoiceId:C.invoiceId,detailId:C.detailId,afterFingerprint:historicalFingerprint(after)};
      },
      loadNewData:async()=>({tenantId:a.scope.tenantId,branchId:a.scope.branchId,authority:C.authority,...after}),
      beforeCommit:async({transaction})=>recordHistoricalTypeEvent(transaction,a.scope,requestId,before,after),
    });
    return NextResponse.json({success:true,requestId,auditId:audit.auditId,...audit.data},{headers:noStore});
  }catch(error){return failure(error);}
}
