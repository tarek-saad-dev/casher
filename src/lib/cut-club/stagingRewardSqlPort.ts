/**
 * CUT CLUB V2 — SQL Server transaction adapter for future secure reward writes.
 *
 * NOT attached to a public route and NEVER constructs a pool on import.
 * Transaction, row locks and idempotency live in SQL Server (not local JS).
 * Expects manually reviewed CutClubRewardCommand staging migration first.
 * Tenant->legacy client/salon authority MUST be established by caller.
 */
import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import sql from "mssql";
import type {
  MemberBalanceForPurchase, RewardItemForPurchase,
  RewardOwner, RewardPurchasePort, RewardPurchaseTransaction,
  StoredPurchaseCommand, PurchaseReceipt,
} from "./stagingRewardSettlement";
import { rewardPricingV2Enabled, discountPercentOf } from "./rewardPricingV2";
import { mysteryBoxEnabled, MAX_BOX_PRIZES, type BoxPrize } from "./mysteryBox";

export const STAGE_REWARD_DB='last132_agent';
export const STAGE_REWARD_LOGIN='drvo_agent';
/** Both pool preflight and in-transaction guard are mandatory; enabling an env
 * flag or accidentally connecting to last132 can NEVER unlock money writes. */
export async function stageRewardPoolReady(pool:sql.ConnectionPool):Promise<boolean>{
  const r=await pool.request().query<{DbName:string;LoginName:string;HasCommand:number}>(`
    SELECT DB_NAME() AS DbName,SUSER_SNAME() AS LoginName,
      CASE WHEN OBJECT_ID(N'dbo.CutClubRewardCommand',N'U') IS NOT NULL THEN 1 ELSE 0 END AS HasCommand
  `);
  return r.recordset.length===1 && r.recordset[0].DbName===STAGE_REWARD_DB
    && r.recordset[0].LoginName===STAGE_REWARD_LOGIN
    && r.recordset[0].HasCommand===1;
}
/** Reuse the exact locked session/tenant/phone authorization for recovery reads. */
async function authorizeStageRewardSession(transaction:sql.Transaction,owner:Pick<RewardOwner,'tenantId'|'customerId'>,token:unknown,expectedAccountId?:string):Promise<boolean>{
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return false;
  // Same digest contract as memberOtp.digestToken. Never persist raw tokens.
  const digest=createHash('sha256').update('cutclub-member-session-v1:').update(token).digest('hex');
  const r=await new sql.Request(transaction)
    .input('digest',sql.Char(64),digest)
    .input('tenant',sql.UniqueIdentifier,owner.tenantId)
    .input('clientId',sql.Int,owner.customerId)
    .query<{AccountID:string}>(`
      SELECT TOP(2) a.AccountID
      FROM dbo.CutClubCustomerSession s WITH (HOLDLOCK)
      JOIN dbo.CutClubMemberAccount a WITH (HOLDLOCK)
        ON a.AccountID=s.AccountID AND a.TenantId=s.TenantId
      JOIN dbo.Tenant t WITH (HOLDLOCK) ON t.TenantId=a.TenantId
      JOIN dbo.TblClient c WITH (HOLDLOCK)
        ON c.ClientID=a.LegacyClientID AND c.TenantId=a.TenantId
      CROSS APPLY (SELECT REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
        LTRIM(RTRIM(c.Mobile)), ' ', ''), '-', ''), '+', ''), '(', ''), ')', '') AS MobileClean) cleaned
      WHERE s.TokenDigest=@digest AND s.TenantId=@tenant
        AND s.RevokedAtUtc IS NULL AND s.ExpiresAtUtc>SYSUTCDATETIME()
        AND a.LinkStatus='ACTIVE' AND a.AccessStatus='ENABLED'
        AND a.LegacyClientID=@clientId
        AND t.Code='CASHER_BOOT' AND t.Status=N'active'
        AND a.PhoneNormalized=CASE
          WHEN LEN(cleaned.MobileClean)=11 AND cleaned.MobileClean LIKE '01[0125]%'
            THEN '2'+cleaned.MobileClean
          WHEN LEN(cleaned.MobileClean)=14 AND cleaned.MobileClean LIKE '00201[0125]%'
            THEN SUBSTRING(cleaned.MobileClean,3,12)
          ELSE cleaned.MobileClean END
    `);
  return r.recordset.length===1 && (expectedAccountId===undefined ||
    String(r.recordset[0].AccountID).toLowerCase()===expectedAccountId.toLowerCase());

}

export type RecentStageRewardPurchase=Readonly<{
  itemId:number;inventoryId:number;coinsCharged:number;balanceAfter:number;createdAtUtc:string;
}>;

/** Read existing committed receipts only. No voucher code, session digest, key
 * or customer identifier is returned. No new schema or financial writes.
 * Not proof that a missing receipt means an interrupted request failed.
 */
export async function readRecentStageRewardPurchases(
  pool:sql.ConnectionPool,owner:Pick<RewardOwner,'tenantId'|'customerId'>,token:unknown,requestKey?:string,accountId?:string,
):Promise<RecentStageRewardPurchase[]|null>{
  if(process.env.CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED!=='true')return null;
  if(requestKey!==undefined&&!/^[A-Za-z0-9_-]{20,64}$/.test(requestKey))return null;
  if(accountId!==undefined&&!intentUuid(accountId))return null;
  const transaction=new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
    const context=await new sql.Request(transaction).query<{DbName:string;LoginName:string;HasCommand:number}>(`
      SELECT DB_NAME() AS DbName,SUSER_SNAME() AS LoginName,
        CASE WHEN OBJECT_ID(N'dbo.CutClubRewardCommand',N'U') IS NOT NULL THEN 1 ELSE 0 END AS HasCommand
    `);
    const stamp=context.recordset[0];
    if(context.recordset.length!==1||stamp.DbName!==STAGE_REWARD_DB||
       stamp.LoginName!==STAGE_REWARD_LOGIN||stamp.HasCommand!==1||
       !await authorizeStageRewardSession(transaction,owner,token,accountId)){
      await transaction.rollback();return null;
    }
    const found=await new sql.Request(transaction)
      .input('tenant',sql.UniqueIdentifier,owner.tenantId)
      .input('clientId',sql.Int,owner.customerId)
      .input('requestKey',sql.VarChar(64),requestKey??null)
      .input('account',sql.UniqueIdentifier,accountId??null)
      .input('limit',sql.Int,requestKey===undefined?20:2)
      .query<{ItemId:number;InventoryId:number;CoinsCharged:number;BalanceAfter:number;CreatedAtUtc:Date}>(`
        SELECT TOP(@limit) r.ItemId,r.InventoryId,r.CoinsCharged,r.BalanceAfter,r.CreatedAtUtc
        FROM dbo.CutClubRewardCommand r WITH (HOLDLOCK)
        WHERE r.TenantId=@tenant AND r.CustomerId=@clientId
          AND (@requestKey IS NULL OR r.IdempotencyKey=@requestKey)
          AND (@account IS NULL OR r.PurchaseAccountId=@account)
        ORDER BY r.CreatedAtUtc DESC,r.IdempotencyKey DESC
      `);
    if(!await authorizeStageRewardSession(transaction,owner,token,accountId)){
      await transaction.rollback();return null;
    }
    // A key must identify exactly one committed receipt across this owner's branches.
    // Ambiguity is not a successful recovery and must not authorize a new debit.
    if(requestKey!==undefined&&found.recordset.length>1)throw Error('CUT_REWARD_AMBIGUOUS_KEY');
    const receipts=found.recordset.map(r=>({
      itemId:r.ItemId,inventoryId:r.InventoryId,coinsCharged:Number(r.CoinsCharged),
      balanceAfter:Number(r.BalanceAfter),createdAtUtc:r.CreatedAtUtc.toISOString(),
    }));
    await transaction.commit();
    return receipts;
  }catch(e){await transaction.rollback().catch(()=>{});throw e;}
}


