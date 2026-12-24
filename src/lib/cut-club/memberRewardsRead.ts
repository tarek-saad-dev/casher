import 'server-only';
import {getPool,sql} from '@/lib/db';
import {getCutClubSession} from './memberOtp';
import {approvedStageRewardScope,verifyStageRewardOwnerBranch} from './stagingRewardScope';
import {readStageRewardProjection,productionRewardPoolReady} from './stagingRewardSqlPort';
import {isCutClubCashierBranchApproved} from './cashierProductionBranchPolicy';
import {productionRewardPurchaseScope} from './rewardPurchaseProductionPolicy';
import {cutClubTenant} from './memberOtp';
import {rewardPricingV2Enabled,discountPercentOf,availableGems,type WebsiteRewardKind} from './rewardPricingV2';
import {mysteryBoxEnabled,chancesOf,MAX_BOX_PRIZES,MAX_PRIZE_WEIGHT} from './mysteryBox';
import type {ConnectionPool,Transaction} from 'mssql';

/**
 * Read-only member storefront projection. No clientId/phone query parameters,
 * no purchase side effects, and no exposing another tenant's branch stock.
 * The pilot lists only approved global reward IDs; branch-specific inventory
 * requires separately reviewed tenant-owned branch mapping.
 */
const approved:Readonly<Record<number,number>>=Object.freeze({
  15:39, // Face Mask
  16:22, // Oil Bath
  17:11, // Basic SkinCare
  18:9,  // Hair Cut
});
export type CutClubReward={
  id:number;nameAr:string;nameEn:string;description:string;
  priceCoins:number;serviceId:number|null;
  stockState:'available'|'out_of_stock';
  expiresAfterDays:number|null;canAfford:boolean|null;
  serviceMappingReady:boolean;purchaseAvailable:boolean;
  /** Rewards v2 only (CUT_CLUB_REWARD_PRICING_V2_ENABLED). Absent while it is off, so the website contract is unchanged. */
  kind?:WebsiteRewardKind;discountPercent?:number|null;priceGems?:number;canAffordGems?:boolean|null;
};
/** Mystery box (CUT_CLUB_MYSTERY_BOX_ENABLED): paid in coins only; the prize list and each
 * prize's chance are shown before opening. Chances count only prizes in stock now, the same
 * set the draw uses. */
export type CutClubBoxPrize={nameAr:string;kind:WebsiteRewardKind;discountPercent:number|null;chancePercent:number};
export type CutClubBox={
  id:number;nameAr:string;nameEn:string;description:string;priceCoins:number;
  stockState:'available'|'out_of_stock';expiresAfterDays:number|null;
  canAfford:boolean|null;purchaseAvailable:boolean;prizes:CutClubBoxPrize[];
};
export type CutClubCatalog={
  balance:number|null;purchaseEnabled:boolean;items:CutClubReward[];
  /** Mystery box only; absent while the box is switched off, so the website contract is unchanged. */
  boxes?:CutClubBox[];
  /** Rewards v2 only: gems the member can spend; null when not linked to a cashier customer. */
  gemBalance?:number|null;
};

function safeCoins(v:unknown):number|null{
  if(v===null||v===undefined)return null;
  const n=Number(v);
  return Number.isFinite(n)&&n>=0&&Number.isSafeInteger(Math.round(n*100))&&Math.round(n*100)/100===n?n:null;
}

