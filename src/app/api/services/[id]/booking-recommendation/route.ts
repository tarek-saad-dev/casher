import { NextRequest, NextResponse } from 'next/server';
import { getPool, sql } from '@/lib/db';
import { requirePageAccess, isAuthResult } from '@/lib/api-auth';
import { hasBookingRecommendationRankColumn, normalizeBookingRecommendationRank } from '@/lib/catalog/bookingRecommendationRank';
import { evaluateServiceEligibility, type PublicBookingServiceRow } from '@/lib/booking/publicBookingServicePolicy';
import { invalidatePublicBookingServicesCache } from '@/lib/booking/publicBookingServices';

export const runtime='nodejs';
type Context={params:Promise<{id:string}>};
type Rank=number|null;
const error=(message:string,status:number)=>NextResponse.json({error:message},{status});
function serviceId(value:string):number|null {
  if(!/^[1-9][0-9]*$/.test(value))return null;
  const id=Number(value);
  return Number.isSafeInteger(id)&&id<=2147483647?id:null;
}
function validRank(value:unknown):value is Rank {
  return value===null||normalizeBookingRecommendationRank(value)!==undefined;
}
function storedRank(value:unknown):Rank|undefined {
  return value==null?null:normalizeBookingRecommendationRank(value);
}
function selectSql(locked:boolean) {
  return `SELECT p.ProID,p.ProName,p.ProNameAr,p.SPrice1,p.DurationMinutes,p.isDeleted,p.ProType,
    p.CatID,c.CatName,c.CatType,p.BookingRecommendationRank
    FROM dbo.TblPro p ${locked?'WITH (UPDLOCK,HOLDLOCK)':''}
    LEFT JOIN dbo.TblCat c ${locked?'WITH (HOLDLOCK)':''} ON c.CatID=p.CatID AND c.TenantId=p.TenantId
    WHERE p.ProID=@serviceId AND p.TenantId=@tenantId`;
}
export async function GET(_req:NextRequest,context:Context) {
  const auth=await requirePageAccess('/admin/services');
  if(!isAuthResult(auth))return auth;
  const id=serviceId((await context.params).id);
  if(id===null)return error('معرف الخدمة غير صالح',400);
  try {
    const db=await getPool();
    if(!await hasBookingRecommendationRankColumn(db))return NextResponse.json({available:false});
    const result=await db.request().input('serviceId',sql.Int,id).input('tenantId',sql.UniqueIdentifier,auth.tenantId)
      .query<PublicBookingServiceRow>(selectSql(false));
    const row=result.recordset[0];
    if(!row)return error('الخدمة غير موجودة',404);
    const rank=storedRank(row.BookingRecommendationRank);
    if(rank===undefined)return error('ترتيب التوصية الحالي غير صالح، يحتاج مراجعة',409);
    return NextResponse.json({available:true,rank,eligible:evaluateServiceEligibility(row).eligible});
  }catch{
    return error('تعذر تحميل إعداد التوصية',500);
  }
}
export async function PUT(req:NextRequest,context:Context) {
  const auth=await requirePageAccess('/admin/services');
  if(!isAuthResult(auth))return auth;
  const id=serviceId((await context.params).id);
  if(id===null)return error('معرف الخدمة غير صالح',400);
  let body:unknown;
  try {body=await req.json();}catch{return error('طلب غير صالح',400);}
  if(!body||typeof body!=='object'||Array.isArray(body))return error('طلب غير صالح',400);
  const {rank,expectedRank}=body as Record<string,unknown>;
  if(!validRank(rank)||!validRank(expectedRank))return error('ترتيب التوصية يجب أن يكون رقمًا صحيحًا موجبًا أو فارغًا، مع القيمة السابقة',400);
  try {
    const db=await getPool();
    if(!await hasBookingRecommendationRankColumn(db))return error('إعداد التوصية غير متاح قبل الترحيل المعتمد',503);
    const tx=new sql.Transaction(db);
    await tx.begin();
    let committed=false;
    try {
      const result=await new sql.Request(tx).input('serviceId',sql.Int,id).input('tenantId',sql.UniqueIdentifier,auth.tenantId)
        .query<PublicBookingServiceRow>(selectSql(true));
      const row=result.recordset[0];
      if(!row){await tx.rollback();return error('الخدمة غير موجودة',404);}
      const current=storedRank(row.BookingRecommendationRank);
      if(current===undefined||current!==expectedRank){await tx.rollback();return error('تغيرت التوصية؛ أعد تحميل الإعداد',409);}
      if(rank!==null&&!evaluateServiceEligibility(row).eligible){await tx.rollback();return error('لا يمكن التوصية بخدمة غير متاحة للحجز',409);}
      const update=await new sql.Request(tx).input('serviceId',sql.Int,id).input('tenantId',sql.UniqueIdentifier,auth.tenantId)
        .input('rank',sql.Int,rank).query(`
          UPDATE dbo.TblPro SET BookingRecommendationRank=@rank 
          WHERE ProID=@serviceId AND TenantId=@tenantId
        `);
      if(update.rowsAffected[0]!==1){await tx.rollback();return error('تعذر حفظ التوصية، أعد المحاولة',409);}
      await tx.commit();committed=true;
      invalidatePublicBookingServicesCache();
      return NextResponse.json({ok:true,rank});
    }catch(err){
      if(!committed)await tx.rollback().catch(()=>undefined);
      throw err;
    }
  }catch{
    return error('تعذر حفظ التوصية',500);
  }
}
