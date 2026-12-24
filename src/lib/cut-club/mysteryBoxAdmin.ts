/**
 * CUT CLUB mystery box: admin read and save (cashier dashboard). Server only.
 * The box is a store item (MYSTERY_BOX, coins only, counted stock). Each prize is a
 * TblMysteryBoxReward row (STORE_ITEM) pointing at an ordinary reward with its own stock.
 * Saving never deletes a prize row: a prize taken out of the box is switched off, so the
 * openings history stays readable. Every write is refused while the box switch is off.
 */
import 'server-only';
import {randomBytes} from 'node:crypto';
import sql from 'mssql';
import {boxProblem,prizesProblem,chancesOf,MAX_BOX_PRIZES,type PrizeInput} from './mysteryBox';
import {discountPercentOf,type WebsiteRewardKind} from './rewardPricingV2';

export type AdminBoxPrize={rewardId:number;rewardItemId:number;nameAr:string;kind:WebsiteRewardKind|null;
  discountPercent:number|null;weight:number;chancePercent:number;stockQuantity:number;drawable:boolean;openings:number};
export type AdminBox={id:number;nameAr:string;nameEn:string;descriptionAr:string;priceCoins:number;stockQuantity:number;
  isActive:boolean;expiresAfterDays:number|null;openings:number;prizes:AdminBoxPrize[]};
export type EligiblePrize={itemId:number;nameAr:string;kind:WebsiteRewardKind;discountPercent:number|null;
  priceCoins:number;priceGems:number;stockQuantity:number};
export type BoxOpening={boxId:number;boxNameAr:string;prizeItemId:number;prizeNameAr:string;coinsCharged:number;
  voucherStatus:string;openedAtUtc:string};
export type MysteryBoxAdminView={schemaReady:boolean;boxes:AdminBox[];eligiblePrizes:EligiblePrize[];openings:BoxOpening[]};

const WEBSITE_KIND_SQL=`(p.ItemType='FREE_SERVICE' OR (p.ItemType='DISCOUNT_PERCENT' AND p.Value BETWEEN 1 AND 99 AND p.Value=FLOOR(p.Value)))`;

type Runner=sql.ConnectionPool|sql.Transaction;
const req=(r:Runner)=>r instanceof sql.Transaction?new sql.Request(r):r.request();

export async function mysteryBoxSchemaReady(r:Runner):Promise<boolean>{
  const x=await req(r).query<{Ready:number}>(`
    SELECT CASE WHEN OBJECT_ID(N'dbo.TblMysteryBoxReward',N'U') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblLoyaltyStoreItem',N'PriceGems') IS NOT NULL
      AND COL_LENGTH(N'dbo.CutClubRewardCommand',N'GemsCharged') IS NOT NULL
      AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblMysteryBoxReward') AND name=N'IX_MysteryBoxReward_Box_Active')
    THEN 1 ELSE 0 END AS Ready`);
  return Number(x.recordset[0]?.Ready)===1;
}

/** Rewards that can be a prize: an active free service or whole % discount on an active service, with counted stock. */
async function readEligible(r:Runner,tenant:string,lock=false):Promise<EligiblePrize[]>{
  const x=await req(r).input('tenant',sql.UniqueIdentifier,tenant).query<{ItemID:number;NameAr:string|null;ItemType:string;
    Value:number|null;PriceCoins:number;PriceGems:number;StockQuantity:number|null}>(`
    SELECT TOP(200) p.ItemID,p.NameAr,p.ItemType,p.Value,p.PriceCoins,p.PriceGems,p.StockQuantity
    FROM dbo.TblLoyaltyStoreItem p${lock?' WITH (UPDLOCK,HOLDLOCK)':''}
    JOIN dbo.TblPro s ON s.ProID=p.ServiceID AND s.TenantId=@tenant AND s.isDeleted=0 AND s.ProType=N'serv'
    WHERE p.SalonID IS NULL AND p.IsActive=1 AND p.UnlimitedStock=0 AND ${WEBSITE_KIND_SQL}
    ORDER BY p.SortOrder,p.ItemID`);
  return x.recordset.map(p=>{
    const kind:WebsiteRewardKind=p.ItemType==='DISCOUNT_PERCENT'?'DISCOUNT_PERCENT':'FREE_SERVICE';
    return {itemId:p.ItemID,nameAr:String(p.NameAr||'مكافأة').slice(0,100),kind,
      discountPercent:kind==='DISCOUNT_PERCENT'?discountPercentOf(Number(p.Value)):null,
      priceCoins:Number(p.PriceCoins),priceGems:Number(p.PriceGems),stockQuantity:Number(p.StockQuantity??0)};
  });
}

