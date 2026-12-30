import { NextRequest, NextResponse } from 'next/server';
import { getPool, sql } from '@/lib/db';
import { getSession } from '@/lib/session';
import { hasPermission } from '@/lib/permissions';
import { requireBranchOperatorContext, branchErrorResponse } from '@/lib/branch/operationalGates';
import { isActiveBranchContext } from '@/lib/branch/context';
import { rejectUnexpectedTreasuryBranch } from '@/lib/treasury/expectedBranchResponse';
import { previewCloseReconciliations, type CloseReconciliationScope } from '@/lib/treasury/verifyCloseReconciliation';

export const runtime='nodejs';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store'};

export async function GET(request:NextRequest){
 try{
  const session=await getSession();
  if(!session)return NextResponse.json({error:'غير مصرح'},{status:401,headers});
  const params=request.nextUrl.searchParams;
  const day=params.get('newDay'),shift=params.get('shiftMoveId');
  if((day===null)===(shift===null))return NextResponse.json({error:'اختر يوم أو وردية فقط'},{status:400,headers});
  const permission=day!==null?'day.close':'shift.close';
  if(!hasPermission(session.UserLevel,permission))return NextResponse.json({error:'غير مصرح بالتقفيل'},{status:403,headers});
  const branch=await requireBranchOperatorContext();
  if(!isActiveBranchContext(branch))return branch;
  const mismatch=rejectUnexpectedTreasuryBranch(params,branch.branchId);
  if(mismatch)return mismatch;
  const db=await getPool();
  let scope:CloseReconciliationScope;
  if(day!==null){
   if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(Date.parse(day+'T00:00:00Z'))||new Date(day+'T00:00:00Z').toISOString().slice(0,10)!==day)
    return NextResponse.json({error:'تاريخ غير صالح'},{status:400,headers});
   const r=await db.request().input('branch',sql.Int,branch.branchId).input('date',sql.Date,day)
     .query('SELECT TOP 2 ID,NewDay FROM dbo.TblNewDay WHERE BranchID=@branch AND NewDay=@date');
   if(r.recordset.length!==1)return NextResponse.json({error:'تعذر تحديد يوم العمل'},{status:409,headers});
   scope={branchId:branch.branchId,dayId:Number(r.recordset[0].ID),dayDate:day};
  }else{
   if(!/^\d+$/.test(shift!)||!Number.isSafeInteger(Number(shift))||Number(shift)<1||Number(shift)>2147483647)
    return NextResponse.json({error:'وردية غير صالحة'},{status:400,headers});
   const r=await db.request().input('branch',sql.Int,branch.branchId).input('shift',sql.Int,Number(shift))
     .input('user',sql.Int,session.UserID).query(`SELECT sm.ID,sm.BusinessDayID,d.NewDay FROM dbo.TblShiftMove sm
       JOIN dbo.TblNewDay d ON d.ID=sm.BusinessDayID AND d.BranchID=sm.BranchID
       WHERE sm.ID=@shift AND sm.BranchID=@branch AND sm.UserID=@user`);
   if(r.recordset.length!==1)return NextResponse.json({error:'لا يمكن عرض تسوية وردية غير مملوكة لك في الفرع النشط'},{status:403,headers});
   scope={branchId:branch.branchId,dayId:Number(r.recordset[0].BusinessDayID),dayDate:r.recordset[0].NewDay,shiftMoveId:Number(shift)};
  }
  const paymentMethods=await previewCloseReconciliations(db,scope);
  return NextResponse.json({basis:'physical_signed_movements',branchId:scope.branchId,businessDayId:scope.dayId,shiftMoveId:scope.shiftMoveId??null,paymentMethods},{headers});
 }catch(error){
  const mapped=branchErrorResponse(error);if(mapped)return mapped;
  const code=(error as {statusCode?:number}).statusCode;
  if(code===400||code===409)return NextResponse.json({error:(error as Error).message},{status:code,headers});
  console.error('[reconciliation-preview]',error);
  return NextResponse.json({error:'تعذر تحميل الحركات الفعلية للتقفيل'},{status:500,headers});
 }
}