async function readCatalogSnapshot(tx:Transaction,token:unknown,production=false,v2=false){
  const member=await getCutClubSession(token,tx);
  if(!member||!['ACTIVE','UNLINKED','REVIEW_REQUIRED'].includes(member.linkStatus))return null;
  let balance:number|null=null;
  if(member.linkStatus==='ACTIVE'&&member.legacyClientId){
    const b=await new sql.Request(tx)
      .input('tenant',sql.UniqueIdentifier,member.tenantId)
      .input('clientId',sql.Int,member.legacyClientId)
      .query<{PointsBalance:number|null}>(`
        SELECT TOP(2) l.PointsBalance
        FROM dbo.TblClient c
        INNER JOIN dbo.TblClientLoyalty l ON l.ClientID=c.ClientID AND l.IsActive=1
        WHERE c.TenantId=@tenant AND c.ClientID=@clientId
      `);
    if(b.recordset.length===1)balance=safeCoins(b.recordset[0].PointsBalance);
  }
  const found=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,member.tenantId).query<{
    ItemID:number;NameAr:string|null;NameEn:string|null;DescriptionAr:string|null;
    PriceCoins:number;ServiceID:number|null;StockQuantity:number|null;
    UnlimitedStock:boolean;ExpiresAfterDays:number|null;ActiveTenantServiceCount:number;
    ItemType?:string;Value?:number|null;PriceGems?:number;
  }>(production&&v2?`
    SELECT TOP(24) s.ItemID,s.NameAr,s.NameEn,s.DescriptionAr,s.PriceCoins,s.PriceGems,s.ItemType,s.Value,s.ServiceID,
      s.StockQuantity,s.UnlimitedStock,s.ExpiresAfterDays,
      (SELECT COUNT(*) FROM dbo.TblPro p
       WHERE p.TenantId=@tenant AND p.ProID=s.ServiceID AND p.isDeleted=0 AND p.ProType=N'serv') AS ActiveTenantServiceCount
    FROM dbo.TblLoyaltyStoreItem s
    WHERE s.SalonID IS NULL AND s.IsActive=1
      AND (s.ItemType='FREE_SERVICE' OR (s.ItemType='DISCOUNT_PERCENT' AND s.Value BETWEEN 1 AND 99 AND s.Value=FLOOR(s.Value)))
      AND (s.PriceCoins>0 OR s.PriceGems>0)
    ORDER BY s.SortOrder,s.ItemID
  `:production?`
    SELECT TOP(24) s.ItemID,s.NameAr,s.NameEn,s.DescriptionAr,s.PriceCoins,s.ServiceID,
      s.StockQuantity,s.UnlimitedStock,s.ExpiresAfterDays,
      (SELECT COUNT(*) FROM dbo.TblPro p
       WHERE p.TenantId=@tenant AND p.ProID=s.ServiceID AND p.isDeleted=0 AND p.ProType=N'serv') AS ActiveTenantServiceCount
    FROM dbo.TblLoyaltyStoreItem s
    WHERE s.SalonID IS NULL AND s.IsActive=1 AND s.ItemType='FREE_SERVICE' AND s.PriceCoins>0
    ORDER BY s.SortOrder,s.ItemID
  `:`
    SELECT TOP(4) s.ItemID,s.NameAr,s.NameEn,s.DescriptionAr,s.PriceCoins,s.ServiceID,
      s.StockQuantity,s.UnlimitedStock,s.ExpiresAfterDays,
      (SELECT COUNT(*) FROM dbo.TblPro p
       WHERE p.TenantId=@tenant AND p.ProID=s.ServiceID AND p.isDeleted=0 AND p.ProType=N'serv') AS ActiveTenantServiceCount
    FROM dbo.TblLoyaltyStoreItem s
    WHERE s.ItemID IN (15,16,17,18)
      AND s.SalonID IS NULL AND s.IsActive=1 AND s.ItemType='FREE_SERVICE'
      AND s.PriceCoins>=0
    ORDER BY s.SortOrder,s.ItemID
  `);
  const items:CutClubReward[]=found.recordset.flatMap(row=>{
    if(!production&&!(row.ItemID in approved))return [];
    const price=safeCoins(row.PriceCoins);
    if(price===null)return [];
    const priceGems=v2?Number(row.PriceGems):0;
    if(!Number.isSafeInteger(priceGems)||priceGems<0)return [];
    const kind:WebsiteRewardKind=v2&&row.ItemType==='DISCOUNT_PERCENT'?'DISCOUNT_PERCENT':'FREE_SERVICE';
    const discountPercent=kind==='DISCOUNT_PERCENT'?discountPercentOf(row.Value):null;
    if(kind==='DISCOUNT_PERCENT'&&discountPercent===null)return [];
    const stockState=row.UnlimitedStock||Number(row.StockQuantity)>0?'available':'out_of_stock';
    const desc=(row.DescriptionAr||'').trim().slice(0,350);
    // An approved numeric mapping alone does not prove the linked service is
    // still active or belongs to this tenant. Never advertise readiness without both.
    // Production: the reward names its own service, which must be an active service of this tenant.
    const serviceMappingReady=(production?Number.isSafeInteger(row.ServiceID)&&Number(row.ServiceID)>0:row.ServiceID===approved[row.ItemID])&&
      row.ActiveTenantServiceCount===1;
    return [{
      id:row.ItemID,
      nameAr:String(row.NameAr||'مكافأة CUT CLUB').slice(0,100),
      nameEn:String(row.NameEn||'CUT CLUB Reward').slice(0,100),
      description:desc,
      priceCoins:price,
      serviceId:serviceMappingReady?row.ServiceID:null,
      stockState,
      expiresAfterDays:Number.isSafeInteger(row.ExpiresAfterDays)&&Number(row.ExpiresAfterDays)>0?row.ExpiresAfterDays:null,
      canAfford:balance===null?null:balance>=price,
      serviceMappingReady,
      purchaseAvailable:false as const,
      ...(v2?{kind,discountPercent,priceGems,canAffordGems:null}:{}),
    }];
  });
  return {member,catalog:{balance,purchaseEnabled:false,items,...(v2?{gemBalance:null}:{})} satisfies CutClubCatalog};
}

