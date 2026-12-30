import {NextRequest,NextResponse} from 'next/server';
import {requireAdmin,requirePageAccess,isAuthResult} from '@/lib/api-auth';
import {requireBranchReportAccess,isActiveBranchContext} from '@/lib/branch/context';
import {readManagerScopedClaimsReconciliation} from '@/lib/booking/memberBookingReadiness';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store, max-age=0','X-Robots-Tag':'noindex','X-Content-Type-Options':'nosniff','Vary':'Cookie'};
/** Owner/manager only. No public proxy exemption, bearer alternative or input scope. */
export async function GET(req:NextRequest){
 if(new URL(req.url).search)return NextResponse.json({ok:false,code:'INVALID_REQUEST'},{status:400,headers});
 try{
  const auth=await requireAdmin();
  if(!isAuthResult(auth))return NextResponse.json({ok:false,code:'UNAUTHORIZED'},{status:auth.status===401?401:403,headers});
  const ops=await requirePageAccess('/operations'),reports=await requirePageAccess('/admin/reports/partners');
  if(!isAuthResult(ops)||!isAuthResult(reports)||[ops,reports].some(a=>a.userId!==auth.userId||a.tenantId!==auth.tenantId||a.membershipId!==auth.membershipId))
    return NextResponse.json({ok:false,code:'REPORT_SCOPE_DENIED'},{status:403,headers});
  const branch=await requireBranchReportAccess();
  if(!isActiveBranchContext(branch)||branch.userId!==auth.userId||branch.tenantId!==auth.tenantId||auth.activeBranchId!==branch.branchId||!branch.canViewReports||![1,3].includes(branch.branchId))
    return NextResponse.json({ok:false,code:'REPORT_SCOPE_DENIED'},{status:403,headers});
  const result=await readManagerScopedClaimsReconciliation({userId:auth.userId,tenantId:auth.tenantId,membershipId:auth.membershipId});
  if(result.denied)return NextResponse.json({ok:false,code:'REPORT_SCOPE_DENIED'},{status:403,headers});
  return NextResponse.json(result.report,{status:200,headers});
 }catch{return NextResponse.json({ok:false,code:'RECONCILIATION_UNAVAILABLE'},{status:503,headers});}
}
