import { sql } from '@/lib/db';
import type { Transaction } from 'mssql';

export interface AdvanceMappingResult {
  expINID: number;
  catName: string;
}

/**
 * Employee IDs, not display names, own advance categories.
 * Historical shared/duplicate mappings are never automatically reassigned.
 */
export async function ensureEmployeeAdvanceMapping(
  transaction: Transaction,
  tenantId: string,
  empId: number,
  empName: string,
): Promise<AdvanceMappingResult> {
  const existing = await new sql.Request(transaction)
    .input('empId', sql.Int, empId)
    .input('tenantId', sql.UniqueIdentifier, tenantId)
    .query(`
      SELECT TOP (2) m.ExpINID, c.CatName, c.TenantId, c.ExpINType,
        (SELECT COUNT(*) FROM dbo.TblExpCatEmpMap peer WITH (UPDLOCK,HOLDLOCK)
          WHERE peer.ExpINID=m.ExpINID AND peer.TxnKind=N'advance' AND peer.IsActive=1) AS ActiveOwners
      FROM dbo.TblExpCatEmpMap m WITH (UPDLOCK,HOLDLOCK)
      LEFT JOIN dbo.TblExpINCat c ON c.ExpINID=m.ExpINID
      WHERE m.EmpID=@empId AND m.TxnKind=N'advance' AND m.IsActive=1
    `);
  if (existing.recordset.length) {
    const row=existing.recordset[0];
    if (existing.recordset.length!==1 || row.ActiveOwners!==1 || String(row.TenantId).toLowerCase()!==tenantId.toLowerCase() ||
        row.ExpINType!=='مصروفات' || !row.CatName) {
      throw new Error('ربط السلفة القديم غير واضح؛ يلزم مراجعته قبل أي تعديل');
    }
    return { expINID: Number(row.ExpINID), catName: String(row.CatName) };
  }

  // Keep the recognizable expense label and include an immutable identity
  // suffix. Insert a new owned category, never retrieve by a person's name.
  const suffix=` ) [#${empId}]`;
  const prefix='سلفه ( ';
  const width=await new sql.Request(transaction).query(`
    SELECT max_length AS MaxBytes, system_type_id AS TypeId
    FROM sys.columns
    WHERE object_id=OBJECT_ID(N'dbo.TblExpINCat') AND name=N'CatName'
  `);
  const column=width.recordset[0];
  const maxBytes=Number(column?.MaxBytes),typeId=Number(column?.TypeId);
  const unicode=typeId===231 || typeId===239;
  if ((!unicode && typeId!==167 && typeId!==175) || (maxBytes!==-1 && (!Number.isSafeInteger(maxBytes) || maxBytes<=0))) {
    throw new Error('تعذر التحقق من سعة اسم تصنيف السلفة');
  }
  const limit=maxBytes===-1?100:Math.min(100,unicode?Math.floor(maxBytes/2):maxBytes);
  // For narrow legacy varchar, UTF-8 bytes are a conservative upper bound
  // across SQL Server codepages. Preserve the complete ASCII identity suffix.
  const size=(value:string)=>unicode?value.length:Buffer.byteLength(value,'utf8');
  if(size(prefix+suffix)>limit) throw new Error('عمود اسم تصنيف السلفة لا يتسع لمعرف الموظف');
  let displayName='';
  for (const char of empName) {
    if (size(prefix+displayName+char+suffix)>limit) break;
    displayName+=char;
  }
  const catName=prefix+displayName+suffix;
  const created=await new sql.Request(transaction)
    .input('tenantId', sql.UniqueIdentifier, tenantId)
    .input('catName',sql.NVarChar(200),catName)
    .query(`
      INSERT dbo.TblExpINCat(TenantId,CatName,ExpINType)
      OUTPUT INSERTED.ExpINID
      VALUES(@tenantId,@catName,N'مصروفات')
    `);
  const expINID=Number(created.recordset[0]?.ExpINID);
  if (!Number.isSafeInteger(expINID) || expINID <= 0) throw new Error('فشل في إنشاء تصنيف السلفة');
  await new sql.Request(transaction)
    .input('empID', sql.Int, empId)
    .input('expINID', sql.Int, expINID)
    .query(`
      INSERT dbo.TblExpCatEmpMap(EmpID,ExpINID,TxnKind,IsActive,Notes,CreatedDate,ModifiedDate)
      VALUES(@empID,@expINID,N'advance',1,N'Auto map on employee creation',GETDATE(),GETDATE())
    `);
  return { expINID, catName };
}