/** Server-only intent preparation/read. No balance, stock, voucher or ledger writes.
 * Owner and branch must come from verified server identity/config, never browser IDs.
 * A missing or expired receipt is not proof of failure. Pending intent cannot be
 * overwritten; explicit settlement/acknowledgement integration is a separate gate.
 */
export type StageRewardIntentOwner=RewardOwner & Readonly<{accountId:string}>;
export type StageRewardIntent=Readonly<{
  requestKey:string; itemId:number; expectedCoins:number;
  consentExpiresAtUtc:string; status:'PENDING'|'EXPIRED_UNCONFIRMED'|'COMMITTED';
}>;
const intentUuid=(v:string)=>/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
export type StageRewardIntentOperation =
  | {kind:'read'}
  | {kind:'prepare';consent:Readonly<{itemId:number;expectedCoins:number}>}
  | {kind:'cancel'|'acknowledge';requestKey:string};
export type StageRewardIntentResult=StageRewardIntent|Readonly<{status:'NONE'|'CANCELLED'|'ACKNOWLEDGED'}>;
export async function readOrPrepareStageRewardIntent(
  pool:sql.ConnectionPool,owner:StageRewardIntentOwner,token:unknown,
  consent?:Readonly<{itemId:number;expectedCoins:number}>,
):Promise<StageRewardIntent|null>{
  const result=await manageStageRewardIntent(pool,owner,token,consent?{kind:'prepare',consent}:{kind:'read'});
  return result&&'requestKey' in result?result:null;
}
async function findLockedPublishedItem(transaction:sql.Transaction,owner:RewardOwner,itemId:number): Promise<(RewardItemForPurchase & {stockQuantity:number}) | null> {
            // Only service entitlements owner-approved for CUT Salon. No
            // production ServiceID seeding, hidden branch mapping or guessing.
            const r=await new sql.Request(transaction)
              .input('itemId',sql.Int,itemId)
              .input('tenantId',sql.UniqueIdentifier,owner.tenantId)
              .query(`
                SELECT TOP (2) si.ItemID,si.PriceCoins,si.IsActive,
                  si.UnlimitedStock,si.StockQuantity,si.ExpiresAfterDays,
                  CASE WHEN si.MinTierID IS NULL THEN 1 ELSE requiredTier.SortOrder END AS RequiredTierRank
                FROM dbo.TblLoyaltyStoreItem si WITH (UPDLOCK,HOLDLOCK)
                INNER JOIN dbo.TblPro p ON p.ProID=si.ServiceID
                  AND p.TenantId=@tenantId AND p.isDeleted=0 AND p.ProType=N'serv'
                LEFT JOIN dbo.TblLoyaltyTier requiredTier
                  ON requiredTier.TierID=si.MinTierID AND requiredTier.IsActive=1
                WHERE si.ItemID=@itemId AND si.ItemID IN (15,16,17,18)
                  AND si.SalonID IS NULL AND si.IsActive=1
                  AND si.ItemType='FREE_SERVICE'
                  AND si.ServiceID=(CASE si.ItemID
                    WHEN 15 THEN 39 WHEN 16 THEN 22
                    WHEN 17 THEN 11 WHEN 18 THEN 9 END)
              `);
            if(r.recordset.length!==1)return null;
            const x=r.recordset[0];
            if(x.RequiredTierRank===null||x.RequiredTierRank===undefined)return null;
            return {itemId:x.ItemID,priceCoins:Number(x.PriceCoins),
              isActive:x.IsActive===true,requiresTierRank:Number(x.RequiredTierRank),
              unlimitedStock:x.UnlimitedStock===true,expiresAfterDays:x.ExpiresAfterDays,stockQuantity:Number(x.StockQuantity??0)};
          }

/** Production: any active tenant-wide free-service reward whose own ServiceID
 * is an active service of this tenant. No hard-coded catalog.
 * Rewards v2 adds a percentage discount on one service (whole 1..99) and a gems price. */
async function findLockedProductionItem(transaction:sql.Transaction,owner:RewardOwner,itemId:number,pricingV2=false): Promise<(RewardItemForPurchase & {stockQuantity:number}) | null> {
  const r=await new sql.Request(transaction)
    .input('itemId',sql.Int,itemId)
    .input('tenantId',sql.UniqueIdentifier,owner.tenantId)
    .query(pricingV2?`
      SELECT TOP (2) si.ItemID,si.PriceCoins,si.PriceGems,si.IsActive,si.UnlimitedStock,si.StockQuantity,si.ExpiresAfterDays,
        CASE WHEN si.MinTierID IS NULL THEN 1 ELSE requiredTier.SortOrder END AS RequiredTierRank
      FROM dbo.TblLoyaltyStoreItem si WITH (UPDLOCK,HOLDLOCK)
      INNER JOIN dbo.TblPro p ON p.ProID=si.ServiceID
        AND p.TenantId=@tenantId AND p.isDeleted=0 AND p.ProType=N'serv'
      LEFT JOIN dbo.TblLoyaltyTier requiredTier ON requiredTier.TierID=si.MinTierID AND requiredTier.IsActive=1
      WHERE si.ItemID=@itemId AND si.SalonID IS NULL AND si.IsActive=1
        AND (si.ItemType='FREE_SERVICE' OR (si.ItemType='DISCOUNT_PERCENT'
          AND si.Value BETWEEN 1 AND 99 AND si.Value=FLOOR(si.Value)))
        AND (si.PriceCoins>0 OR si.PriceGems>0)
    `:`
      SELECT TOP (2) si.ItemID,si.PriceCoins,si.IsActive,si.UnlimitedStock,si.StockQuantity,si.ExpiresAfterDays,
        CASE WHEN si.MinTierID IS NULL THEN 1 ELSE requiredTier.SortOrder END AS RequiredTierRank
      FROM dbo.TblLoyaltyStoreItem si WITH (UPDLOCK,HOLDLOCK)
      INNER JOIN dbo.TblPro p ON p.ProID=si.ServiceID
        AND p.TenantId=@tenantId AND p.isDeleted=0 AND p.ProType=N'serv'
      LEFT JOIN dbo.TblLoyaltyTier requiredTier ON requiredTier.TierID=si.MinTierID AND requiredTier.IsActive=1
      WHERE si.ItemID=@itemId AND si.SalonID IS NULL AND si.IsActive=1 AND si.ItemType='FREE_SERVICE'
    `);
  if(r.recordset.length!==1)return null;
  const x=r.recordset[0];
  if(x.RequiredTierRank===null||x.RequiredTierRank===undefined)return null;
  const priceGems=pricingV2?Number(x.PriceGems):0;
  if(!Number.isSafeInteger(priceGems)||priceGems<0)return null;
  return {itemId:x.ItemID,priceCoins:Number(x.PriceCoins),isActive:x.IsActive===true,requiresTierRank:Number(x.RequiredTierRank),
    unlimitedStock:x.UnlimitedStock===true,expiresAfterDays:x.ExpiresAfterDays,stockQuantity:Number(x.StockQuantity??0),priceGems};
}