async function readOnlySnapshot(db:ConnectionPool,token:unknown,production=false,v2=false){
  const tx=new sql.Transaction(db);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
    const snapshot=await readCatalogSnapshot(tx,token,production,v2);
    await tx.commit();return snapshot;
  }catch(e){await tx.rollback().catch(()=>null);throw e;}
}

export function stageRewardCatalogEnabled():boolean{
  return process.env.CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED==='true'&&
    process.env.CUT_CLUB_STAGING_REWARD_INTENT_ENABLED==='true'&&
    process.env.CUT_CLUB_STAGING_CLAIM_WRITE_ENABLED==='true'&&
    process.env.POS_SALE_IDEMPOTENCY_ENABLED==='true';
}

/** Production website purchase admission (same gate as the purchase route). */
export function productionRewardCatalogEnabled():boolean{
  let tenant:string|null=null;
  try{tenant=cutClubTenant();}catch{tenant=null;}
  return productionRewardPurchaseScope(tenant)!==null;
}

type ProductionReadiness={tierRank:number|null;gems:number|null;items:Map<number,{requiredRank:number|null;unlimited:boolean;stock:number}>};
async function readProductionReadiness(db:ConnectionPool,tenant:string,clientId:number,v2=false):Promise<ProductionReadiness>{
  const tierRow=await db.request().input('tenant',sql.UniqueIdentifier,tenant).input('clientId',sql.Int,clientId)
    .query<{TierRank:number|null}>(`
      SELECT TOP(2) tier.SortOrder AS TierRank
      FROM dbo.TblClient c
      JOIN dbo.TblClientLoyalty l ON l.ClientID=c.ClientID AND l.IsActive=1
      JOIN dbo.TblLoyaltyTier tier ON tier.TierID=l.TierID AND tier.IsActive=1
      WHERE c.ClientID=@clientId AND c.TenantId=@tenant
    `);
  const rows=await db.request().query<{ItemID:number;RequiredTierRank:number|null;UnlimitedStock:boolean;StockQuantity:number|null}>(`
    SELECT si.ItemID,
      CASE WHEN si.MinTierID IS NULL THEN 1 ELSE requiredTier.SortOrder END AS RequiredTierRank,
      si.UnlimitedStock,si.StockQuantity
    FROM dbo.TblLoyaltyStoreItem si
    LEFT JOIN dbo.TblLoyaltyTier requiredTier ON requiredTier.TierID=si.MinTierID AND requiredTier.IsActive=1
    WHERE si.SalonID IS NULL AND si.IsActive=1 AND si.ItemType ${v2?"IN ('FREE_SERVICE','DISCOUNT_PERCENT')":"='FREE_SERVICE'"}
  `);
  const tier=tierRow.recordset.length===1?Number(tierRow.recordset[0].TierRank):NaN;
  // Rewards v2: spendable gems = earned (applied referral claims) - spent (receipts of vouchers not cancelled).
  let gems:number|null=null;
  if(v2&&clientId>0){
    const g=await db.request().input('tenant',sql.UniqueIdentifier,tenant).input('clientId',sql.Int,clientId)
      .query<{Earned:number|string;Spent:number|string}>(`
        SELECT (SELECT COUNT_BIG(*) FROM dbo.TblReferralVisitClaim x
            WHERE x.TenantId=@tenant AND x.ReferrerClientID=@clientId AND x.Status=N'APPLIED') AS Earned,
          (SELECT ISNULL(SUM(CAST(c.GemsCharged AS BIGINT)),0) FROM dbo.CutClubRewardCommand c
            JOIN dbo.TblClientInventory i ON i.InventoryID=c.InventoryId
            WHERE c.TenantId=@tenant AND c.CustomerId=@clientId AND i.Status<>N'CANCELLED') AS Spent
      `);
    const earned=Number(g.recordset[0]?.Earned),spent=Number(g.recordset[0]?.Spent);
    gems=availableGems(earned,spent);
  }
  return {
    gems,
    tierRank:Number.isSafeInteger(tier)&&tier>=1?tier:null,
    items:new Map(rows.recordset.map(r=>[r.ItemID,{
      requiredRank:Number.isSafeInteger(Number(r.RequiredTierRank))&&Number(r.RequiredTierRank)>=1?Number(r.RequiredTierRank):null,
      unlimited:r.UnlimitedStock===true,stock:Number(r.StockQuantity??0),
    }])),
  };
}

