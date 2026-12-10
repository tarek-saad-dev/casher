// ============================================
// GET  /api/admin/store/mystery-boxes
// POST /api/admin/store/mystery-boxes
// ============================================

import { NextResponse } from "next/server";
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { getPool, sql } from "@/lib/db";
import { requireMysteryBoxOwner, validateNewBox } from './policy';

export const runtime = "nodejs";

// GET - List all mystery boxes with rewards
export async function GET() {
  const __auth = await requirePageAccess('/admin/cut-club');
  if (!isAuthResult(__auth)) return __auth;
  const denied = await requireMysteryBoxOwner(__auth.tenantId);
  if (denied) return denied;

  try {
    const db = await getPool();

    // Get mystery box items
    const itemsResult = await db.request().input('tenantId',sql.UniqueIdentifier,__auth.tenantId).query(`
      SELECT
        si.ItemID,
        si.CategoryID,
        si.Code,
        si.NameAr,
        si.NameEn,
        si.DescriptionAr,
        si.DescriptionEn,
        si.PriceCoins,
        si.MinTierID,
        lt.TierCode as MinTierCode,
        si.StockQuantity,
        si.UnlimitedStock,
        si.ExpiresAfterDays,
        si.ImageUrl,
        si.BadgeText,
        si.IsFeatured,
        si.IsActive,
        si.SortOrder,
        (SELECT COUNT(*) FROM dbo.TblClientInventory ci
          JOIN dbo.TblClient cl ON cl.ClientID=ci.ClientID
          WHERE ci.ItemID=si.ItemID AND ci.Status='USED' AND cl.TenantId=@tenantId) as TotalOpened
      FROM [dbo].[TblLoyaltyStoreItem] si
      LEFT JOIN [dbo].[TblLoyaltyTier] lt ON lt.TierID = si.MinTierID
      WHERE si.ItemType = 'MYSTERY_BOX' AND si.SalonID IS NULL
        AND si.ServiceID IS NULL AND si.ProductID IS NULL
        AND EXISTS (SELECT 1 FROM dbo.TblLoyaltyStoreCategory c WHERE c.CategoryID=si.CategoryID AND c.SalonID IS NULL)
        AND NOT EXISTS (SELECT 1 FROM dbo.TblMysteryBoxReward r WHERE r.BoxItemID=si.ItemID
          AND (r.SalonID IS NOT NULL OR r.RewardItemID IS NOT NULL OR r.RewardType<>N'COINS'))
      ORDER BY si.SortOrder, si.ItemID
    `);

    // Get all rewards
    const rewardsResult = await db.request().query(`
      SELECT
        RewardID,
        BoxItemID,
        RewardType,
        RewardValue,
        ProbabilityWeight,
        NameAr,
        NameEn,
        IsActive
      FROM [dbo].[TblMysteryBoxReward] r
      WHERE r.IsActive=1 AND r.SalonID IS NULL AND r.RewardItemID IS NULL AND r.RewardType=N'COINS'
        AND EXISTS (SELECT 1 FROM dbo.TblLoyaltyStoreItem i JOIN dbo.TblLoyaltyStoreCategory c ON c.CategoryID=i.CategoryID
          WHERE i.ItemID=r.BoxItemID AND i.ItemType=N'MYSTERY_BOX' AND i.SalonID IS NULL
            AND i.ServiceID IS NULL AND i.ProductID IS NULL AND c.SalonID IS NULL)
      ORDER BY RewardID
    `);

    const rewardsMap = new Map<number, any[]>();
    for (const r of rewardsResult.recordset) {
      const list = rewardsMap.get(r.BoxItemID) || [];
      list.push({
        rewardId: r.RewardID,
        boxItemId: r.BoxItemID,
        rewardType: r.RewardType,
        rewardValue: r.RewardValue,
        probabilityWeight: r.ProbabilityWeight,
        nameAr: r.NameAr,
        nameEn: r.NameEn,
        isActive: r.IsActive,
      });
      rewardsMap.set(r.BoxItemID, list);
    }

    const boxes = itemsResult.recordset.map((row: Record<string, unknown>) => ({
      itemId: row.ItemID,
      categoryId: row.CategoryID,
      code: row.Code,
      nameAr: row.NameAr,
      nameEn: row.NameEn,
      descriptionAr: row.DescriptionAr,
      descriptionEn: row.DescriptionEn,
      priceCoins: row.PriceCoins,
      minTierCode: row.MinTierCode,
      stockQuantity: row.StockQuantity,
      unlimitedStock: row.UnlimitedStock,
      expiresAfterDays: row.ExpiresAfterDays,
      imageUrl: row.ImageUrl,
      badgeText: row.BadgeText,
      isFeatured: row.IsFeatured,
      isActive: row.IsActive,
      sortOrder: row.SortOrder,
      totalOpened: row.TotalOpened,
      rewards: rewardsMap.get(row.ItemID as number) || [],
    }));

    return NextResponse.json({ ok: true, boxes });
  } catch (err: unknown) {
    console.error("[admin/store/mystery-boxes GET] operation failed");
    return NextResponse.json({ ok: false, error: "Mystery box operation failed" }, { status: 500 });
  }
}

