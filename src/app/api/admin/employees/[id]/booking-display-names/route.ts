import {NextRequest,NextResponse} from 'next/server';
import {requirePageAccess,isAuthResult} from '@/lib/api-auth';
import {getPool,sql} from '@/lib/db';
import {bookingDisplayNameColumns,normalizeBookingDisplayName} from '@/lib/hr/bookingDisplayNames';
import {invalidatePublicBookingBarbersCache} from '@/lib/booking/publicBookingBarbers';

type Ctx={params:Promise<{id:string}>};
const reply=(body:object,status=200)=>NextResponse.json(body,{status,headers:{'Cache-Control':'private, no-store',Vary:'Cookie'}});
async function authorized(){
 const auth=await requirePageAccess('/admin/hr');
 if(!isAuthResult(auth))return auth;
 if(!auth.isSuperAdmin&&auth.userLevel!=='admin'&&!auth.roles.some(r=>['admin','super_admin','manager'].includes(r)))return reply({error:'غير مصرح بتعديل أسماء الحجز'},403);
 return auth;
}
function employeeId(raw:string):number|null{const n=Number(raw);return /^[1-9][0-9]{0,9}$/.test(raw)&&n<=2147483647?n:null;}
function selectSql(lock=false){return `SELECT EmpName,BookingDisplayNameAr,EmpNameEn FROM dbo.TblEmp ${lock?'WITH (UPDLOCK,HOLDLOCK)':''} WHERE EmpID=@employeeId AND TenantId=@tenantId`;}
function names(row:Record<string,unknown>){
 const nameAr=normalizeBookingDisplayName(row.BookingDisplayNameAr),nameEn=normalizeBookingDisplayName(row.EmpNameEn);
 if(nameAr===undefined||nameEn===undefined||typeof row.EmpName!=='string')return null;
 return {nameAr,nameEn,canonicalName:row.EmpName};
}
export async function GET(_req:NextRequest,ctx:Ctx){
 const auth=await authorized();if(!isAuthResult(auth))return auth;
 const id=employeeId((await ctx.params).id);if(id===null)return reply({error:'معرف الموظف غير صحيح'},400);
 try{
  const db=await getPool(),columns=await bookingDisplayNameColumns(db);
  if(!columns.ar||!columns.en)return reply({available:false});
  const r=await db.request().input('employeeId',sql.Int,id).input('tenantId',sql.UniqueIdentifier,auth.tenantId).query(selectSql());
  if(!r.recordset[0])return reply({error:'الموظف غير موجود'},404);
  const value=names(r.recordset[0]);return value?reply({available:true,...value}):reply({error:'اسم الحجز الحالي يحتاج مراجعة'},409);
 }catch{return reply({error:'تعذر تحميل أسماء الحجز'},503);}
}
export async function PUT(req:NextRequest,ctx:Ctx){
 const auth=await authorized();if(!isAuthResult(auth))return auth;
 const id=employeeId((await ctx.params).id);if(id===null)return reply({error:'معرف الموظف غير صحيح'},400);
 const input=await req.json().catch(()=>null);
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).sort().join(',')!=='expectedNameAr,expectedNameEn,nameAr,nameEn')return reply({error:'أسماء الحجز والقيم السابقة مطلوبة'},400);
 const nameAr=normalizeBookingDisplayName(input.nameAr),nameEn=normalizeBookingDisplayName(input.nameEn),expectedNameAr=normalizeBookingDisplayName(input.expectedNameAr),expectedNameEn=normalizeBookingDisplayName(input.expectedNameEn);
 if(nameAr===undefined||nameEn===undefined||expectedNameAr===undefined||expectedNameEn===undefined)return reply({error:'اسم الحجز غير صالح'},400);
 try{
  const db=await getPool(),columns=await bookingDisplayNameColumns(db);
  if(!columns.ar||!columns.en)return reply({error:'ترحيل أسماء الحجز غير متاح'},503);
  const tx=new sql.Transaction(db);await tx.begin();let committed=false;
  try{
   const r=await new sql.Request(tx).input('employeeId',sql.Int,id).input('tenantId',sql.UniqueIdentifier,auth.tenantId).query(selectSql(true));
   if(!r.recordset[0]){await tx.rollback();return reply({error:'الموظف غير موجود'},404);}
   const current=names(r.recordset[0]);
   if(!current||current.nameAr!==expectedNameAr||current.nameEn!==expectedNameEn){await tx.rollback();return reply({error:'تغيرت أسماء الحجز؛ أعد تحميلها'},409);}
   const updated=await new sql.Request(tx).input('employeeId',sql.Int,id).input('tenantId',sql.UniqueIdentifier,auth.tenantId)
    .input('nameAr',sql.NVarChar(200),nameAr).input('nameEn',sql.NVarChar(200),nameEn)
    .query(`UPDATE dbo.TblEmp SET BookingDisplayNameAr=@nameAr,EmpNameEn=@nameEn WHERE EmpID=@employeeId AND TenantId=@tenantId`);
   if(updated.rowsAffected[0]!==1){await tx.rollback();return reply({error:'تعذر حفظ أسماء الحجز'},409);}
   await tx.commit();committed=true;invalidatePublicBookingBarbersCache();
   return reply({ok:true,nameAr,nameEn});
  }catch(err){if(!committed)await tx.rollback().catch(()=>undefined);throw err;}
 }catch{return reply({error:'تعذر حفظ أسماء الحجز'},503);}
}