/** Production view: only counted stock is offered and every item shows
 * whether this customer can buy it now. Settlement re-checks all of it. */
async function productionCatalog(db:ConnectionPool,member:{tenantId:string;legacyClientId:number|null;linkStatus:string},catalog:CutClubCatalog,v2=false,box=false):Promise<CutClubCatalog>{
  const counted=(r:{unlimited:boolean;stock:number}|undefined)=>!!r&&!r.unlimited&&Number.isSafeInteger(r.stock)&&r.stock>0;
  const linked=member.linkStatus==='ACTIVE'&&!!member.legacyClientId;
  const ready=await readProductionReadiness(db,member.tenantId,linked?member.legacyClientId!:0,v2);
  const balance=catalog.balance;
  if(!linked||balance===null||(v2&&ready.gems===null)){
    // Not linked to a cashier customer yet: show counted stock, offer no purchase.
    const boxes=box?await readProductionBoxes(db,member.tenantId,balance,null,false):undefined;
    return {...catalog,items:catalog.items.map(i=>({...i,stockState:counted(ready.items.get(i.id))?'available' as const:'out_of_stock' as const})),
      ...(boxes?{boxes}:{})};
  }
  const gems=ready.gems??0;
  const boxes=box?await readProductionBoxes(db,member.tenantId,balance,ready.tierRank,true):undefined;
  return {balance,purchaseEnabled:true,...(v2?{gemBalance:gems}:{}),...(boxes?{boxes}:{}),items:catalog.items.map(item=>{
    const r=ready.items.get(item.id);
    const inStock=counted(r);
    const tierOk=ready.tierRank!==null&&!!r&&r.requiredRank!==null&&ready.tierRank>=r.requiredRank;
    const priceGems=item.priceGems??0;
    const priced=item.priceCoins>0||priceGems>0;
    return {...item,stockState:inStock?'available':'out_of_stock',
      ...(v2?{canAffordGems:gems>=priceGems}:{}),
      purchaseAvailable:inStock&&tierOk&&item.serviceMappingReady&&priced&&balance>=item.priceCoins&&gems>=priceGems};
  })};
}