/** Rewards v2: gems earned (applied referral claims) and gems spent on rewards (receipts),
 * read with range locks on the spend transaction. The caller holds the owner spend lock.
 * A voucher the salon cancels gives its gems back; a used or expired one does not. */
export async function readLockedMemberGems(transaction:sql.Transaction,owner:Pick<RewardOwner,'tenantId'|'customerId'>):Promise<{earned:number;spent:number}|null>{
  const r=await new sql.Request(transaction)
    .input('tenant',sql.UniqueIdentifier,owner.tenantId)
    .input('client',sql.Int,owner.customerId)
    .query<{Earned:number|string;Spent:number|string}>(`
      SELECT
        (SELECT COUNT_BIG(*) FROM dbo.TblReferralVisitClaim x WITH (HOLDLOCK)
          WHERE x.TenantId=@tenant AND x.ReferrerClientID=@client AND x.Status=N'APPLIED') AS Earned,
        (SELECT ISNULL(SUM(CAST(c.GemsCharged AS BIGINT)),0) FROM dbo.CutClubRewardCommand c WITH (HOLDLOCK)
          JOIN dbo.TblClientInventory i WITH (HOLDLOCK) ON i.InventoryID=c.InventoryId
          WHERE c.TenantId=@tenant AND c.CustomerId=@client AND i.Status<>N'CANCELLED') AS Spent
    `);
  if(r.recordset.length!==1)return null;
  const earned=Number(r.recordset[0].Earned),spent=Number(r.recordset[0].Spent);
  return Number.isSafeInteger(earned)&&Number.isSafeInteger(spent)&&earned>=0&&spent>=0?{earned,spent}:null;
}

/** Mystery box (production, box flag on): an active tenant-wide box paid in coins only, from counted stock. */
async function findLockedProductionBox(transaction:sql.Transaction,owner:RewardOwner,itemId:number):Promise<(RewardItemForPurchase & {stockQuantity:number})|null>{
  const r=await new sql.Request(transaction).input('itemId',sql.Int,itemId).query(`
    SELECT TOP (2) si.ItemID,si.PriceCoins,si.PriceGems,si.IsActive,si.UnlimitedStock,si.StockQuantity,si.ExpiresAfterDays,
      CASE WHEN si.MinTierID IS NULL THEN 1 ELSE requiredTier.SortOrder END AS RequiredTierRank
    FROM dbo.TblLoyaltyStoreItem si WITH (UPDLOCK,HOLDLOCK)
    LEFT JOIN dbo.TblLoyaltyTier requiredTier ON requiredTier.TierID=si.MinTierID AND requiredTier.IsActive=1
    WHERE si.ItemID=@itemId AND si.SalonID IS NULL AND si.IsActive=1 AND si.ItemType='MYSTERY_BOX'
      AND si.PriceCoins>0 AND si.PriceGems=0 AND si.UnlimitedStock=0
  `);
  if(r.recordset.length!==1)return null;
  const x=r.recordset[0];
  if(x.RequiredTierRank===null||x.RequiredTierRank===undefined)return null;
  return {itemId:x.ItemID,priceCoins:Number(x.PriceCoins),isActive:x.IsActive===true,requiresTierRank:Number(x.RequiredTierRank),
    unlimitedStock:false,expiresAfterDays:x.ExpiresAfterDays,stockQuantity:Number(x.StockQuantity??0),priceGems:0,isMysteryBox:true};
}

/** Mystery box prizes that can be drawn right now, locked for the purchase transaction: an active
 * STORE_ITEM prize row whose reward is an active free service or whole % discount on an active
 * service of this tenant, with counted stock above zero. Prize rows of other types are never drawn online. */
export async function lockProductionBoxPrizes(transaction:sql.Transaction,owner:Pick<RewardOwner,'tenantId'>,boxItemId:number):Promise<BoxPrize[]|null>{
  const r=await new sql.Request(transaction)
    .input('box',sql.Int,boxItemId)
    .input('tenant',sql.UniqueIdentifier,owner.tenantId)
    .input('limit',sql.Int,MAX_BOX_PRIZES+1)
    .query<{RewardID:number;RewardItemID:number;ProbabilityWeight:number;ExpiresAfterDays:number|null;NameAr:string|null;ItemType:string;Value:number|null}>(`
      SELECT TOP (@limit) r.RewardID,r.RewardItemID,r.ProbabilityWeight,p.ExpiresAfterDays,p.NameAr,p.ItemType,p.Value
      FROM dbo.TblMysteryBoxReward r WITH (UPDLOCK,HOLDLOCK)
      JOIN dbo.TblLoyaltyStoreItem p WITH (UPDLOCK,HOLDLOCK) ON p.ItemID=r.RewardItemID
      JOIN dbo.TblPro s ON s.ProID=p.ServiceID AND s.TenantId=@tenant AND s.isDeleted=0 AND s.ProType=N'serv'
      WHERE r.BoxItemID=@box AND r.IsActive=1 AND r.RewardType=N'STORE_ITEM' AND r.SalonID IS NULL
        AND p.ItemID<>@box AND p.SalonID IS NULL AND p.IsActive=1 AND p.UnlimitedStock=0 AND p.StockQuantity>0
        AND (p.ItemType='FREE_SERVICE' OR (p.ItemType='DISCOUNT_PERCENT' AND p.Value BETWEEN 1 AND 99 AND p.Value=FLOOR(p.Value)))
      ORDER BY r.RewardID
    `);
  if(r.recordset.length>MAX_BOX_PRIZES)return null;
  const prizes:BoxPrize[]=[];
  for(const x of r.recordset){
    const kind=x.ItemType==='DISCOUNT_PERCENT'?'DISCOUNT_PERCENT' as const:'FREE_SERVICE' as const;
    const discountPercent=kind==='DISCOUNT_PERCENT'?discountPercentOf(Number(x.Value)):null;
    if(kind==='DISCOUNT_PERCENT'&&discountPercent===null)return null;
    prizes.push({rewardId:x.RewardID,prizeItemId:x.RewardItemID,weight:Number(x.ProbabilityWeight),
      expiresAfterDays:Number.isSafeInteger(x.ExpiresAfterDays)&&Number(x.ExpiresAfterDays)>0?Number(x.ExpiresAfterDays):null,
      nameAr:String(x.NameAr||'جايزة CUT CLUB').slice(0,100),kind,discountPercent});
  }
  return prizes;
}

