import { NextRequest, NextResponse } from "next/server";
import { getPool, sql } from "@/lib/db";
import type { Transaction } from "mssql";
import { requirePageAccess, isAuthResult } from '@/lib/api-auth';
import { requireMasterDataTenantId } from '@/platform/masterData/tenantScope';


async function validateMappingCategory(tx: Transaction, tenantId: string, empId: number, categoryId: unknown, kind: 'advance' | 'revenue') {
  const parsed=typeof categoryId==='number'?categoryId:typeof categoryId==='string'&&/^[1-9][0-9]{0,9}$/.test(categoryId)?Number(categoryId):NaN;
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > 2147483647) {
    return { status:400, error: 'معرف التصنيف غير صالح' };
  }
  const req=new sql.Request(tx).input('tenantId',sql.UniqueIdentifier,tenantId)
    .input('empId',sql.Int,empId).input('categoryId',sql.Int,parsed)
    .input('kind',sql.NVarChar(20),kind).input('catType',sql.NVarChar(30),kind==='advance'?'مصروفات':'ايرادات');
  const check=await req.query(`
    SELECT
      CASE WHEN EXISTS(SELECT 1 FROM dbo.TblExpINCat WITH (UPDLOCK,HOLDLOCK)
        WHERE ExpINID=@categoryId AND TenantId=@tenantId AND ExpINType=@catType) THEN 1 ELSE 0 END AS Owned,
      (SELECT COUNT(*) FROM dbo.TblExpCatEmpMap WITH (UPDLOCK,HOLDLOCK)
        WHERE ExpINID=@categoryId AND TxnKind=@kind AND IsActive=1 AND EmpID<>@empId) AS OtherActive,
      (SELECT COUNT(*) FROM dbo.TblExpCatEmpMap WITH (UPDLOCK,HOLDLOCK)
        WHERE ExpINID=@categoryId AND TxnKind=@kind AND EmpID=@empId) AS OwnRows
  `);
  const row=check.recordset[0];
  if (row?.Owned!==1) return {status:400,error:'التصنيف غير متاح لهذا النشاط أو النوع'};
  if (row.OtherActive>0 || row.OwnRows>1) return {status:409,error:'التصنيف مرتبط بموظف آخر أو الربط القديم ملتبس؛ اختر تصنيفًا خاصًا بالموظف'};
  return null;
}