// POST - Create a new coin-only mystery box; all references validated in the transaction.
export async function POST(req: Request) {
  const __auth = await requirePageAccess('/admin/cut-club');
  if (!isAuthResult(__auth)) return __auth;
  const denied = await requireMysteryBoxOwner(__auth.tenantId);
  if (denied) return denied;
  let body: ReturnType<typeof validateNewBox>;
  try { body=validateNewBox(await req.json()); } catch { body=null; }
  if (!body) return NextResponse.json({ok:false,error:'Invalid box or reward probabilities'}, {status:400});
  try {
    const db=await getPool();
    const transaction=new sql.Transaction(db);
    await transaction.begin(sql.ISOLATION_LEVEL.READ_COMMITTED);
    try {
      const result=await new sql.Request(transaction)
        .input('categoryId',sql.Int,body.categoryId).input('code',sql.NVarChar(50),body.code)
        .input('nameAr',sql.NVarChar(200),body.nameAr).input('nameEn',sql.NVarChar(200),body.nameEn)
        .input('minTierId',sql.Int,body.minTierId).input('priceCoins',sql.Decimal(18,2),body.priceCoins)
        .input('descriptionAr',sql.NVarChar(500),body.descriptionAr).input('descriptionEn',sql.NVarChar(500),body.descriptionEn)
        .input('stockQuantity',sql.Int,body.stockQuantity).input('unlimitedStock',sql.Bit,body.unlimitedStock)
        .input('isActive',sql.Bit,body.isActive).query(`
          INSERT dbo.TblLoyaltyStoreItem
            (CategoryID,SalonID,Code,NameAr,NameEn,DescriptionAr,DescriptionEn,ItemType,PriceCoins,MinTierID,StockQuantity,UnlimitedStock,IsActive,IsFeatured,SortOrder,CreatedAt,UpdatedAt)
          OUTPUT INSERTED.ItemID
          SELECT @categoryId,NULL,@code,@nameAr,@nameEn,@descriptionAr,@descriptionEn,N'MYSTERY_BOX',@priceCoins,@minTierId,@stockQuantity,@unlimitedStock,@isActive,0,0,GETDATE(),GETDATE()
          WHERE EXISTS (SELECT 1 FROM dbo.TblLoyaltyStoreCategory c WITH(HOLDLOCK)
            WHERE c.CategoryID=@categoryId AND c.SalonID IS NULL AND c.IsActive=1)
          AND (@minTierId IS NULL OR EXISTS (SELECT 1 FROM dbo.TblLoyaltyTier t WITH(HOLDLOCK) WHERE t.TierID=@minTierId AND t.IsActive=1))
        `);
      const itemId=result.recordset[0]?.ItemID;
      if (!itemId) {
        await transaction.rollback();
        return NextResponse.json({ok:false,error:'Invalid category or tier'}, {status:400});
      }
      for (const reward of body.rewards) {
        await new sql.Request(transaction)
          .input('boxItemId',sql.Int,itemId).input('rewardValue',sql.Decimal(18,2),reward.rewardValue)
          .input('probabilityWeight',sql.Int,reward.probabilityWeight)
          .input('nameAr',sql.NVarChar(200),reward.nameAr).input('nameEn',sql.NVarChar(200),reward.nameEn)
          .query(`
            INSERT dbo.TblMysteryBoxReward
              (BoxItemID,SalonID,RewardItemID,RewardType,RewardValue,ProbabilityWeight,NameAr,NameEn,IsActive,CreatedAt,UpdatedAt)
            VALUES (@boxItemId,NULL,NULL,N'COINS',@rewardValue,@probabilityWeight,@nameAr,@nameEn,1,GETDATE(),GETDATE())
          `);
      }
      await transaction.commit();
      return NextResponse.json({ok:true,itemId});
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  } catch {
    console.error('[admin/store/mystery-boxes POST] operation failed');
    return NextResponse.json({ok:false,error:'Mystery box operation failed'}, {status:500});
  }
}
