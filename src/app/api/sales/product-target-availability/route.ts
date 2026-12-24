import {NextRequest,NextResponse} from 'next/server';
import {isAuthResult,requirePageAccess} from '@/lib/api-auth';
import {validateUserBranchAccess} from '@/lib/branch';
import {getPool} from '@/lib/db';
import {readProductTargetReleaseState} from '@/lib/sales/productTargetReleaseServer';
export const dynamic='force-dynamic';
const json=(x:object,status=200)=>NextResponse.json(x,{status,headers:{'Cache-Control':'private, no-store',Vary:'Cookie'}});
export async function GET(req:NextRequest){
 try{
  const q=req.nextUrl.searchParams,raw=q.get('expectedBranchId'),id=Number(raw);
  if([...q.keys()].some(k=>k!=='expectedBranchId'||q.getAll(k).length!==1)||!raw||!/^\d+$/.test(raw)||!Number.isSafeInteger(id)||id<1)return json({error:'اختار فرع البيع'},409);
  const auth=await requirePageAccess('/income/pos');
  if(!isAuthResult(auth))return auth;
  if(auth.activeBranchId!==id||!(await validateUserBranchAccess(auth.userId,id)).canOperate)return json({error:'جلسة الفرع اتغيرت'},403);
  const db=await getPool();
  const policy=await readProductTargetReleaseState(()=>db.request(),{tenantId:auth.tenantId,branchId:id});
  return json({branchId:id,state:policy.state,available:policy.state==='ready'});
 }catch{return json({error:'تعذر التحقق من إتاحة تارجت المنتجات'},503);}
}
