// PATCH /api/admin/cut-club/mystery-box/:id  update a box and replace its prize list (admin can set up boxes before customers see them)
import {NextRequest,NextResponse} from 'next/server';
import {isAuthResult,requirePageAccess} from '@/lib/api-auth';
import {getPool} from '@/lib/db';
import {cutClubTenant} from '@/lib/cut-club/memberOtp';
import {mysteryBoxAdminEnabled} from '@/lib/cut-club/mysteryBox';
import {saveMysteryBox} from '@/lib/cut-club/mysteryBoxAdmin';

export const runtime='nodejs';
export const dynamic='force-dynamic';
const json=(b:unknown,status=200)=>NextResponse.json(b,{status,headers:{'Cache-Control':'no-store'}});

export async function PATCH(req:NextRequest,{params}:{params:Promise<{id:string}>}){
  const auth=await requirePageAccess('/admin/cut-club');
  if(!isAuthResult(auth))return auth;
  if(!mysteryBoxAdminEnabled())return json({ok:false,error:'تجهيز صندوق المفاجأة محتاج نظام المكافآت الجديد يبقى شغال'},403);
  const {id}=await params;
  const boxId=/^\d{1,10}$/.test(id)?Number(id):NaN;
  if(!Number.isSafeInteger(boxId)||boxId<1||boxId>2147483647)return json({ok:false,error:'رقم الصندوق غلط'},400);
  let t:string;
  try{t=cutClubTenant();}catch{return json({ok:false,error:'CUT CLUB مش متظبط على الفرع ده'},503);}
  let body:Record<string,unknown>;
  try{body=await req.json();}catch{return json({ok:false,error:'بيانات غلط'},400);}
  if(!body||typeof body!=='object'||Array.isArray(body))return json({ok:false,error:'بيانات غلط'},400);
  try{
    const r=await saveMysteryBox(await getPool(),t,{nameAr:body.nameAr,nameEn:body.nameEn,descriptionAr:body.descriptionAr,
      priceCoins:body.priceCoins,stockQuantity:body.stockQuantity,expiresAfterDays:body.expiresAfterDays,isActive:body.isActive,
      prizes:Array.isArray(body.prizes)?body.prizes:[] as never},boxId);
    return r.ok?json({ok:true,boxId:r.boxId}):json({ok:false,error:r.error},r.status);
  }catch(err){
    console.error('[admin/cut-club/mystery-box PATCH]',err instanceof Error?err.message:err);
    return json({ok:false,error:'مقدرناش نحفظ الصندوق'},500);
  }
}
