import {NextRequest,NextResponse} from 'next/server';
import {isAuthResult,requirePageAccess} from '@/lib/api-auth';
import {isActiveBranchContext,requireActiveBranchContext} from '@/lib/branch/context';
import {listUserValidBranchAccess} from '@/lib/branch/repository';
import {previewHistoricalProductPayouts} from '@/lib/services/historicalProductPayoutPreview';
export const dynamic='force-dynamic';
const json=(body:object,status=200)=>NextResponse.json(body,{status,headers:{'Cache-Control':'private, no-store',Vary:'Cookie'}});
const deny=()=>json({error:'غير مصرح بمعاينة المستندين'},403);
export async function GET(req:NextRequest){
 if(process.env.HISTORICAL_PRODUCT_PAYOUT_PREVIEW_ENABLED!=='true')return json({error:'معاينة المستندين غير مفعلة'},503);
 try{
   const params=req.nextUrl.searchParams;
   if([...params.keys()].some(k=>k!=='expectedBranchId'||params.getAll(k).length!==1))return deny();
   const raw=params.get('expectedBranchId'),branchId=Number(raw);
   if(!raw||!/^\d+$/.test(raw)||!Number.isSafeInteger(branchId)||branchId<=0||branchId>2147483647)return deny();
   const treasury=await requirePageAccess('/treasury/daily');
   if(!isAuthResult(treasury)||!(treasury.isSuperAdmin||treasury.roles.some(r=>['super_admin','admin','manager'].includes(r))))return deny();
   const hr=await requirePageAccess('/admin/hr');
   if(!isAuthResult(hr)||hr.userId!==treasury.userId||hr.tenantId.toLowerCase()!==treasury.tenantId.toLowerCase()||hr.activeBranchId!==treasury.activeBranchId)return deny();
   const branch=await requireActiveBranchContext();
   if(!isActiveBranchContext(branch)||branch.userId!==treasury.userId||!branch.canViewReports||branch.branchCode.toUpperCase()!=='GLEEM'||
      branch.branchId!==branchId||branch.branchId!==treasury.activeBranchId)return deny();
   const grants=(await listUserValidBranchAccess(treasury.userId)).filter(g=>g.branchId===branchId&&g.canViewReports);
   if(grants.length!==1)return deny();
   return json(await previewHistoricalProductPayouts({tenantId:treasury.tenantId,branchId}));
 }catch{return json({error:'تعذر إثبات المستندين؛ لا تعديل للبيانات'},503);}
}
