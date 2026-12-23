import { NextRequest, NextResponse } from 'next/server';
import { liveCashMovePredicate } from '@/lib/treasury/liveCashMoveSql';
import { getPool, sql } from '@/lib/db';
import { requireBranchOperationAccess, isActiveBranchContext } from '@/lib/branch/context';
import { getBranchBusinessDate } from '@/lib/branch/businessDay';
import { branchErrorResponse } from '@/lib/branch/operationalGates';
import { requirePageAccess, isAuthResult } from '@/lib/api-auth';
import { parseNoncashDeduction, mutateNoncashDeduction, NoncashDeductionError } from '@/lib/services/noncashDeductionService';

// GET /api/deductions — List employee deductions with optional filters
export async function GET(req: NextRequest) {
  try {
    // PHASE1D: never trust browser branchId — always filter by the session's active branch
    const auth = await requirePageAccess('/deductions');
    if (!isAuthResult(auth)) return auth;
    const branch = await requireBranchOperationAccess();
    if (!isActiveBranchContext(branch)) return branch;
    if (auth.activeBranchId !== branch.branchId || auth.userId !== branch.userId) return NextResponse.json({ error: 'سياق الفرع غير صالح' }, { status: 403 });

    const db = await getPool();
    const url = new URL(req.url);
    const dateFrom = url.searchParams.get('dateFrom');
    const dateTo = url.searchParams.get('dateTo');
    const employeeId = url.searchParams.get('employeeId');
    const today = url.searchParams.get('today'); // "1" = today only
    const paymentMethodId = url.searchParams.get('paymentMethodId');

    let whereClause = `WHERE cm.invType = N'مصروفات' AND cm.inOut = N'out' AND ${liveCashMovePredicate('cm')} AND cat.CatName LIKE N'%سلف%' AND cm.BranchID = @branchId AND cat.TenantId = @tenantId`;
    const request = db.request();
    request.input('branchId', sql.Int, branch.branchId);
    request.input('tenantId', sql.UniqueIdentifier, auth.tenantId);

    if (today === '1') {
      // Use the current open business day date for the active branch
      whereClause += ` AND cm.invDate = (SELECT TOP 1 NewDay FROM [dbo].[TblNewDay] WHERE Status = 1 AND BranchID = @branchId ORDER BY ID DESC)`;
    } else {
      if (dateFrom) {
        whereClause += ' AND cm.invDate >= @dateFrom';
        request.input('dateFrom', sql.Date, dateFrom);
      }
      if (dateTo) {
        whereClause += ' AND cm.invDate <= @dateTo';
        request.input('dateTo', sql.Date, dateTo);
      }
    }

    if (employeeId) {
      whereClause += ' AND EXISTS (SELECT 1 FROM dbo.TblExpCatEmpMap m WHERE m.ExpINID = cm.ExpINID AND m.EmpID = @employeeId AND m.TxnKind = N\'advance\')';
      request.input('employeeId', sql.Int, parseInt(employeeId));
    }

    if (paymentMethodId && paymentMethodId !== 'all') {
      whereClause += ' AND cm.PaymentMethodID = @paymentMethodId';
      request.input('paymentMethodId', sql.Int, parseInt(paymentMethodId));
    }

    const result = await request.query(`
      SELECT
        cm.ID,
        cm.invID,
        CONVERT(nvarchar(10),cm.invDate,23) AS invDate,
        cm.invTime,
        cm.ExpINID,
        ISNULL(cat.CatName, N'—') AS CatName,
        cm.GrandTolal,
        cm.Notes,
        cm.ShiftMoveID,
        cm.PaymentMethodID,
        pm.PaymentMethod,
        u.UserName,
        emp.EmpID,
        emp.EmpName,
        cm.EditHistory
      FROM [dbo].[TblCashMove] cm
      LEFT JOIN [dbo].[TblExpINCat] cat ON cm.ExpINID = cat.ExpINID
      LEFT JOIN [dbo].[TblPaymentMethods] pm ON cm.PaymentMethodID = pm.PaymentID
      LEFT JOIN [dbo].[TblShiftMove] sm ON cm.ShiftMoveID = sm.ID
      LEFT JOIN [dbo].[TblUser] u ON sm.UserID = u.UserID
      OUTER APPLY (SELECT TOP 1 m.EmpID FROM dbo.TblExpCatEmpMap m JOIN dbo.TblEmp te ON te.EmpID=m.EmpID AND te.TenantId=@tenantId WHERE m.ExpINID=cm.ExpINID AND m.TxnKind=N'advance' ORDER BY m.IsActive DESC,m.ID DESC) map
      LEFT JOIN [dbo].[TblEmp] emp ON map.EmpID = emp.EmpID
        AND emp.TenantId IN (SELECT tloc.TenantId FROM dbo.Location tloc WHERE tloc.LegacyBranchId = @branchId)
      ${whereClause}
      ORDER BY cm.ID DESC
    `);

    // Legacy cash-linked rows are displayed for review, never modified by this route.
    const legacy = result.recordset.map(row=>({...row,source:'legacy'}));
    if(paymentMethodId && paymentMethodId!=='all') return NextResponse.json(legacy);
    const ledgerRequest=db.request().input('branchId',sql.Int,branch.branchId)
      .input('tenantId',sql.UniqueIdentifier,auth.tenantId);
    let ledgerWhere="WHERE l.BranchID=@branchId AND e.TenantId=@tenantId AND l.CashMoveID IS NULL AND l.IsVoided=0 AND l.EntryReason=N'deduction' AND l.EntryDirection=N'debit' AND l.RefType LIKE N'NoncashDeduction:%'";
    if(today==='1'){
      ledgerWhere+=' AND l.EntryDate=@currentDate';
      ledgerRequest.input('currentDate',sql.Date,getBranchBusinessDate(branch));
    }else{
      if(dateFrom){ledgerWhere+=' AND l.EntryDate>=@dateFrom';ledgerRequest.input('dateFrom',sql.Date,dateFrom);}
      if(dateTo){ledgerWhere+=' AND l.EntryDate<=@dateTo';ledgerRequest.input('dateTo',sql.Date,dateTo);}
    }
    if(employeeId){ledgerWhere+=' AND l.EmpID=@employeeId';ledgerRequest.input('employeeId',sql.Int,parseInt(employeeId,10));}
    const ledger=await ledgerRequest.query(`
      SELECT l.ID,l.ID AS invID,CONVERT(nvarchar(10),l.EntryDate,23) AS invDate,
        N'' AS invTime, N'خصم دفتري (بدون حركة خزنة)' AS CatName,l.Amount AS GrandTolal,
        l.Notes,l.EmpID,e.EmpName, NULL AS PaymentMethod, N'noncash' AS source,
        NULL AS UserName, NULL AS EditHistory
      FROM dbo.TblEmpLedgerEntry l JOIN dbo.TblEmp e ON e.EmpID=l.EmpID
      ${ledgerWhere}
      ORDER BY l.ID DESC
    `);
    return NextResponse.json([...ledger.recordset,...legacy].sort((a,b)=>String(b.invDate).localeCompare(String(a.invDate)) || Number(b.ID)-Number(a.ID)));
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/deductions] GET error:', message);
    return NextResponse.json({ error: 'تعذر تحميل الخصومات' }, { status: 500 });
  }
}