export async function readMysteryBoxAdmin(pool:sql.ConnectionPool,tenant:string):Promise<MysteryBoxAdminView>{
  if(!await mysteryBoxSchemaReady(pool))return {schemaReady:false,boxes:[],eligiblePrizes:[],openings:[]};
  const eligiblePrizes=await readEligible(pool,tenant);
  const drawable=new Set(eligiblePrizes.map(e=>e.itemId));
  const boxes=await pool.request().query<{ItemID:number;NameAr:string|null;NameEn:string|null;DescriptionAr:string|null;
    PriceCoins:number;StockQuantity:number|null;IsActive:boolean;ExpiresAfterDays:number|null}>(`
    SELECT TOP(50) ItemID,NameAr,NameEn,DescriptionAr,PriceCoins,StockQuantity,IsActive,ExpiresAfterDays
    FROM dbo.TblLoyaltyStoreItem WHERE SalonID IS NULL AND ItemType='MYSTERY_BOX' ORDER BY SortOrder,ItemID`);
  const prizes=await pool.request().query<{RewardID:number;BoxItemID:number;RewardItemID:number;ProbabilityWeight:number;
    NameAr:string|null;ItemType:string|null;Value:number|null;StockQuantity:number|null}>(`
    SELECT r.RewardID,r.BoxItemID,r.RewardItemID,r.ProbabilityWeight,p.NameAr,p.ItemType,p.Value,p.StockQuantity
    FROM dbo.TblMysteryBoxReward r LEFT JOIN dbo.TblLoyaltyStoreItem p ON p.ItemID=r.RewardItemID
    WHERE r.IsActive=1 AND r.RewardType=N'STORE_ITEM' AND r.SalonID IS NULL ORDER BY r.BoxItemID,r.RewardID`);
  const counts=await pool.request().query<{BoxId:number;PrizeId:number;Openings:number}>(`
    SELECT c.ItemId AS BoxId,i.ItemID AS PrizeId,COUNT(*) AS Openings
    FROM dbo.CutClubRewardCommand c
    JOIN dbo.TblLoyaltyStoreItem b ON b.ItemID=c.ItemId AND b.ItemType='MYSTERY_BOX'
    JOIN dbo.TblClientInventory i ON i.InventoryID=c.InventoryId
    GROUP BY c.ItemId,i.ItemID`);
  const recent=await pool.request().query<{BoxId:number;BoxNameAr:string|null;PrizeId:number;PrizeNameAr:string|null;
    CoinsCharged:number;Status:string;CreatedAtUtc:Date}>(`
    SELECT TOP(50) c.ItemId AS BoxId,b.NameAr AS BoxNameAr,i.ItemID AS PrizeId,p.NameAr AS PrizeNameAr,c.CoinsCharged,i.Status,c.CreatedAtUtc
    FROM dbo.CutClubRewardCommand c
    JOIN dbo.TblLoyaltyStoreItem b ON b.ItemID=c.ItemId AND b.ItemType='MYSTERY_BOX'
    JOIN dbo.TblClientInventory i ON i.InventoryID=c.InventoryId
    LEFT JOIN dbo.TblLoyaltyStoreItem p ON p.ItemID=i.ItemID
    ORDER BY c.CreatedAtUtc DESC`);
  const countOf=(box:number,prize?:number)=>counts.recordset.filter(c=>c.BoxId===box&&(prize===undefined||c.PrizeId===prize))
    .reduce((s,c)=>s+Number(c.Openings),0);
  return {schemaReady:true,eligiblePrizes,
    boxes:boxes.recordset.map(b=>{
      const own=prizes.recordset.filter(p=>p.BoxItemID===b.ItemID);
      // Chances shown here are the live draw odds: only prizes that can be drawn now count.
      const live=own.map(p=>({weight:drawable.has(p.RewardItemID)&&Number(p.StockQuantity)>0?Number(p.ProbabilityWeight):0}));
      const liveChances=chancesOf(live);
      return {id:b.ItemID,nameAr:String(b.NameAr||''),nameEn:String(b.NameEn||''),descriptionAr:String(b.DescriptionAr||''),
        priceCoins:Number(b.PriceCoins),stockQuantity:Number(b.StockQuantity??0),isActive:b.IsActive===true,
        expiresAfterDays:Number.isSafeInteger(b.ExpiresAfterDays)?b.ExpiresAfterDays:null,openings:countOf(b.ItemID),
        prizes:own.map((p,i)=>{
          const kind=p.ItemType==='DISCOUNT_PERCENT'?'DISCOUNT_PERCENT' as const:p.ItemType==='FREE_SERVICE'?'FREE_SERVICE' as const:null;
          return {rewardId:p.RewardID,rewardItemId:p.RewardItemID,nameAr:String(p.NameAr||''),kind,
            discountPercent:kind==='DISCOUNT_PERCENT'?discountPercentOf(Number(p.Value)):null,
            weight:Number(p.ProbabilityWeight),chancePercent:live[i].weight>0?liveChances[i]:0,
            stockQuantity:Number(p.StockQuantity??0),drawable:live[i].weight>0,openings:countOf(b.ItemID,p.RewardItemID)};
        })};
    }),
    openings:recent.recordset.map(o=>({boxId:o.BoxId,boxNameAr:String(o.BoxNameAr||''),prizeItemId:o.PrizeId,
      prizeNameAr:String(o.PrizeNameAr||''),coinsCharged:Number(o.CoinsCharged),voucherStatus:String(o.Status),
      openedAtUtc:o.CreatedAtUtc.toISOString()})),
  };
}