async function findLockedMemberBalance(transaction:sql.Transaction,owner:RewardOwner): Promise<MemberBalanceForPurchase | null> {
            const r=await new sql.Request(transaction)
              .input('tenantId',sql.UniqueIdentifier,owner.tenantId)
              .input('clientId',sql.Int,owner.customerId)
              .query(`
                SELECT TOP (2) l.ClientLoyaltyID,l.PointsBalance,
                  tier.SortOrder AS TierRank
                FROM dbo.TblClient c WITH (UPDLOCK,HOLDLOCK)
                JOIN dbo.TblClientLoyalty l WITH (UPDLOCK,HOLDLOCK)
                  ON l.ClientID=c.ClientID AND l.IsActive=1
                JOIN dbo.TblLoyaltyTier tier ON tier.TierID=l.TierID AND tier.IsActive=1
                WHERE c.ClientID=@clientId AND c.TenantId=@tenantId
              `);
            if(r.recordset.length!==1)return null;
            const x=r.recordset[0];
            return {clientLoyaltyId:x.ClientLoyaltyID,
              balanceCoins:Number(x.PointsBalance),tierRank:Number(x.TierRank)};
          }

/** Read-only pilot eligibility, never reserves inventory or writes Coins.
 * Full schema and actual staging identity are mandatory even if flags are on.
 * A committed intent must remain recoverable when balance/stock are exhausted.
 */
type StageRewardEligibility={balance:number;eligibleItems:{id:number;priceCoins:number}[]};
export async function readStageRewardEligibility(pool:sql.ConnectionPool,owner:StageRewardIntentOwner,token:unknown):Promise<StageRewardEligibility|null>{
  return readStageRewardProjection(pool,owner,token,async(_tx,eligible)=>eligible);
}
/** Project read-only data while the existing staging owner lock is held. */
export async function readStageRewardProjection<T>(
  pool:sql.ConnectionPool,owner:StageRewardIntentOwner,token:unknown,
  project:(tx:sql.Transaction,eligible:StageRewardEligibility)=>Promise<T|null>,
):Promise<T|null>{
  if(process.env.CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED!=='true'||
     process.env.CUT_CLUB_STAGING_REWARD_INTENT_ENABLED!=='true'||
     process.env.CUT_CLUB_STAGING_CLAIM_WRITE_ENABLED!=='true'||
     process.env.POS_SALE_IDEMPOTENCY_ENABLED!=='true'||
     !intentUuid(owner.accountId)||!intentUuid(owner.tenantId))return null;
  const tx=new sql.Transaction(pool);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
    const stamp=await new sql.Request(tx).query<{DbName:string;LoginName:string;Ready:number}>(`
      SELECT DB_NAME() DbName,SUSER_SNAME() LoginName,
        CASE WHEN OBJECT_ID(N'dbo.CutClubRewardCommand',N'U') IS NOT NULL
          AND COL_LENGTH(N'dbo.CutClubRewardCommand',N'PurchaseAccountId') IS NOT NULL
          AND OBJECT_ID(N'dbo.CutClubRewardIntent',N'U') IS NOT NULL
          AND OBJECT_ID(N'dbo.CutClubVoucherInvoiceClaim',N'U') IS NOT NULL
          AND COL_LENGTH(N'dbo.CutClubMemberAccount',N'AccessStatus') IS NOT NULL
        THEN 1 ELSE 0 END Ready
    `);
    const s=stamp.recordset[0];
    if(stamp.recordset.length!==1||s.DbName!==STAGE_REWARD_DB||s.LoginName!==STAGE_REWARD_LOGIN||s.Ready!==1){
      await tx.rollback();return null;
    }
    // Same transaction-owned member lock as prepare and spend. Avoid competing
    // read/write lock order for the same member; no durable lock or mutation.
    const lock=await new sql.Request(tx).input('resource',sql.NVarChar(180),
      `CUTCLUB:SPEND:${owner.tenantId.toLowerCase()}:${owner.customerId}`).query<{LockResult:number}>(`
      DECLARE @result INT;
      EXEC @result=sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=3000;
      SELECT @result LockResult;
    `);
    if(lock.recordset.length!==1||Number(lock.recordset[0].LockResult)<0||!await authorizeStageRewardSession(tx,owner,token,owner.accountId)){await tx.rollback();return null;}
    const member=await findLockedMemberBalance(tx,owner);
    if(!member||!Number.isFinite(member.balanceCoins)||member.balanceCoins<0||
       !Number.isSafeInteger(member.tierRank)||member.tierRank<1){await tx.rollback();return null;}
    const eligibleItems:{id:number;priceCoins:number}[]=[];
    for(const id of [15,16,17,18]){
      const item=await findLockedPublishedItem(tx,owner,id);
      if(item&&item.isActive&&Number.isFinite(item.priceCoins)&&item.priceCoins>0&&
         Number(item.priceCoins.toFixed(2))===item.priceCoins&&member.balanceCoins>=item.priceCoins&&
         Number.isSafeInteger(item.requiresTierRank)&&item.requiresTierRank>=1&&member.tierRank>=item.requiresTierRank&&
         (item.unlimitedStock||item.stockQuantity>0))eligibleItems.push({id,priceCoins:item.priceCoins});
    }
    const projected=await project(tx,{balance:member.balanceCoins,eligibleItems});
    if(projected===null||!await authorizeStageRewardSession(tx,owner,token,owner.accountId)){await tx.rollback();return null;}
    await tx.commit();return projected;
  }catch(error){await tx.rollback().catch(()=>{});throw error;}
}

