import {NextRequest,NextResponse} from 'next/server';
import {isAuthResult,requireAdmin,requirePageAccess} from '@/lib/api-auth';
import {isActiveBranchContext,requireBranchReportAccess} from '@/lib/branch/context';
import {getCairoCalendarDate} from '@/lib/businessDate';
import {readUnifiedEmployeePopulationReadiness,UnifiedPopulationReadinessError} from '@/lib/reports/unifiedEmployeePopulationReadiness';
export const runtime='nodejs';
export async function GET(request:NextRequest){
 const reply=(data:object,status=200)=>NextResponse.json(data,{status,headers:{'Cache-Control':'private, no-store',Vary:'Cookie'}});
 try{
  const admin=await requireAdmin();if(!isAuthResult(admin))return reply({error:'غير مصرح'},admin.status);
  const hr=await requirePageAccess('/admin/hr'),reports=await requirePageAccess('/admin/reports/partners');
  if(!isAuthResult(hr)||!isAuthResult(reports)||hr.userId!==admin.userId||reports.userId!==admin.userId||hr.tenantId!==admin.tenantId||reports.tenantId!==admin.tenantId)return reply({error:'غير مصرح'},403);
  const branch=await requireBranchReportAccess();
  if(!isActiveBranchContext(branch)||branch.userId!==admin.userId||branch.tenantId!==admin.tenantId||admin.activeBranchId!==branch.branchId||!branch.canViewReports)return reply({error:'غير مصرح'},403);
  const query=request.nextUrl.searchParams,month=query.get('month'),branchRaw=query.get('expectedBranchId');
  if(query.getAll('month').length!==1||query.getAll('expectedBranchId').length!==1||!month||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||month<'2026-12'||month>getCairoCalendarDate().slice(0,7)||!branchRaw||!/^\d{1,10}$/.test(branchRaw)||Number(branchRaw)!==branch.branchId)return reply({error:'الفرع أو الشهر غير متاح لهذه المراجعة'},409);
  return reply(await readUnifiedEmployeePopulationReadiness({tenantId:admin.tenantId,branchId:branch.branchId,actorUserId:admin.userId,payrollMonth:month}));
 }catch(error){
  if(error instanceof UnifiedPopulationReadinessError)return reply({error:error.message},error.statusCode);
  return reply({error:'تعذر التحقق من الجاهزية؛ لم يتم تغيير أي حساب'},503);
 }
}