export type SaveBoxInput=Readonly<{
  nameAr:unknown;nameEn:unknown;descriptionAr?:unknown;priceCoins:unknown;stockQuantity:unknown;
  expiresAfterDays?:unknown;isActive:unknown;prizes:readonly PrizeInput[];
}>;
export type SaveBoxResult={ok:true;boxId:number}|{ok:false;error:string;status:number};

const name=(v:unknown,max:number)=>typeof v==='string'&&v.trim().length>0&&v.trim().length<=max;

/** Create (boxId absent) or update a box and its prize list in one SERIALIZABLE transaction. */
export async function saveMysteryBox(pool:sql.ConnectionPool,tenant:string,input:SaveBoxInput,boxId?:number):Promise<SaveBoxResult>{
  if(!name(input.nameAr,100)||!name(input.nameEn,100))return {ok:false,status:400,error:'اسم الصندوق بالعربي والإنجليزي مطلوب (لحد 100 حرف)'};
  if(input.descriptionAr!==undefined&&input.descriptionAr!==null&&(typeof input.descriptionAr!=='string'||input.descriptionAr.length>500))
    return {ok:false,status:400,error:'الوصف لحد 500 حرف'};
  if(typeof input.isActive!=='boolean')return {ok:false,status:400,error:'حالة الصندوق مطلوبة'};
  const expires=input.expiresAfterDays===undefined?null:input.expiresAfterDays;
  const box=boxProblem({priceCoins:input.priceCoins,priceGems:0,stockQuantity:input.stockQuantity,unlimitedStock:false,expiresAfterDays:expires});
  if(box)return {ok:false,status:400,error:box};
  if(!Array.isArray(input.prizes)||input.prizes.length>MAX_BOX_PRIZES)return {ok:false,status:400,error:`أقصى عدد جوايز في الصندوق ${MAX_BOX_PRIZES}`};
  const tx=new sql.Transaction(pool);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
    if(!await mysteryBoxSchemaReady(tx)){await tx.rollback();return {ok:false,status:409,error:'جدول جوايز الصندوق لسه مش متركّب'};}
    const eligible=await readEligible(tx,tenant,true);
    const problem=prizesProblem(input.prizes,new Set(eligible.map(e=>e.itemId)));
    if(problem){await tx.rollback();return {ok:false,status:400,error:problem};}
    let id=boxId;
    const fields=(r:sql.Request)=>r.input('nameAr',sql.NVarChar(100),(input.nameAr as string).trim())
      .input('nameEn',sql.NVarChar(100),(input.nameEn as string).trim())
      .input('descAr',sql.NVarChar(500),typeof input.descriptionAr==='string'?input.descriptionAr.trim():'')
      .input('price',sql.Decimal(18,2),input.priceCoins as number)
      .input('stock',sql.Int,input.stockQuantity as number)
      .input('expires',sql.Int,expires as number|null)
      .input('active',sql.Bit,input.isActive?1:0);
    if(id===undefined){
      const cat=await new sql.Request(tx).query<{CategoryID:number}>(`
        SELECT TOP(1) CategoryID FROM dbo.TblLoyaltyStoreCategory ORDER BY CASE WHEN Code=N'MYSTERY' THEN 0 ELSE 1 END,CategoryID`);
      if(cat.recordset.length!==1){await tx.rollback();return {ok:false,status:409,error:'مفيش قسم في متجر CUT CLUB يتحط فيه الصندوق'};}
      const created=await fields(new sql.Request(tx)).input('cat',sql.Int,cat.recordset[0].CategoryID)
        .input('code',sql.NVarChar(50),'BOX-'+randomBytes(6).toString('hex').toUpperCase()).query<{ItemID:number}>(`
        INSERT dbo.TblLoyaltyStoreItem(CategoryID,Code,NameAr,NameEn,DescriptionAr,DescriptionEn,ItemType,PriceCoins,PriceGems,
          Value,ServiceID,ProductID,MinTierID,StockQuantity,UnlimitedStock,ExpiresAfterDays,IsFeatured,IsActive,SortOrder,CreatedAt)
        OUTPUT INSERTED.ItemID
        VALUES(@cat,@code,@nameAr,@nameEn,@descAr,N'',N'MYSTERY_BOX',@price,0,NULL,NULL,NULL,NULL,@stock,0,@expires,0,@active,0,GETDATE())`);
      id=created.recordset[0]?.ItemID;
      if(!Number.isSafeInteger(id))throw Error('BOX_CREATE_FAILED');
    }else{
      const updated=await fields(new sql.Request(tx)).input('id',sql.Int,id).query(`
        UPDATE dbo.TblLoyaltyStoreItem SET NameAr=@nameAr,NameEn=@nameEn,DescriptionAr=@descAr,PriceCoins=@price,PriceGems=0,
          StockQuantity=@stock,UnlimitedStock=0,ExpiresAfterDays=@expires,IsActive=@active,UpdatedAt=GETDATE()
        WHERE ItemID=@id AND SalonID IS NULL AND ItemType=N'MYSTERY_BOX'`);
      if(updated.rowsAffected[0]!==1){await tx.rollback();return {ok:false,status:404,error:'الصندوق ده مش موجود'};}
    }
    const byId=new Map(eligible.map(e=>[e.itemId,e]));
    // Switch off every prize row of this box, then switch on or add the ones in the new list.
    await new sql.Request(tx).input('box',sql.Int,id).query(`
      UPDATE dbo.TblMysteryBoxReward SET IsActive=0,UpdatedAt=GETDATE() WHERE BoxItemID=@box AND IsActive=1`);
    for(const p of input.prizes){
      const prize=byId.get(p.rewardItemId as number)!;
      const r=await new sql.Request(tx).input('box',sql.Int,id).input('item',sql.Int,prize.itemId)
        .input('weight',sql.Int,p.weight as number).input('nameAr',sql.NVarChar(100),prize.nameAr)
        .query(`
          UPDATE TOP(1) dbo.TblMysteryBoxReward SET IsActive=1,ProbabilityWeight=@weight,NameAr=@nameAr,UpdatedAt=GETDATE()
          WHERE BoxItemID=@box AND RewardItemID=@item AND RewardType=N'STORE_ITEM' AND SalonID IS NULL;
          IF @@ROWCOUNT=0
            INSERT dbo.TblMysteryBoxReward(BoxItemID,SalonID,RewardType,RewardValue,RewardItemID,ProbabilityWeight,NameAr,NameEn,IsActive,CreatedAt)
            VALUES(@box,NULL,N'STORE_ITEM',0,@item,@weight,@nameAr,@nameAr,1,GETDATE());`);
      if(r.rowsAffected.reduce((s,n)=>s+n,0)<1)throw Error('BOX_PRIZE_SAVE_FAILED');
    }
    await tx.commit();
    return {ok:true,boxId:id!};
  }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