export async function manageStageRewardIntent(
  pool:sql.ConnectionPool,owner:StageRewardIntentOwner,token:unknown,operation:StageRewardIntentOperation,
):Promise<StageRewardIntentResult|null>{
  const consent=operation.kind==='prepare'?operation.consent:undefined;
  if((operation.kind==='cancel'||operation.kind==='acknowledge')&&!/^[A-Za-z0-9_-]{20,64}$/.test(operation.requestKey))return null;
  if(process.env.CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED!=='true'||
     process.env.CUT_CLUB_STAGING_REWARD_INTENT_ENABLED!=='true'||
     !intentUuid(owner.accountId)||!intentUuid(owner.tenantId)||
     !Number.isSafeInteger(owner.customerId)||owner.customerId<1||
     !Number.isSafeInteger(owner.branchId)||owner.branchId<1)return null;
  if(consent&&(![15,16,17,18].includes(consent.itemId)||!Number.isFinite(consent.expectedCoins)||
      consent.expectedCoins<=0||consent.expectedCoins>Number.MAX_SAFE_INTEGER/100||
      Number(consent.expectedCoins.toFixed(2))!==consent.expectedCoins))return null;
  const tx=new sql.Transaction(pool);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
    const context=await new sql.Request(tx).query<{DbName:string;LoginName:string;HasSchema:number}>(`
      SELECT DB_NAME() DbName,SUSER_SNAME() LoginName,
        CASE WHEN OBJECT_ID(N'dbo.CutClubRewardCommand',N'U') IS NOT NULL
          AND OBJECT_ID(N'dbo.CutClubRewardIntent',N'U') IS NOT NULL THEN 1 ELSE 0 END HasSchema
    `);
    const stamp=context.recordset[0];
    if(context.recordset.length!==1||stamp.DbName!==STAGE_REWARD_DB||stamp.LoginName!==STAGE_REWARD_LOGIN||stamp.HasSchema!==1){
      await tx.rollback();return null;
    }
    // Same owner application lock as financial settlement; all writers serialize.
    const lock=await new sql.Request(tx)
      .input('resource',sql.NVarChar(180),`CUTCLUB:SPEND:${owner.tenantId.toLowerCase()}:${owner.customerId}`)
      .query<{LockResult:number}>(`
        DECLARE @result INT;
        EXEC @result=sp_getapplock @Resource=@resource,@LockMode='Exclusive',
          @LockOwner='Transaction',@LockTimeout=3000;
        SELECT @result LockResult;
      `);
    if(lock.recordset.length!==1||Number(lock.recordset[0].LockResult)<0||
       !await authorizeStageRewardSession(tx,owner,token,owner.accountId)){
      await tx.rollback();return null;
    }
    const scoped=()=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,owner.tenantId)
      .input('account',sql.UniqueIdentifier,owner.accountId).input('customer',sql.Int,owner.customerId);
    const read=()=>scoped().query<{
      AccountId:string;CustomerId:number;BranchId:number;RequestKey:string;ItemId:number;
      ExpectedCoins:number;ConsentExpiresAtUtc:Date;Expired:number;Committed:number;Conflict:number;
    }>(`
      SELECT TOP(2) i.AccountId,i.CustomerId,i.BranchId,i.RequestKey,i.ItemId,i.ExpectedCoins,i.ConsentExpiresAtUtc,
        CASE WHEN i.ConsentExpiresAtUtc<=SYSUTCDATETIME() THEN 1 ELSE 0 END Expired,
        CASE WHEN c.IdempotencyKey IS NOT NULL AND c.ItemId=i.ItemId AND c.BranchId=i.BranchId
             AND c.CoinsCharged=i.ExpectedCoins AND c.PurchaseAccountId=i.AccountId THEN 1 ELSE 0 END Committed,
        CASE WHEN c.IdempotencyKey IS NOT NULL AND (c.ItemId<>i.ItemId OR c.BranchId<>i.BranchId
             OR c.CoinsCharged<>i.ExpectedCoins OR c.PurchaseAccountId IS NULL OR c.PurchaseAccountId<>i.AccountId) THEN 1 ELSE 0 END Conflict
      FROM dbo.CutClubRewardIntent i WITH(UPDLOCK,HOLDLOCK)
      LEFT JOIN dbo.CutClubRewardCommand c WITH(HOLDLOCK)
        ON c.TenantId=i.TenantId AND c.CustomerId=i.CustomerId AND c.IdempotencyKey=i.RequestKey
      WHERE i.TenantId=@tenant AND (i.AccountId=@account OR i.CustomerId=@customer)
    `);
    let rows=(await read()).recordset;
    if(rows.length===0&&consent){
      // Validate against the SAME locked catalog/balance source as settlement.
      // This is consent only; no stock or Coins reservation takes place.
      const item=await findLockedPublishedItem(tx,owner,consent.itemId);
      const balance=await findLockedMemberBalance(tx,owner);
      if(!item||!balance||!item.isActive||item.priceCoins!==consent.expectedCoins||
         !Number.isSafeInteger(item.requiresTierRank)||item.requiresTierRank<1||
         !Number.isSafeInteger(balance.tierRank)||balance.tierRank<item.requiresTierRank||
         !Number.isSafeInteger(balance.clientLoyaltyId)||balance.clientLoyaltyId<1||
         !Number.isFinite(balance.balanceCoins)||balance.balanceCoins<item.priceCoins||
         (!item.unlimitedStock&&(!Number.isSafeInteger(item.stockQuantity)||item.stockQuantity<1))){
        await tx.rollback();return null;
      }
      // Server-issued key, short explicit-consent window, never automatically executed.
      const now=await scoped().input('branch',sql.Int,owner.branchId)
        .input('key',sql.VarChar(64),randomUUID()).input('item',sql.Int,consent.itemId)
        .input('coins',sql.Decimal(18,2),consent.expectedCoins).query(`
          DECLARE @now DATETIME2=SYSUTCDATETIME();
          INSERT dbo.CutClubRewardIntent(TenantId,AccountId,CustomerId,BranchId,RequestKey,ItemId,
            ExpectedCoins,CreatedAtUtc,ConsentExpiresAtUtc)
          VALUES(@tenant,@account,@customer,@branch,@key,@item,@coins,@now,DATEADD(MINUTE,15,@now));
        `);
      if(now.rowsAffected[0]!==1)throw Error('CUT_REWARD_INTENT_INSERT_FAILED');
      rows=(await read()).recordset;
    }
    if(rows.length===0&&operation.kind==='read'){
      if(!await authorizeStageRewardSession(tx,owner,token,owner.accountId)){await tx.rollback();return null;}
      await tx.commit();return {status:'NONE'};
    }
    if(rows.length!==1){await tx.rollback();return null;}
    const row=rows[0];
    if(String(row.AccountId).toLowerCase()!==owner.accountId.toLowerCase()||row.CustomerId!==owner.customerId||
       row.BranchId!==owner.branchId||row.Conflict!==0||
       (consent&&(row.ItemId!==consent.itemId||Number(row.ExpectedCoins)!==consent.expectedCoins))||
       !await authorizeStageRewardSession(tx,owner,token,owner.accountId)){
      await tx.rollback();return null;
    }
    // Delete ONLY the one bounded transient intent, never a financial command or
    // receipt. The spend lock and mandatory intent check reject stale submits.
    if(operation.kind==='cancel'||operation.kind==='acknowledge'){
      if(row.RequestKey!==operation.requestKey||
         (operation.kind==='cancel'?row.Committed!==0:row.Committed!==1)){
        await tx.rollback();return null;
      }
      const released=await scoped().input('key',sql.VarChar(64),operation.requestKey)
        .input('branch',sql.Int,owner.branchId)
        .query(`
          DELETE FROM dbo.CutClubRewardIntent
          WHERE TenantId=@tenant AND AccountId=@account AND CustomerId=@customer
            AND BranchId=@branch AND RequestKey=@key;
        `);
      if(released.rowsAffected[0]!==1||!await authorizeStageRewardSession(tx,owner,token,owner.accountId)){
        await tx.rollback();return null;
      }
      await tx.commit();return {status:operation.kind==='cancel'?'CANCELLED':'ACKNOWLEDGED'};
    }
    const result:StageRewardIntent={
      requestKey:row.RequestKey,itemId:row.ItemId,expectedCoins:Number(row.ExpectedCoins),
      consentExpiresAtUtc:row.ConsentExpiresAtUtc.toISOString(),
      status:row.Committed===1?'COMMITTED':row.Expired===1?'EXPIRED_UNCONFIRMED':'PENDING',
    };
    await tx.commit();return result;
  }catch(error){await tx.rollback().catch(()=>{});throw error;}
}


/** Explicit reveal only: immutable original purchasing account + current active
 * linked owner, active unexpired inventory, exact matching committed command.
 * Legacy rows lacking original account are never inferred/backfilled.
 */
