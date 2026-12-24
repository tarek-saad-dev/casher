import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { isActiveBranchContext, requireActiveBranchContext } from '@/lib/branch/context';
import { listUserValidBranchAccess } from '@/lib/branch/repository';
import {
  applyHistoricalDeduction47302, HistoricalCorrectionError, parseHistoricalCorrectionApproval,
  previewHistoricalDeduction47302, type CorrectionScope,
} from '@/lib/services/historicalDeduction47302Correction';

const json=(data:object,status=200)=>NextResponse.json(data,{status,headers:{'Cache-Control':'private, no-store',Vary:'Cookie'}});
const denied=()=>json({error:'غير مصرح بمراجعة التصحيح المحدد'},403);
async function authorized(expectedBranchId:number,write:boolean):Promise<CorrectionScope|NextResponse>{
  const treasury=await requirePageAccess('/treasury/daily');
  if(!isAuthResult(treasury)||!(treasury.isSuperAdmin||treasury.roles.some(role=>['super_admin','admin','manager'].includes(role))))return denied();
  const hr=await requirePageAccess('/admin/hr');
  if(!isAuthResult(hr)||hr.userId!==treasury.userId||hr.tenantId!==treasury.tenantId||hr.activeBranchId!==treasury.activeBranchId)return denied();
  const branch=await requireActiveBranchContext();
  if(!isActiveBranchContext(branch)||branch.userId!==treasury.userId||!branch.canViewReports||
    branch.branchCode.toUpperCase()!=='GLEEM'||branch.branchId!==expectedBranchId||branch.branchId!==treasury.activeBranchId||(write&&!branch.canOperate))return denied();
  const grants=await listUserValidBranchAccess(treasury.userId);
  const grant=grants.filter(g=>g.branchId===branch.branchId&&g.canViewReports&&(!write||g.canOperate));
  if(grant.length!==1)return denied();
  return{tenantId:treasury.tenantId,branchId:branch.branchId,actorId:treasury.userId};
}
function errorResponse(error:unknown){
  if(error instanceof HistoricalCorrectionError)return json({error:error.message},error.status);
  console.error('[correction-47302] scoped correction failed',error instanceof Error?error.message:'unknown');
  return json({error:'تعذر إثبات التصحيح المحدد؛ لا تعديل'},500);
}
function strictId(raw:unknown):number|null{
  const value=typeof raw==='number'?raw:typeof raw==='string'&&/^[1-9]\d{0,9}$/.test(raw)?Number(raw):NaN;
  return Number.isSafeInteger(value)&&value>0&&value<=2147483647?value:null;
}
export async function GET(req:NextRequest){
  try{
    const q=req.nextUrl.searchParams;
    if([...q.keys()].some(k=>k!=='expectedBranchId'||q.getAll(k).length!==1))return denied();
    const branchId=strictId(q.get('expectedBranchId'));if(!branchId)return denied();
    const scope=await authorized(branchId,false);if(scope instanceof NextResponse)return scope;
    return json(await previewHistoricalDeduction47302(scope));
  }catch(error){return errorResponse(error);}
}
export async function POST(req:NextRequest){
  try{
    // No actual historical APPLY is authorized at draft/release time. This server
    // gate stays off until a distinct, approved corrective operation.
    if(process.env.HISTORICAL_DEDUCTION_47302_APPLY_ENABLED!=='true')return json({error:'التصحيح التاريخي غير مفعل؛ المعاينة فقط'},403);
    let body:Record<string,unknown>;
    try{body=await req.json();if(!body||typeof body!=='object'||Array.isArray(body))throw Error('body');}
    catch{return json({error:'بيانات غير صالحة'},400);}
    const allowed=['expectedBranchId','expectedFingerprint','partnerReviewFingerprint','employeeId','deductionLedgerId','advanceLedgerId','confirmation','reason'];
    if(Object.keys(body).some(k=>!allowed.includes(k)))return denied();
    const branchId=strictId(body.expectedBranchId);if(!branchId)return denied();
    const scope=await authorized(branchId,true);if(scope instanceof NextResponse)return scope;
    const approval=parseHistoricalCorrectionApproval(body,req.headers.get('idempotency-key'));
    const result=await applyHistoricalDeduction47302(scope,approval);
    return json(result,result.replayed?200:201);
  }catch(error){return errorResponse(error);}
}