/** Mystery boxes with their in-stock prizes and chances. Read-only; the purchase re-checks everything under locks. */
export async function readProductionBoxes(db:ConnectionPool,tenant:string,balance:number|null,tierRank:number|null,canBuy:boolean):Promise<CutClubBox[]>{
  const boxes=await db.request().query<{ItemID:number;NameAr:string|null;NameEn:string|null;DescriptionAr:string|null;
    PriceCoins:number;StockQuantity:number|null;ExpiresAfterDays:number|null;RequiredTierRank:number|null}>(`
    SELECT TOP(6) s.ItemID,s.NameAr,s.NameEn,s.DescriptionAr,s.PriceCoins,s.StockQuantity,s.ExpiresAfterDays,
      CASE WHEN s.MinTierID IS NULL THEN 1 ELSE t.SortOrder END AS RequiredTierRank
    FROM dbo.TblLoyaltyStoreItem s
    LEFT JOIN dbo.TblLoyaltyTier t ON t.TierID=s.MinTierID AND t.IsActive=1
    WHERE s.SalonID IS NULL AND s.IsActive=1 AND s.ItemType='MYSTERY_BOX'
      AND s.PriceCoins>0 AND s.PriceGems=0 AND s.UnlimitedStock=0
    ORDER BY s.SortOrder,s.ItemID
  `);
  if(boxes.recordset.length===0)return [];
  const prizes=await db.request().input('tenant',sql.UniqueIdentifier,tenant).query<{BoxItemID:number;RewardID:number;
    ProbabilityWeight:number;NameAr:string|null;ItemType:string;Value:number|null}>(`
    SELECT r.BoxItemID,r.RewardID,r.ProbabilityWeight,p.NameAr,p.ItemType,p.Value
    FROM dbo.TblMysteryBoxReward r
    JOIN dbo.TblLoyaltyStoreItem p ON p.ItemID=r.RewardItemID
    JOIN dbo.TblPro svc ON svc.ProID=p.ServiceID AND svc.TenantId=@tenant AND svc.isDeleted=0 AND svc.ProType=N'serv'
    WHERE r.IsActive=1 AND r.RewardType=N'STORE_ITEM' AND r.SalonID IS NULL AND p.ItemID<>r.BoxItemID
      AND p.SalonID IS NULL AND p.IsActive=1 AND p.UnlimitedStock=0 AND p.StockQuantity>0
      AND (p.ItemType='FREE_SERVICE' OR (p.ItemType='DISCOUNT_PERCENT' AND p.Value BETWEEN 1 AND 99 AND p.Value=FLOOR(p.Value)))
    ORDER BY r.BoxItemID,r.RewardID
  `);
  return boxes.recordset.flatMap(b=>{
    const price=safeCoins(b.PriceCoins);
    if(price===null||price<=0)return [];
    const own=prizes.recordset.filter(p=>p.BoxItemID===b.ItemID);
    const valid=own.length<=MAX_BOX_PRIZES&&own.every(p=>Number.isSafeInteger(p.ProbabilityWeight)&&p.ProbabilityWeight>=1&&p.ProbabilityWeight<=MAX_PRIZE_WEIGHT);
    const list=valid?own.map(p=>({weight:p.ProbabilityWeight,nameAr:String(p.NameAr||'جايزة CUT CLUB').slice(0,100),
      kind:p.ItemType==='DISCOUNT_PERCENT'?'DISCOUNT_PERCENT' as const:'FREE_SERVICE' as const,
      discountPercent:p.ItemType==='DISCOUNT_PERCENT'?discountPercentOf(Number(p.Value)):null})):[];
    const chances=chancesOf(list);
    const inStock=Number(b.StockQuantity)>0&&list.length>0;
    const tierOk=tierRank!==null&&Number.isSafeInteger(Number(b.RequiredTierRank))&&tierRank>=Number(b.RequiredTierRank);
    return [{
      id:b.ItemID,nameAr:String(b.NameAr||'صندوق مفاجأة').slice(0,100),nameEn:String(b.NameEn||'Mystery box').slice(0,100),
      description:(b.DescriptionAr||'').trim().slice(0,350),priceCoins:price,
      stockState:inStock?'available' as const:'out_of_stock' as const,
      expiresAfterDays:Number.isSafeInteger(b.ExpiresAfterDays)&&Number(b.ExpiresAfterDays)>0?Number(b.ExpiresAfterDays):null,
      canAfford:balance===null?null:balance>=price,
      purchaseAvailable:canBuy&&inStock&&tierOk&&balance!==null&&balance>=price,
      prizes:list.map((p,i)=>({nameAr:p.nameAr,kind:p.kind,discountPercent:p.discountPercent,chancePercent:chances[i]})),
    }];
  });
}