export async function revealStageRewardVoucher(
  pool:sql.ConnectionPool,owner:Pick<RewardOwner,'tenantId'|'customerId'>&{accountId:string},
  token:unknown,inventoryId:number,
):Promise<{inventoryId:number;voucherCode:string}|null>{
  if(process.env.CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED!=='true'||
     process.env.CUT_CLUB_STAGING_REWARD_INTENT_ENABLED!=='true'||
     !intentUuid(owner.accountId)||!intentUuid(owner.tenantId)||
     !Number.isSafeInteger(owner.customerId)||owner.customerId<1||
     !Number.isSafeInteger(inventoryId)||inventoryId<1||inventoryId>2147483647)return null;
  const tx=new sql.Transaction(pool);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
    const ctx=await new sql.Request(tx).query<{DbName:string;LoginName:string;Ready:number}>(`
      SELECT DB_NAME() DbName,SUSER_SNAME() LoginName,
        CASE WHEN COL_LENGTH(N'dbo.CutClubRewardCommand',N'PurchaseAccountId') IS NOT NULL THEN 1 ELSE 0 END Ready
    `);
    const stamp=ctx.recordset[0];
    if(ctx.recordset.length!==1||stamp.DbName!==STAGE_REWARD_DB||stamp.LoginName!==STAGE_REWARD_LOGIN||
       stamp.Ready!==1||!await authorizeStageRewardSession(tx,owner,token,owner.accountId)){
      await tx.rollback();return null;
    }
    const found=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,owner.tenantId)
      .input('customer',sql.Int,owner.customerId).input('account',sql.UniqueIdentifier,owner.accountId)
      .input('inventory',sql.Int,inventoryId).query<{InventoryId:number;VoucherCode:string}>(`
        SELECT TOP(2) c.InventoryId,c.VoucherCode
        FROM dbo.CutClubRewardCommand c WITH(HOLDLOCK)
        JOIN dbo.TblClientInventory i WITH(HOLDLOCK)
          ON i.InventoryID=c.InventoryId AND i.ClientID=c.CustomerId AND i.ItemID=c.ItemId
          AND i.VoucherCode COLLATE Latin1_General_100_BIN2=c.VoucherCode
        WHERE c.TenantId=@tenant AND c.CustomerId=@customer AND c.PurchaseAccountId=@account
          AND c.InventoryId=@inventory AND i.Status=N'ACTIVE' AND i.Quantity=1
          AND (i.ExpiresAt IS NULL OR i.ExpiresAt>GETDATE())
      `);
    if(found.recordset.length!==1||!/^CUT-[A-F0-9]{40}$/.test(found.recordset[0].VoucherCode)||
       !await authorizeStageRewardSession(tx,owner,token,owner.accountId)){
      await tx.rollback();return null;
    }
    const row=found.recordset[0];
    await tx.commit();return {inventoryId:row.InventoryId,voucherCode:row.VoucherCode};
  }catch(error){await tx.rollback().catch(()=>{});throw error;}
}

/** Production purchase pool preflight: the configured production database
 * (never staging) with the receipt table from DRVO migration 049, and with
 * rewards v2 on, the gems columns from DRVO migration 050. */
export async function productionRewardPoolReady(pool:sql.ConnectionPool,db:string,pricingV2=rewardPricingV2Enabled(),mysteryBox=false):Promise<boolean>{
  if(!db||db.toLowerCase()===STAGE_REWARD_DB)return false;
  if(mysteryBox&&!pricingV2)return false;
  const r=await pool.request().input('v2',sql.Bit,pricingV2?1:0).input('box',sql.Bit,mysteryBox?1:0).query<{DbName:string;HasCommand:number}>(`
    SELECT DB_NAME() AS DbName,
      CASE WHEN OBJECT_ID(N'dbo.CutClubRewardCommand',N'U') IS NOT NULL
        AND COL_LENGTH(N'dbo.CutClubRewardCommand',N'PurchaseAccountId') IS NOT NULL
        AND (@v2=0 OR (COL_LENGTH(N'dbo.CutClubRewardCommand',N'GemsCharged') IS NOT NULL
          AND COL_LENGTH(N'dbo.TblLoyaltyStoreItem',N'PriceGems') IS NOT NULL
          AND OBJECT_ID(N'dbo.TblReferralVisitClaim',N'U') IS NOT NULL))
        AND (@box=0 OR (OBJECT_ID(N'dbo.TblMysteryBoxReward',N'U') IS NOT NULL
          AND COL_LENGTH(N'dbo.TblMysteryBoxReward',N'RewardItemID') IS NOT NULL
          AND COL_LENGTH(N'dbo.TblMysteryBoxReward',N'ProbabilityWeight') IS NOT NULL
          AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblMysteryBoxReward') AND name=N'IX_MysteryBoxReward_Box_Active'))) THEN 1 ELSE 0 END AS HasCommand
  `);
  return r.recordset.length===1&&r.recordset[0].DbName===db&&r.recordset[0].HasCommand===1;
}

/** The customer's tenant must be active and must alone own the configured
 * branch (DRVO Location mapping), checked on the same database as the spend. */
export async function verifyProductionRewardOwnerBranch(pool:sql.ConnectionPool,owner:RewardOwner,transaction?:sql.Transaction):Promise<boolean>{
  const found=await (transaction?new sql.Request(transaction):pool.request())
    .input('tenant',sql.UniqueIdentifier,owner.tenantId)
    .input('clientId',sql.Int,owner.customerId)
    .input('branchId',sql.Int,owner.branchId)
    .query<{ClientID:number}>(`
      SELECT TOP (2) c.ClientID
      FROM dbo.TblClient c
      INNER JOIN dbo.Tenant t ON t.TenantId=c.TenantId AND t.Status=N'active'
      INNER JOIN dbo.Location l ON l.TenantId=t.TenantId AND l.LegacyBranchId=@branchId AND l.Status=N'active'
      WHERE c.ClientID=@clientId AND c.TenantId=@tenant
        AND NOT EXISTS(SELECT 1 FROM dbo.Location x WHERE x.LegacyBranchId=@branchId AND x.TenantId<>@tenant)
    `);
  return found.recordset.length===1;
}

export type RewardPortMode=Readonly<{kind:'staging'}|{kind:'production';db:string;pricingV2:boolean;mysteryBox?:boolean}>;

export function createStageSqlRewardPurchasePort(pool: sql.ConnectionPool): RewardPurchasePort {
  return buildRewardPurchasePort(pool,{kind:'staging'});
}
/** Production website purchase. Same atomic engine, no intent table, and
 * a reward is sold only from counted stock: unlimited stock is never sold. */
export function createProductionSqlRewardPurchasePort(pool: sql.ConnectionPool, db: string, pricingV2 = rewardPricingV2Enabled(), mysteryBox = pricingV2 && mysteryBoxEnabled()): RewardPurchasePort {
  // The v2 and box decisions are taken once per port, so a flag flip can never change a purchase halfway.
  return buildRewardPurchasePort(pool,{kind:'production',db,pricingV2,mysteryBox:pricingV2&&mysteryBox});
}