async function mutate(req:NextRequest, action:'create'|'edit'|'void') {
  try {
    const auth=await requirePageAccess('/deductions');
    if(!isAuthResult(auth)) return auth;
    if(action!=='create'){
      const hr=await requirePageAccess('/admin/hr');
      if(!isAuthResult(hr)) return hr;
      if(hr.tenantId!==auth.tenantId||hr.userId!==auth.userId||hr.activeBranchId!==auth.activeBranchId) return NextResponse.json({error:'سياق المستخدم غير صالح'},{status:403});
    }
    const branch=await requireBranchOperationAccess();
    if(!isActiveBranchContext(branch)) return branch;
    if(branch.branchId!==auth.activeBranchId||branch.userId!==auth.userId) return NextResponse.json({error:'سياق الفرع غير صالح'},{status:403});
    let body:Record<string,unknown>;
    try{body=await req.json();if(!body||typeof body!=='object'||Array.isArray(body))throw Error('invalid body');}
    catch{return NextResponse.json({error:'بيانات غير صالحة'},{status:400});}
    const command=parseNoncashDeduction(action,req.headers.get('idempotency-key'),body);
    const result=await mutateNoncashDeduction(command,{tenantId:auth.tenantId,branchId:branch.branchId,actorId:auth.userId,currentDate:getBranchBusinessDate(branch)});
    return NextResponse.json(result,{status:result.replayed||action==='void'?200:201});
  }catch(error){
    if(error instanceof NoncashDeductionError)return NextResponse.json({error:error.message},{status:error.status});
    const mapped=branchErrorResponse(error);if(mapped)return mapped;
    console.error('[api/deductions] noncash mutation failed',error instanceof Error?error.message:'unknown');
    return NextResponse.json({error:'تعذر تسجيل الخصم الدفتري — لم يتم تأكيد العملية'},{status:500});
  }
}
export async function POST(req:NextRequest){return mutate(req,'create');}
export async function PUT(req:NextRequest){return mutate(req,'edit');}
export async function DELETE(req:NextRequest){return mutate(req,'void');}
