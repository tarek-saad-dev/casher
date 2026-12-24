// GET  /api/admin/cut-club/mystery-box  boxes, prizes with live chances, rewards that can be prizes, recent openings
// POST /api/admin/cut-club/mystery-box  create a box with its prizes (admin can set up boxes before customers see them)
import {NextRequest,NextResponse} from 'next/server';
import {isAuthResult,requirePageAccess} from '@/lib/api-auth';
import {getPool} from '@/lib/db';
import {cutClubTenant} from '@/lib/cut-club/memberOtp';
import {mysteryBoxEnabled,mysteryBoxAdminEnabled} from '@/lib/cut-club/mysteryBox';
import {readMysteryBoxAdmin,saveMysteryBox} from '@/lib/cut-club/mysteryBoxAdmin';

export const runtime='nodejs';
export const dynamic='force-dynamic';
const json=(b:unknown,status=200)=>NextResponse.json(b,{status,headers:{'Cache-Control':'no-store'}});
function tenant():string|null{try{return cutClubTenant();}catch{return null;}}

export async function GET(){
  const auth=await requirePageAccess('/admin/cut-club');
  if(!isAuthResult(auth))return auth;
  const t=tenant();
  if(!t)return json({ok:false,error:'CUT CLUB مش متظبط على الفرع ده'},503);
  try{
    const view=await readMysteryBoxAdmin(await getPool(),t);
    return json({ok:true,enabled:mysteryBoxEnabled(),adminEnabled:mysteryBoxAdminEnabled(),...view});
  }catch(err){
    console.error('[admin/cut-club/mystery-box GET]',err instanceof Error?err.message:err);
    return json({ok:false,error:'مقدرناش نقرا صناديق المفاجأة'},500);
  }
}

export async function POST(req:NextRequest){
  const auth=await requirePageAccess('/admin/cut-club');
  if(!isAuthResult(auth))return auth;
  if(!mysteryBoxAdminEnabled())return json({ok:false,error:'تجهيز صندوق المفاجأة محتاج نظام المكافآت الجديد يبقى شغال'},403);
  const t=tenant();
  if(!t)return json({ok:false,error:'CUT CLUB مش متظبط على الفرع ده'},503);
  let body:Record<string,unknown>;
  try{body=await req.json();}catch{return json({ok:false,error:'بيانات غلط'},400);}
  if(!body||typeof body!=='object'||Array.isArray(body))return json({ok:false,error:'بيانات غلط'},400);
  try{
    const r=await saveMysteryBox(await getPool(),t,{nameAr:body.nameAr,nameEn:body.nameEn,descriptionAr:body.descriptionAr,
      priceCoins:body.priceCoins,stockQuantity:body.stockQuantity,expiresAfterDays:body.expiresAfterDays,isActive:body.isActive,
      prizes:Array.isArray(body.prizes)?body.prizes:[] as never});
    return r.ok?json({ok:true,boxId:r.boxId}):json({ok:false,error:r.error},r.status);
  }catch(err){
    console.error('[admin/cut-club/mystery-box POST]',err instanceof Error?err.message:err);
    return json({ok:false,error:'مقدرناش نحفظ الصندوق'},500);
  }
}