export async function loadMemberRewardCatalog(token:unknown):Promise<CutClubCatalog|null>{
  const db=await getPool();
  const production=productionRewardCatalogEnabled();
  // Rewards v2 is decided once per request, so the catalog and its readiness agree. Without the
  // migration 050 columns the store keeps showing today's catalog instead of failing.
  let v2=production&&rewardPricingV2Enabled();
  let box=false;
  if(v2){
    const scope=productionRewardPurchaseScope(cutClubTenant());
    v2=!!scope&&await productionRewardPoolReady(db,scope.db,true).catch(()=>false);
    // Boxes appear only when their table is ready too (DRVO migration 051); otherwise the store is unchanged.
    box=v2&&!!scope&&mysteryBoxEnabled()&&await productionRewardPoolReady(db,scope.db,true,true).catch(()=>false);
  }
  const snapshot=await readOnlySnapshot(db,token,production,v2);
  if(!snapshot)return null;
  const {member,catalog}=snapshot;
  if(production){
    const scope=productionRewardPurchaseScope(cutClubTenant());
    if(!scope||member.tenantId.toLowerCase()!==scope.tenant)return catalog;
    // Offer nothing unless the purchase itself would be admitted on this database.
    try{
      if(!await productionRewardPoolReady(db,scope.db,v2))return catalog;
      return await productionCatalog(db,member,catalog,v2,box);
    }catch{return catalog;}
  }
  if(!stageRewardCatalogEnabled()||member.linkStatus!=='ACTIVE'||
    !member.legacyClientId||!member.accountId)return catalog;
  const scope=approvedStageRewardScope();
  if(!scope||member.tenantId.toLowerCase()!==scope.tenant||!isCutClubCashierBranchApproved({
    trustedTenantId:scope.tenant,trustedBranchId:scope.branchId,
    allowlistJson:process.env.CUT_CLUB_STAGING_APPROVED_BRANCHES_JSON||'',
  }))return catalog;
  const owner={tenantId:scope.tenant,customerId:member.legacyClientId,branchId:scope.branchId,accountId:member.accountId};
  // The first read transaction has already committed. The staging adapter
  // acquires its existing owner lock BEFORE the fresh catalog/session reads.
  // No nested transaction or independent pool request holds conflicting locks.
  try{
    const projected=await readStageRewardProjection(db,owner,token,async(tx,eligible)=>{
      if(!stageRewardCatalogEnabled()||!await verifyStageRewardOwnerBranch(db,owner,tx))return null;
      const fresh=await readCatalogSnapshot(tx,token);
      if(!fresh||fresh.member.linkStatus!=='ACTIVE'||fresh.member.tenantId.toLowerCase()!==owner.tenantId||
        fresh.member.accountId.toLowerCase()!==owner.accountId.toLowerCase()||
        fresh.member.legacyClientId!==owner.customerId||fresh.catalog.balance===null||
        fresh.catalog.balance!==eligible.balance)return null;
      return {balance:eligible.balance,purchaseEnabled:true,items:fresh.catalog.items.map(item=>({...item,
        purchaseAvailable:eligible.eligibleItems.some(ready=>ready.id===item.id&&ready.priceCoins===item.priceCoins)&&
          item.serviceMappingReady&&item.stockState==='available'&&item.priceCoins>0&&eligible.balance>=item.priceCoins,
      }))} satisfies CutClubCatalog;
    });
    if(projected&&stageRewardCatalogEnabled())return projected;
  }catch{/* Staging readiness failure never unlocks checkout. */}
  // Revalidate rather than return a snapshot from before a failed authorization.
  return (await readOnlySnapshot(db,token))?.catalog??null;
}