// PATCH /api/admin/employees/:id/finance-map
// Body: { advanceExpINID?, revenueExpINID? }
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await requirePageAccess('/admin/hr');
    if (!isAuthResult(session)) return session;

    const { id } = await params;
    const empId = parseInt(id);
    if (isNaN(empId)) {
      return NextResponse.json({ error: "معرف الموظف غير صالح" }, { status: 400 });
    }

    const body = await req.json();
    const { advanceExpINID, revenueExpINID } = body;
    const tenantId = requireMasterDataTenantId(session.tenantId, 'PATCH /api/admin/employees/[id]/finance-map');

    const db = await getPool();
    const transaction = new sql.Transaction(db);
    await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);

    try {
      // Verify employee exists
      const empCheck = await new sql.Request(transaction)
        .input("empId", sql.Int, empId)
        .input("tenantId", sql.UniqueIdentifier, tenantId)
        .query(`
          SELECT EmpID, EmpName, isActive 
          FROM dbo.TblEmp 
          WHERE EmpID = @empId AND TenantId = @tenantId
        `);

      if (empCheck.recordset.length === 0) {
        await transaction.rollback();
        return NextResponse.json({ error: "الموظف غير موجود" }, { status: 404 });
      }

      const employee = empCheck.recordset[0];

      // Handle advance mapping update
      if (advanceExpINID !== undefined && advanceExpINID !== null) {
        const rejected=await validateMappingCategory(transaction,tenantId,empId,advanceExpINID,'advance');
        if(rejected){await transaction.rollback();return NextResponse.json({error:rejected.error},{status:rejected.status});}

        // Deactivate ALL existing advance mappings for this employee
        await new sql.Request(transaction)
          .input("empId", sql.Int, empId)
          .query(`
            UPDATE dbo.TblExpCatEmpMap 
            SET IsActive = 0, 
                ModifiedDate = GETDATE(),
                Notes = CONCAT(ISNULL(Notes, N''), N' | Deactivated by new advance mapping')
            WHERE EmpID = @empId AND TxnKind = N'advance'
          `);

        // Check if the new mapping already exists (but inactive)
        const existingMapping = await new sql.Request(transaction)
          .input("empId", sql.Int, empId)
          .input("expINID", sql.Int, advanceExpINID)
          .query(`
            SELECT 1 FROM dbo.TblExpCatEmpMap
            WHERE EmpID = @empId AND ExpINID = @expINID AND TxnKind = N'advance'
          `);

        if (existingMapping.recordset.length > 0) {
          // Reactivate existing mapping
          await new sql.Request(transaction)
            .input("empId", sql.Int, empId)
            .input("expINID", sql.Int, advanceExpINID)
            .query(`
              UPDATE dbo.TblExpCatEmpMap 
              SET IsActive = 1, 
                  ModifiedDate = GETDATE(),
                  Notes = CONCAT(ISNULL(Notes, N''), N' | Reactivated advance mapping')
              WHERE EmpID = @empId AND ExpINID = @expINID AND TxnKind = N'advance'
            `);
        } else {
          // Insert new advance mapping
          await new sql.Request(transaction)
            .input("empId", sql.Int, empId)
            .input("expINID", sql.Int, advanceExpINID)
            .query(`
              INSERT INTO dbo.TblExpCatEmpMap 
                (EmpID, ExpINID, TxnKind, IsActive, Notes, CreatedDate, ModifiedDate)
              VALUES
                (@empId, @expINID, N'advance', 1, 
                 N'Updated advance mapping', GETDATE(), GETDATE())
            `);
        }
      }

      // Update revenue mapping if provided
      if (revenueExpINID !== undefined && revenueExpINID !== null) {
        const rejected=await validateMappingCategory(transaction,tenantId,empId,revenueExpINID,'revenue');
        if(rejected){await transaction.rollback();return NextResponse.json({error:rejected.error},{status:rejected.status});}
        // Deactivate ALL existing revenue mappings for this employee
        await new sql.Request(transaction)
          .input("empId", sql.Int, empId)
          .query(`
            UPDATE dbo.TblExpCatEmpMap 
            SET IsActive = 0, 
                ModifiedDate = GETDATE(),
                Notes = CONCAT(ISNULL(Notes, N''), N' | Deactivated by new revenue mapping')
            WHERE EmpID = @empId AND TxnKind = N'revenue'
          `);

        // Check if the new mapping already exists (but inactive)
        const existingRevenueMapping = await new sql.Request(transaction)
          .input("empId", sql.Int, empId)
          .input("expINID", sql.Int, revenueExpINID)
          .query(`
            SELECT 1 FROM dbo.TblExpCatEmpMap
            WHERE EmpID = @empId AND ExpINID = @expINID AND TxnKind = N'revenue'
          `);

        if (existingRevenueMapping.recordset.length > 0) {
          // Reactivate existing mapping
          await new sql.Request(transaction)
            .input("empId", sql.Int, empId)
            .input("expINID", sql.Int, revenueExpINID)
            .query(`
              UPDATE dbo.TblExpCatEmpMap 
              SET IsActive = 1, 
                  ModifiedDate = GETDATE(),
                  Notes = CONCAT(ISNULL(Notes, N''), N' | Reactivated revenue mapping')
              WHERE EmpID = @empId AND ExpINID = @expINID AND TxnKind = N'revenue'
            `);
        } else {
          // Insert new revenue mapping
          await new sql.Request(transaction)
            .input("empId", sql.Int, empId)
            .input("expINID", sql.Int, revenueExpINID)
            .query(`
              INSERT INTO dbo.TblExpCatEmpMap 
                (EmpID, ExpINID, TxnKind, IsActive, Notes, CreatedDate, ModifiedDate)
              VALUES
                (@empId, @expINID, N'revenue', 1, 
                 N'Updated from employees admin', GETDATE(), GETDATE())
            `);
        }

        console.log(`Updated revenue mapping for EmpID=${empId} to ExpINID=${revenueExpINID}`);
      }

      await transaction.commit();

      // Return updated employee data
      const updatedResult = await db.request()
        .input("empId", sql.Int, empId)
        .input("tenantId", sql.UniqueIdentifier, tenantId)
        .query(`
          SELECT
            e.EmpID,
            e.EmpName,
            e.Job,
            e.isActive,
            e.BaseSalary,
            e.TargetCommissionPercent,
            e.TargetMinSales,
            e.DefaultCheckInTime,
            e.DefaultCheckOutTime,
            e.IsPayrollEnabled,
            
            -- Advance mapping
            adv.ExpINID AS AdvanceExpINID,
            advCat.CatName AS AdvanceCatName,
            
            -- Revenue mapping
            rev.ExpINID AS RevenueExpINID,
            revCat.CatName AS RevenueCatName
            
          FROM dbo.TblEmp e
          
          LEFT JOIN dbo.TblExpCatEmpMap adv
              ON adv.EmpID = e.EmpID
             AND adv.TxnKind = N'advance'
             AND adv.IsActive = 1
          LEFT JOIN dbo.TblExpINCat advCat
              ON advCat.ExpINID = adv.ExpINID AND advCat.TenantId=e.TenantId
              
          LEFT JOIN dbo.TblExpCatEmpMap rev
              ON rev.EmpID = e.EmpID
             AND rev.TxnKind = N'revenue'
             AND rev.IsActive = 1
          LEFT JOIN dbo.TblExpINCat revCat
              ON revCat.ExpINID = rev.ExpINID AND revCat.TenantId=e.TenantId
              
          WHERE e.EmpID = @empId AND e.TenantId = @tenantId
        `);

      return NextResponse.json({
        success: true,
        message: "تم تحديث الربط المالي بنجاح",
        employee: updatedResult.recordset[0]
      });

    } catch (innerErr) {
      await transaction.rollback();
      throw innerErr;
    }

  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[api/admin/employees/[id]/finance-map] PATCH error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// DELETE /api/admin/employees/:id/finance-map
