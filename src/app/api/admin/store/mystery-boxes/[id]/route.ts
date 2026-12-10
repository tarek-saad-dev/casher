import { NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { getPool, sql } from '@/lib/db';
import { requireMysteryBoxOwner, validId } from '../policy';

export const runtime = 'nodejs';

async function setActive(itemId: number, active: boolean) {
  try {
    const db=await getPool();
    const result=await db.request().input('itemId',sql.Int,itemId).input('active',sql.Bit,active).query(`
      UPDATE i SET IsActive=@active,UpdatedAt=GETDATE()
      FROM dbo.TblLoyaltyStoreItem i
      WHERE i.ItemID=@itemId AND i.ItemType=N'MYSTERY_BOX' AND i.SalonID IS NULL
        AND i.ServiceID IS NULL AND i.ProductID IS NULL
        AND EXISTS (SELECT 1 FROM dbo.TblLoyaltyStoreCategory c WITH(HOLDLOCK)
          WHERE c.CategoryID=i.CategoryID AND c.SalonID IS NULL)
        AND NOT EXISTS (SELECT 1 FROM dbo.TblMysteryBoxReward r WITH(HOLDLOCK)
          WHERE r.BoxItemID=i.ItemID AND (r.SalonID IS NOT NULL OR r.RewardItemID IS NOT NULL OR r.RewardType<>N'COINS'))
        AND (@active=0 OR (
          (i.UnlimitedStock=1 OR ISNULL(i.StockQuantity,0)>0)
          AND EXISTS (SELECT 1 FROM dbo.TblLoyaltyStoreCategory c WITH(HOLDLOCK)
            WHERE c.CategoryID=i.CategoryID AND c.SalonID IS NULL AND c.IsActive=1)
          AND (i.MinTierID IS NULL OR EXISTS(SELECT 1 FROM dbo.TblLoyaltyTier t WITH(HOLDLOCK) WHERE t.TierID=i.MinTierID AND t.IsActive=1))
          AND NOT EXISTS (SELECT 1 FROM dbo.TblMysteryBoxReward r WITH(HOLDLOCK)
            WHERE r.BoxItemID=i.ItemID AND r.IsActive=1
              AND (r.ProbabilityWeight<=0 OR r.ProbabilityWeight>100 OR r.RewardValue<0))
          AND (SELECT SUM(CONVERT(bigint,r.ProbabilityWeight)) FROM dbo.TblMysteryBoxReward r WITH(HOLDLOCK)
            WHERE r.BoxItemID=i.ItemID AND r.IsActive=1)=100
        ))
    `);
    if ((result.rowsAffected[0]??0)!==1) return NextResponse.json({ok:false,error:'غير موجود أو غير متاح'}, {status:404});
    return NextResponse.json({ok:true});
  } catch {
    console.error('[admin/store/mystery-boxes] operation failed');
    return NextResponse.json({ok:false,error:'Mystery box operation failed'}, {status:500});
  }
}

type Params={params:Promise<{id:string}>};
export async function PATCH(req: Request,{params}:Params) {
  const auth=await requirePageAccess('/admin/cut-club');
  if (!isAuthResult(auth)) return auth;
  const denied=await requireMysteryBoxOwner(auth.tenantId);
  if (denied) return denied;
  const {id}=await params;
  if (!/^\d+$/.test(id)||!validId(Number(id))) return NextResponse.json({ok:false,error:'Invalid ID'}, {status:400});
  let body: unknown;
  try {body=await req.json();} catch {return NextResponse.json({ok:false,error:'Invalid body'}, {status:400});}
  // Existing UI only toggles activation. Do not replace historical reward rows
  // or alter purchased box terms without a separate approved financial design.
  if (!body || typeof body!=='object' || Array.isArray(body) || Object.keys(body).length!==1 ||
      !('isActive' in body) || typeof body.isActive!=='boolean') {
    return NextResponse.json({ok:false,code:'BOX_TERMS_EDIT_UNAVAILABLE',error:'Only activation changes are available'}, {status:409});
  }
  return setActive(Number(id),body.isActive);
}
export async function DELETE(_req: Request,{params}:Params) {
  const auth=await requirePageAccess('/admin/cut-club');
  if (!isAuthResult(auth)) return auth;
  const denied=await requireMysteryBoxOwner(auth.tenantId);
  if (denied) return denied;
  const {id}=await params;
  if (!/^\d+$/.test(id)||!validId(Number(id))) return NextResponse.json({ok:false,error:'Invalid ID'}, {status:400});
  return setActive(Number(id),false);
}
