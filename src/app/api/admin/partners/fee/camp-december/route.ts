import {NextRequest,NextResponse} from 'next/server';
import {isAuthResult,requireAdmin} from '@/lib/api-auth';
import {branchNow} from '@/lib/branch';
import {branchAdminTenantScopeResponse} from '@/lib/branch/context';
import {campDecemberFee} from '@/lib/branch/campDecemberFee';
import {CAMP_FEE_CONFIRMATION,CAMP_FEE_EFFECTIVE_FROM} from '@/lib/branch/campDecemberFeePolicy';

export const runtime='nodejs';
const headers={'Cache-Control':'private, no-store'};
function json(data:object,status=200){return NextResponse.json(data,{status,headers});}
const details={branchId:3,branchCode:'CAMP_CAESAR',effectiveFrom:CAMP_FEE_EFFECTIVE_FROM,before:10,after:0,
  gleemDecember:10,november:5};

async function execute(apply:boolean,req?:NextRequest){
  try{
    const auth=await requireAdmin();
    if(!isAuthResult(auth))return auth;
    if(!Number.isSafeInteger(auth.userId)||auth.userId<=0||!auth.tenantId) return json({error:'غير مصرح'},403);
    const branchDenied=await branchAdminTenantScopeResponse(auth,3);
    if(branchDenied)return branchDenied;
    const gleemDenied=await branchAdminTenantScopeResponse(auth,1);
    if(gleemDenied)return gleemDenied;
    if(apply){
      const body=await req?.json().catch(()=>null);
      if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==1||
        body.confirmation!==CAMP_FEE_CONFIRMATION) return json({error:'المراجعة والتأكيد مطلوبان'},400);
      // This owner decision is for the current December 2026 report, not a new retroactive repair after rollover.
      const liveMonth=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Cairo',year:'numeric',month:'2-digit'})
        .formatToParts(branchNow());
      const year=liveMonth.find(p=>p.type==='year')?.value,month=liveMonth.find(p=>p.type==='month')?.value;
      if(year!=='2026'||month!=='12')return json({error:'انتهت نافذة تصحيح ديسمبر؛ يلزم اعتماد مستقل'},409);
    }
    const result=await campDecemberFee({tenantId:auth.tenantId,userId:auth.userId,apply});
    if(result.status==='forbidden')return json({error:'الفرع غير موجود'},404);
    if(result.status==='conflict')return json({error:'تغيّرت فترات رسوم الإدارة؛ توقّف دون تغيير أي سجل لإعادة المراجعة'},409);
    return json({...result,...details});
  }catch(error){
    console.error('[camp-december-fee]',error);
    return json({error:'تعذر التحقق من رسوم الإدارة؛ لم يتم تأكيد أي تغيير، راجع الحالة قبل إعادة المحاولة'},503);
  }
}
export async function GET(){return execute(false);}
export async function POST(req:NextRequest){return execute(true,req);}