function buildRewardPurchasePort(pool: sql.ConnectionPool, mode: RewardPortMode): RewardPurchasePort {
  return {
    async serializable<T>(work: (tx: RewardPurchaseTransaction) => Promise<T>): Promise<T> {
      const transaction = new sql.Transaction(pool);
      await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      try {
        if(mode.kind==='staging'&&process.env.CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED!=='true')
          throw Error('CUT_CLUB_STAGING_REWARD_WRITES_DISABLED');
        if(mode.kind==='production'&&(process.env.CUT_CLUB_REWARD_PURCHASE_PRODUCTION!=='1'||
           !mode.db||mode.db.toLowerCase()===STAGE_REWARD_DB))
          throw Error('CUT_CLUB_REWARD_PRODUCTION_WRITES_DISABLED');
        const ctx=await new sql.Request(transaction).query<{DbName:string;LoginName:string;HasCommand:number}>(`
          SELECT DB_NAME() AS DbName,SUSER_SNAME() AS LoginName,
            CASE WHEN OBJECT_ID(N'dbo.CutClubRewardCommand',N'U') IS NOT NULL THEN 1 ELSE 0 END AS HasCommand
        `);
        const stamp=ctx.recordset[0];
        const identityOk=mode.kind==='staging'
          ? stamp?.DbName===STAGE_REWARD_DB&&stamp?.LoginName===STAGE_REWARD_LOGIN
          : stamp?.DbName===mode.db;
        if(ctx.recordset.length!==1||!identityOk||stamp.HasCommand!==1)
          throw Error(mode.kind==='staging'?'CUT_CLUB_STAGING_DB_CONTEXT_DENIED':'CUT_CLUB_REWARD_PRODUCTION_DB_CONTEXT_DENIED');
        const v2=mode.kind==='production'&&mode.pricingV2;
        const box=v2&&mode.kind==='production'&&mode.mysteryBox===true;
        const tx: RewardPurchaseTransaction = {
          async lockMember(owner) {
            const r = await new sql.Request(transaction)
              .input("lockName", sql.NVarChar(180), `CUTCLUB:SPEND:${owner.tenantId.toLowerCase()}:${owner.customerId}`)
              .query(`
                DECLARE @result INT;
                EXEC @result = sp_getapplock
                  @Resource=@lockName, @LockMode='Exclusive',
                  @LockOwner='Transaction', @LockTimeout=3000;
                SELECT @result AS LockResult;
              `);
            return (r.recordset?.length ?? 0) === 1 && Number(r.recordset[0].LockResult) >= 0;
          },

          authorizeSession: (owner, token) => authorizeStageRewardSession(transaction, owner, token),

          async authorizeIntent(owner,token,binding,allowCommittedReplay) {
            // Production has no intent table; the production route never asks for one.
            if(mode.kind!=='staging'||process.env.CUT_CLUB_STAGING_REWARD_INTENT_ENABLED!=='true'||
               !await authorizeStageRewardSession(transaction,owner,token,binding.accountId))return false;
            const result=await new sql.Request(transaction)
              .input('tenant',sql.UniqueIdentifier,owner.tenantId)
              .input('customer',sql.Int,owner.customerId)
              .input('account',sql.UniqueIdentifier,binding.accountId)
              .input('branch',sql.Int,owner.branchId)
              .input('key',sql.VarChar(64),binding.requestKey)
              .input('item',sql.Int,binding.itemId)
              .input('coins',sql.Decimal(18,2),binding.expectedCoins)
              .input('replay',sql.Bit,allowCommittedReplay)
              .query<{Allowed:number}>(`
                SELECT TOP(2) 1 Allowed FROM dbo.CutClubRewardIntent i WITH(UPDLOCK,HOLDLOCK)
                WHERE i.TenantId=@tenant AND i.CustomerId=@customer AND i.AccountId=@account
                  AND i.BranchId=@branch AND i.RequestKey=@key AND i.ItemId=@item AND i.ExpectedCoins=@coins
                  AND NOT EXISTS(SELECT 1 FROM dbo.CutClubRewardCommand c WITH(HOLDLOCK)
                    WHERE c.TenantId=i.TenantId AND c.CustomerId=i.CustomerId AND c.IdempotencyKey=i.RequestKey
                      AND (c.PurchaseAccountId IS NULL OR c.PurchaseAccountId<>i.AccountId OR c.BranchId<>i.BranchId
                        OR c.ItemId<>i.ItemId OR c.CoinsCharged<>i.ExpectedCoins))
                  AND (i.ConsentExpiresAtUtc>SYSUTCDATETIME() OR (@replay=1 AND EXISTS(
                    SELECT 1 FROM dbo.CutClubRewardCommand c WITH(HOLDLOCK)
                    WHERE c.TenantId=i.TenantId AND c.CustomerId=i.CustomerId AND c.IdempotencyKey=i.RequestKey
                      AND c.BranchId=i.BranchId AND c.ItemId=i.ItemId AND c.CoinsCharged=i.ExpectedCoins
                      AND c.PurchaseAccountId=i.AccountId
                  )))
              `);
            return result.recordset.length===1&&result.recordset[0].Allowed===1;
          },

          async findCommand(owner, idempotencyKey): Promise<StoredPurchaseCommand | null> {
            const r = await new sql.Request(transaction)
              .input("tenantId", sql.UniqueIdentifier, owner.tenantId)
              .input("clientId", sql.Int, owner.customerId)
              .input("branchId", sql.Int, owner.branchId)
              .input("key", sql.VarChar(64), idempotencyKey)
              .query(box?`
                SELECT TOP (1) c.ItemId, c.InventoryId, c.CoinsCharged, c.BalanceAfter, c.VoucherCode, c.GemsCharged,
                  i.ItemID AS VoucherItemId, p.NameAr AS PrizeNameAr, p.ItemType AS PrizeType, p.Value AS PrizeValue
                FROM dbo.CutClubRewardCommand c WITH (UPDLOCK, HOLDLOCK)
                LEFT JOIN dbo.TblClientInventory i ON i.InventoryID=c.InventoryId AND i.ClientID=c.CustomerId
                LEFT JOIN dbo.TblLoyaltyStoreItem p ON p.ItemID=i.ItemID
                WHERE c.TenantId=@tenantId AND c.CustomerId=@clientId
                  AND c.BranchId=@branchId AND c.IdempotencyKey=@key;
              `:`
                SELECT TOP (1) ItemId, InventoryId, CoinsCharged,
                               BalanceAfter, VoucherCode${v2?', GemsCharged':''}
                FROM dbo.CutClubRewardCommand WITH (UPDLOCK, HOLDLOCK)
                WHERE TenantId=@tenantId AND CustomerId=@clientId
                  AND BranchId=@branchId AND IdempotencyKey=@key;
              `);
            if (r.recordset.length === 0) return null;
            const row = r.recordset[0];
            // A box receipt keeps the box as its item; its voucher is for the prize that came out.
            const prizeKind=row.PrizeType==='DISCOUNT_PERCENT'?'DISCOUNT_PERCENT' as const:'FREE_SERVICE' as const;
            const prize=box&&Number.isSafeInteger(row.VoucherItemId)&&row.VoucherItemId!==row.ItemId?{
              itemId:Number(row.VoucherItemId),nameAr:String(row.PrizeNameAr||'جايزة CUT CLUB').slice(0,100),kind:prizeKind,
              discountPercent:prizeKind==='DISCOUNT_PERCENT'?discountPercentOf(Number(row.PrizeValue)):null}:null;
            return {
              itemId: row.ItemId,
              receipt: {
                itemId: row.ItemId,
                inventoryId: row.InventoryId,
                coinsCharged: row.CoinsCharged,
                balanceAfter: row.BalanceAfter,
                voucherCode: row.VoucherCode,
                ...(v2&&Number(row.GemsCharged)>0?{gemsCharged:Number(row.GemsCharged)}:{}),
                ...(prize?{prize}:{}),
              },
            };
          },

          async findPublishedItem(owner,itemId){
            const item=mode.kind==='production'
              ? (await findLockedProductionItem(transaction,owner,itemId,v2))??(box?await findLockedProductionBox(transaction,owner,itemId):null)
              : await findLockedPublishedItem(transaction,owner,itemId);
            // Production sells only counted stock that the salon set in the cashier.
            if(mode.kind==='production'&&(!item||item.unlimitedStock||!Number.isSafeInteger(item.stockQuantity)||item.stockQuantity<1))return null;
            return item;
          },

          lockMemberBalance:owner=>findLockedMemberBalance(transaction,owner),
          ...(v2?{lockMemberGems:(owner:RewardOwner)=>readLockedMemberGems(transaction,owner)}:{}),
          ...(box?{lockBoxPrizes:(owner:RewardOwner,boxItemId:number)=>lockProductionBoxPrizes(transaction,owner,boxItemId)}:{}),

          async reserveOneStock(owner, itemId) {
            const r = await new sql.Request(transaction)
              .input("branchId", sql.Int, owner.branchId)
              .input("itemId", sql.Int, itemId)
              .input("production", sql.Bit, mode.kind==='production'?1:0)
              .query(`
                UPDATE dbo.TblLoyaltyStoreItem
                SET StockQuantity=StockQuantity-1, UpdatedAt=GETDATE()
                WHERE ItemID=@itemId AND (@production=1 OR ItemID IN (15,16,17,18))
                  AND SalonID IS NULL AND IsActive=1
                  AND UnlimitedStock=0 AND StockQuantity > 0;
              `);
            return r.rowsAffected?.[0] === 1;
          },

          async debitCoins(owner, loyaltyId, amount) {
            const r = await new sql.Request(transaction)
              .input("clientId", sql.Int, owner.customerId)
              .input("loyaltyId", sql.Int, loyaltyId)
              .input("tenantId", sql.UniqueIdentifier, owner.tenantId)
              .input("priceCoins", sql.Decimal(18, 2), amount)
              .query(`
                UPDATE dbo.TblClientLoyalty
                SET PointsBalance=PointsBalance-@priceCoins, UpdatedAt=GETDATE()
                OUTPUT DELETED.PointsBalance AS BeforeBalance,
                       INSERTED.PointsBalance AS AfterBalance
                WHERE ClientID=@clientId AND ClientLoyaltyID=@loyaltyId
                  AND IsActive=1 AND PointsBalance>=@priceCoins
                  AND EXISTS (SELECT 1 FROM dbo.TblClient
                    WHERE ClientID=@clientId AND TenantId=@tenantId);
              `);
            if (r.recordset.length !== 1) return null;
            return { before: r.recordset[0].BeforeBalance, after: r.recordset[0].AfterBalance };
          },

          async createLedger(owner, input) {
            const r = await new sql.Request(transaction)
              .input("clientId", sql.Int, owner.customerId)
              .input("loyaltyId", sql.Int, input.clientLoyaltyId)
              .input("amount", sql.Decimal(18, 2), -input.priceCoins)
              .input("beforeBalance", sql.Decimal(18, 2), input.before)
              .input("afterBalance", sql.Decimal(18, 2), input.after)
              // Match the durable command namespace without relying on the
              // legacy ledger's collation or globally unique key configuration.
              // Existing committed receipts replay before any new ledger insert.
              .input("idempotencyKey", sql.NVarChar(100), "CLUB2-" +
                createHash("sha256").update(JSON.stringify([
                  owner.tenantId.toLowerCase(), owner.customerId, input.idempotencyKey,
                ])).digest("hex"))
              .query(`
                INSERT INTO dbo.TblLoyaltyPointLedger (
                  ClientID, ClientLoyaltyID, MovementType, PointsDelta,
                  PointsBefore, PointsAfter, IdempotencyKey, CreatedAt
                )
                VALUES (@clientId, @loyaltyId, N'STORE_PURCHASE', @amount,
                        @beforeBalance, @afterBalance, @idempotencyKey, GETDATE());
              `);
            return r.rowsAffected?.[0] === 1;
          },

          async createOwnedVoucher(owner, input) {
            const r = await new sql.Request(transaction)
              .input("clientId", sql.Int, owner.customerId)
              .input("itemId", sql.Int, input.itemId)
              .input("priceCoins", sql.Decimal(18, 2), input.priceCoins)
              .input("code", sql.VarChar(100), input.voucherCode)
              .input("expiresAt", sql.DateTime2, input.expiresAt)
              .query(`
                INSERT INTO dbo.TblClientInventory (
                  ClientID, ItemID, Quantity, Status, PurchasePriceCoins,
                  VoucherCode, PurchasedAt, ExpiresAt
                )
                OUTPUT INSERTED.InventoryID
                VALUES (@clientId, @itemId, 1, N'ACTIVE', @priceCoins,
                        @code, GETDATE(), @expiresAt);
              `);
            return r.recordset.length === 1 ? r.recordset[0].InventoryID : null;
          },

          async recordCommand(owner, idempotencyKey, receipt: PurchaseReceipt, accountId) {
            const r = await new sql.Request(transaction)
              .input("tenantId", sql.UniqueIdentifier, owner.tenantId)
              .input("clientId", sql.Int, owner.customerId)
              .input("branchId", sql.Int, owner.branchId)
              .input("key", sql.VarChar(64), idempotencyKey)
              .input("itemId", sql.Int, receipt.itemId)
              .input("inventoryId", sql.Int, receipt.inventoryId)
              .input("priceCoins", sql.Decimal(18, 2), receipt.coinsCharged)
              .input("balanceAfter", sql.Decimal(18, 2), receipt.balanceAfter)
              .input("code", sql.VarChar(100), receipt.voucherCode)
              .input("account",sql.UniqueIdentifier,accountId??null)
              .input("gems",sql.Int,receipt.gemsCharged??0)
              .query(v2?`
                INSERT INTO dbo.CutClubRewardCommand (
                  TenantId, CustomerId, BranchId, IdempotencyKey,
                  ItemId, InventoryId, CoinsCharged, BalanceAfter, VoucherCode, PurchaseAccountId, GemsCharged
                )
                VALUES (@tenantId, @clientId, @branchId, @key,
                        @itemId, @inventoryId, @priceCoins, @balanceAfter, @code,@account,@gems);
              `:`
                INSERT INTO dbo.CutClubRewardCommand (
                  TenantId, CustomerId, BranchId, IdempotencyKey,
                  ItemId, InventoryId, CoinsCharged, BalanceAfter, VoucherCode, PurchaseAccountId
                )
                VALUES (@tenantId, @clientId, @branchId, @key,
                        @itemId, @inventoryId, @priceCoins, @balanceAfter, @code,@account);
              `);
            return r.rowsAffected?.[0] === 1;
          },
        };
        const result = await work(tx);
        await transaction.commit();
        return result;
      } catch (error) {
        try { await transaction.rollback(); } catch { /* original error wins */ }
        throw error;
      }
    },
  };
}