// Body: { type: 'advance' | 'revenue' }
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await requirePageAccess('/admin/hr');
    if (!isAuthResult(session)) return session;

    const { id } = await params;
    const empId = parseInt(id);
    if (isNaN(empId)) {
      return NextResponse.json({ error: "معرف الموظف غير صالح" }, { status: 400 });
    }

    const body = await req.json();
    const { type } = body;

    if (!type || (type !== 'advance' && type !== 'revenue')) {
      return NextResponse.json({ 
        error: "نوع الربط المطلوب غير صالح (advance أو revenue)" 
      }, { status: 400 });
    }

    const db = await getPool();

    // Deactivate the specified mapping
    const result = await db.request()
      .input("empId", sql.Int, empId)
      .input("txnKind", sql.NVarChar(20), type)
      .input("tenantId", sql.UniqueIdentifier, requireMasterDataTenantId(session.tenantId, 'DELETE /api/admin/employees/[id]/finance-map'))
      .query(`
        UPDATE dbo.TblExpCatEmpMap 
        SET IsActive = 0, ModifiedDate = GETDATE()
        WHERE EmpID = @empId AND TxnKind = @txnKind
          AND EmpID IN (SELECT EmpID FROM dbo.TblEmp WHERE TenantId = @tenantId)
        
        SELECT @@ROWCOUNT AS AffectedRows
      `);

    const affectedRows = result.recordset[0].AffectedRows;

    if (affectedRows === 0) {
      return NextResponse.json({ 
        error: "لا يوجد ربط مالي نشط لهذا النوع" 
      }, { status: 404 });
    }

    return NextResponse.json({
      success: true,
      message: `تم حذف ربط ${type === 'advance' ? 'السلفة' : 'الإيراد'} بنجاح`
    });

  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[api/admin/employees/[id]/finance-map] DELETE error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
