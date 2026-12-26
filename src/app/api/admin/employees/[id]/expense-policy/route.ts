import { NextRequest, NextResponse } from 'next/server';
import { requirePageAccess, isAuthResult } from '@/lib/api-auth';
import { getPool } from '@/lib/db';
import { EmployeeExpensePolicyError, readEmployeeExpensePolicy, saveEmployeeExpensePolicy } from '@/lib/hr/employeeExpensePolicy';

const reply=(body:object,status=200)=>NextResponse.json(body,{status,headers:{'Cache-Control':'private, no-store',Vary:'Cookie'}});
async function authorized(){
  const auth=await requirePageAccess('/admin/hr');
  if(!isAuthResult(auth)) return auth;
  if(!auth.isSuperAdmin&&auth.userLevel!=='admin'&&!auth.roles.some(r=>['admin','super_admin','manager'].includes(r))) return reply({error:'غير مصرح بتعديل سياسة المصروفات'},403);
  return auth;
}
function employeeId(id:string){const n=Number(id);return /^[1-9][0-9]{0,9}$/.test(id)&&n<=2147483647?n:null;}
function failure(error:unknown){return error instanceof EmployeeExpensePolicyError?reply({error:error.message},error.statusCode):reply({error:'تعذر تحميل أو حفظ سياسة المصروفات'},503);}
export async function GET(_request:NextRequest,{params}:{params:Promise<{id:string}>}){
  const auth=await authorized(); if(!isAuthResult(auth)) return auth;
  const id=employeeId((await params).id); if(!id) return reply({error:'معرف الموظف غير صحيح'},400);
  try{return reply(await readEmployeeExpensePolicy(await getPool(),auth.tenantId,id));}catch(error){return failure(error);}
}
export async function PATCH(request:NextRequest,{params}:{params:Promise<{id:string}>}){
  const auth=await authorized(); if(!isAuthResult(auth)) return auth;
  const id=employeeId((await params).id); if(!id) return reply({error:'معرف الموظف غير صحيح'},400);
  const input=await request.json().catch(()=>null);
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==1||typeof input.allowExpenses!=='boolean')return reply({error:'اختيار السماح بالمصروفات غير صالح'},400);
  try{return reply(await saveEmployeeExpensePolicy(auth.tenantId,id,input.allowExpenses,auth.userId));}catch(error){return failure(error);}
}
