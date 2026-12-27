import { NextResponse, NextRequest } from 'next/server';
import { getPool, sql } from '@/lib/db';
import { categoryDisplayColumns, categoryDisplaySelect } from '@/lib/catalog/categoryDisplayColumns';
import { categoryDisplayWire, parseCategoryDisplayWrite } from '@/lib/catalog/categoryDisplayNames';
import { invalidatePublicBookingServicesCache } from '@/lib/booking/publicBookingServices';
import { authenticate, isAuthResult, requirePageAccess } from '@/lib/api-auth';

export const runtime = 'nodejs';

// GET /api/services/categories — canonical names, display labels and admin order.
export async function GET() {
  const auth=await authenticate();
  if(!isAuthResult(auth))return auth;
  try {
    const db=await getPool();
    const columns=await categoryDisplayColumns(db);
    const rank=columns.sortOrder?'c.SortOrder':'CAST(0 AS INT) AS SortOrder';
    const result=await db.request().input('tenantId',sql.UniqueIdentifier,auth.tenantId).query(`
      SELECT c.CatID,c.CatName,${categoryDisplaySelect(columns.names)},${rank},ISNULL(p.ServiceCount,0) AS ServiceCount
      FROM dbo.TblCat c
      LEFT JOIN (SELECT CatID,COUNT(*) AS ServiceCount FROM dbo.TblPro
        WHERE isDeleted=0 AND TenantId=@tenantId GROUP BY CatID) p ON p.CatID=c.CatID
      WHERE c.TenantId=@tenantId
      ORDER BY ${columns.sortOrder?'ISNULL(c.SortOrder,999999), ':''}c.CatName,c.CatID
    `);
    return NextResponse.json(result.recordset.map((row:Record<string,unknown>)=>({
      CatID:row.CatID,CatName:row.CatName,...categoryDisplayWire(row),
      SortOrder:Number(row.SortOrder)||0,ServiceCount:Number(row.ServiceCount)||0,
    })));
  } catch(err) {
    console.error('[api/services/categories] GET failed');
    return NextResponse.json({error:'تعذر تحميل الفئات'},{status:500});
  }
}

export async function POST(req:NextRequest) {
  const auth=await authenticate();
  if(!isAuthResult(auth))return auth;
  try {
    const body=await req.json();
    if(!body||typeof body!=='object'||Array.isArray(body))return NextResponse.json({error:'بيانات الفئة غير صالحة'},{status:400});
    const {CatName,SortOrder}=body;
    if(typeof CatName!=='string'||!CatName.trim())return NextResponse.json({error:'اسم الفئة مطلوب'},{status:400});
    const labels=parseCategoryDisplayWrite(body);
    if(labels===null)return NextResponse.json({error:'أدخل اسم العرض العربي والإنجليزي معًا (200 حرف كحد أقصى)'},{status:400});
    if(labels){
      const manager=await requirePageAccess('/admin/services');
      if(!isAuthResult(manager))return manager;
      if(manager.tenantId!==auth.tenantId)return NextResponse.json({error:'غير مصرح'},{status:403});
    }
    const db=await getPool();
    const columns=await categoryDisplayColumns(db);
    if(labels&&!columns.names)return NextResponse.json({error:'تحديث أسماء الفئات غير متاح بعد'},{status:503});
    let nextOrder=0;
    if(typeof SortOrder==='number'&&Number.isFinite(SortOrder)) nextOrder=Math.trunc(SortOrder);
    else if(columns.sortOrder){
      const max=await db.request().input('tenantId',sql.UniqueIdentifier,auth.tenantId).query(
        'SELECT ISNULL(MAX(SortOrder),0) AS MaxOrder FROM dbo.TblCat WHERE TenantId=@tenantId');
      nextOrder=(Number(max.recordset[0]?.MaxOrder)||0)+10;
    }
    const fields=['TenantId','CatName'], values=['@tenantId','@CatName'], output=['INSERTED.CatID','INSERTED.CatName'];
    const request=db.request().input('tenantId',sql.UniqueIdentifier,auth.tenantId).input('CatName',CatName.trim());
    if(columns.sortOrder){
      fields.push('SortOrder'); values.push('@SortOrder'); output.push('INSERTED.SortOrder');
      request.input('SortOrder',nextOrder);
    }
    if(labels){
      fields.push('CatNameAr','CatNameEn'); values.push('@CatNameAr','@CatNameEn');
      output.push('INSERTED.CatNameAr','INSERTED.CatNameEn');
      request.input('CatNameAr',sql.NVarChar(200),labels.ar).input('CatNameEn',sql.NVarChar(200),labels.en);
    }
    const result=await request.query(`INSERT INTO dbo.TblCat (${fields.join(', ')}) OUTPUT ${output.join(', ')} VALUES (${values.join(', ')});`);
    const row=result.recordset[0];
    invalidatePublicBookingServicesCache();
    return NextResponse.json({CatID:row.CatID,CatName:row.CatName,...categoryDisplayWire(row),SortOrder:Number(row.SortOrder)||nextOrder,ServiceCount:0});
  } catch(err) {
    console.error('[api/services/categories] POST failed');
    return NextResponse.json({error:'تعذر حفظ الفئة'},{status:500});
  }
}
