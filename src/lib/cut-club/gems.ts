import 'server-only';
import {getPool,sql} from '@/lib/db';
import {availableGems,rewardPricingV2Enabled} from './rewardPricingV2';
import {referralTreeEnabled} from '@/lib/referrals/tree/treeSettings';
import {schoolsEnabled} from '@/lib/cut-club/schools/schoolsFlag';

/**
 * CUT CLUB Gems (جواهر): the rare currency, earned only by achievements (owner design, 2026-12-23).
 * Coins stay the common currency and are untouched here.
 *
 * Today one achievement exists: a friend the customer referred pays their first invoice
 * (TblReferralVisitClaim APPLIED). A full refund of that invoice reverses the claim, so the
 * gem goes away with it. Gems are read from that record, so nothing is written and past
 * referrals count too.
 *
 * Spending (rewards v2, CUT_CLUB_REWARD_PRICING_V2_ENABLED): a website reward can cost gems.
 * The receipt (CutClubRewardCommand.GemsCharged) is the record of gems spent. Gems available =
 * earned - spent, never below zero. A voucher the salon cancels gives its gems back.
 * Tiers below count gems EARNED, so spending gems never lowers a tier.
 *
 * Tiers from gems (owner, 2026-12-23): Guest, Silver at 3 gems, Gold at 10 gems.
 * Gems can only raise a customer's tier: the tier shown is the higher of the tier the
 * customer already has and the tier their gems reach, so no existing customer drops.
 */
export const GEM_TIERS=[
 {code:'GUEST',minGems:0,nameEn:'Guest',fallbackAr:'Guest'},
 {code:'SILVER',minGems:3,nameEn:'Silver',fallbackAr:'Silver'},
 {code:'GOLD',minGems:10,nameEn:'Gold',fallbackAr:'Gold'},
] as const;
export type GemTierCode=typeof GEM_TIERS[number]['code'];
export const GEM_HISTORY_MAX=20;

export function cutClubGemsEnabled():boolean{
 return process.env.CUT_CLUB_GEMS_ENABLED==='true';
}

export function gemTierFor(gems:number):GemTierCode{
 let code:GemTierCode='GUEST';
 for(const t of GEM_TIERS)if(gems>=t.minGems)code=t.code;
 return code;
}
export function nextGemTier(gems:number):{code:GemTierCode;gemsNeeded:number}|null{
 const next=GEM_TIERS.find(t=>t.minGems>gems);
 return next?{code:next.code,gemsNeeded:next.minGems-gems}:null;
}

export type LoyaltyTierRow={TierID:number;TierCode:string|null;TierNameAr:string|null;TierNameEn:string|null;SortOrder:number|null;MinLifetimePoints:number|null};
const norm=(s:unknown)=>typeof s==='string'?s.trim().toUpperCase():'';

/** Ladder of active tiers, lowest first, with each gem tier matched to its row by code or English name.
 * Guest is the lowest active tier. A gem tier with no matching row stays unmatched (null). */
export function matchGemTiers(rows:LoyaltyTierRow[]){
 const ladder=[...rows].sort((a,b)=>(Number(a.SortOrder??0)-Number(b.SortOrder??0))||(Number(a.MinLifetimePoints??0)-Number(b.MinLifetimePoints??0))||(a.TierID-b.TierID));
 const find=(code:GemTierCode,nameEn:string)=>{
  if(code==='GUEST')return ladder[0]??null;
  return ladder.find(r=>norm(r.TierCode)===code)??ladder.find(r=>norm(r.TierNameEn)===nameEn.toUpperCase())??null;
 };
 const matched=Object.fromEntries(GEM_TIERS.map(t=>[t.code,find(t.code,t.nameEn)])) as Record<GemTierCode,LoyaltyTierRow|null>;
 return {ladder,matched};
}

export type GemHistoryItem={id:string;title:string;occurredAt:string;gemsDelta:number};
export type ClientGems={
 /** Gems earned. Tiers count these. */
 gems:number;
 /** Rewards v2 only: gems spent on rewards and gems the customer can still spend. */
 gemsSpent?:number;
 gemsAvailable?:number;
 gemTier:GemTierCode;
 gemTierName:string;
 nextTier:{code:GemTierCode;name:string;gemsNeeded:number}|null;
 /** Tier the customer has today (TblClientLoyalty), before gems. */
 currentTierName:string|null;
 /** The higher of the current tier and the gem tier: what the customer sees. */
 effectiveTierName:string|null;
 raisedByGems:boolean;
 history:GemHistoryItem[];
};

type Queryable={request():InstanceType<typeof sql.Request>};

/** Effective tier: the higher rung of the ladder between the current tier and the gem tier. */
export function resolveTiers(rows:LoyaltyTierRow[],currentTierId:number|null,gems:number){
 const {ladder,matched}=matchGemTiers(rows);
 const gemTier=gemTierFor(gems);
 const nameOf=(code:GemTierCode)=>{
  const r=matched[code];const t=GEM_TIERS.find(x=>x.code===code)!;
  return (r?.TierNameAr||r?.TierNameEn||t.fallbackAr).slice(0,60);
 };
 const current=currentTierId==null?null:ladder.find(r=>r.TierID===currentTierId)??null;
 const currentRank=current?ladder.indexOf(current):-1;
 const gemRow=matched[gemTier];
 const gemRank=gemRow?ladder.indexOf(gemRow):-1;
 let effective:string|null=current?(current.TierNameAr||current.TierNameEn||null):null;
 let raised=false;
 // Raise only when the gem tier is a real row above the current one (never lower anyone).
 if(gemTier!=='GUEST'&&gemRow&&gemRank>currentRank){effective=nameOf(gemTier);raised=true;}
 const next=nextGemTier(gems);
 return {
  gemTier,gemTierName:nameOf(gemTier),
  nextTier:next?{code:next.code,name:nameOf(next.code),gemsNeeded:next.gemsNeeded}:null,
  currentTierName:current?(current.TierNameAr||current.TierNameEn||null):null,
  effectiveTierName:effective?effective.slice(0,60):null,raisedByGems:raised,
 };
}

export async function readClientGems(input:{tenantId:string;clientId:number;db?:Queryable;pricingV2?:boolean;tree?:boolean;schools?:boolean}):Promise<ClientGems|null>{
 const db=input.db??await getPool();
 const v2=input.pricingV2??rewardPricingV2Enabled();
 // Referral tree milestones can award gems too (CUT_CLUB_REFERRAL_TREE_ENABLED, migration 052).
 const tree=input.tree??referralTreeEnabled();
 // A school reaching a new level gives its active members gems (CUT_CLUB_SCHOOLS_ENABLED, migration 058).
 const schools=input.schools??schoolsEnabled();
 const r=await db.request()
  .input('tenant',sql.UniqueIdentifier,input.tenantId).input('client',sql.Int,input.clientId)
  .input('take',sql.Int,GEM_HISTORY_MAX)
  .query(`
   SELECT TOP(2) c.ClientID,cl.TierID,
    (SELECT COUNT_BIG(*) FROM dbo.TblReferralVisitClaim x
      WHERE x.TenantId=c.TenantId AND x.ReferrerClientID=c.ClientID AND x.Status=N'APPLIED')${tree?`
    +(SELECT ISNULL(SUM(CAST(t.Gems AS BIGINT)),0) FROM dbo.CutClubReferralTreeAward t
      WHERE t.TenantId=c.TenantId AND t.BeneficiaryClientID=c.ClientID AND t.Status=N'ACTIVE')`:''}${schools?`
    +(SELECT ISNULL(SUM(CAST(a.Gems AS BIGINT)),0) FROM dbo.CutClubSchoolGemAward a
      WHERE a.TenantId=c.TenantId AND a.ClientID=c.ClientID AND a.Status=N'ACTIVE')`:''} AS Gems
   FROM dbo.TblClient c
   LEFT JOIN dbo.TblClientLoyalty cl ON cl.ClientID=c.ClientID AND cl.IsActive=1
   WHERE c.TenantId=@tenant AND c.ClientID=@client;
   SELECT t.TierID,t.TierCode,t.TierNameAr,t.TierNameEn,t.SortOrder,t.MinLifetimePoints
   FROM dbo.TblLoyaltyTier t WHERE t.IsActive=1;
   SELECT TOP(@take) x.ClaimID,COALESCE(x.AppliedAtUtc,x.ClaimedAtUtc) AS OccurredAt
   FROM dbo.TblReferralVisitClaim x
   WHERE x.TenantId=@tenant AND x.ReferrerClientID=@client AND x.Status=N'APPLIED'
   ORDER BY COALESCE(x.AppliedAtUtc,x.ClaimedAtUtc) DESC,x.ClaimID DESC;${tree?`
   SELECT TOP(@take) t.AwardID,t.Gems,t.CreatedAtUtc,t.MilestoneSize FROM dbo.CutClubReferralTreeAward t
   WHERE t.TenantId=@tenant AND t.BeneficiaryClientID=@client AND t.Status=N'ACTIVE' AND t.Gems>0
   ORDER BY t.CreatedAtUtc DESC,t.AwardID DESC;`:''}${v2?`
   SELECT ISNULL(SUM(CAST(c.GemsCharged AS BIGINT)),0) AS Spent
   FROM dbo.CutClubRewardCommand c JOIN dbo.TblClientInventory i ON i.InventoryID=c.InventoryId
   WHERE c.TenantId=@tenant AND c.CustomerId=@client AND i.Status<>N'CANCELLED';
   SELECT TOP(@take) c.GemsCharged,c.CreatedAtUtc,s.NameAr
   FROM dbo.CutClubRewardCommand c
   JOIN dbo.TblClientInventory i ON i.InventoryID=c.InventoryId
   LEFT JOIN dbo.TblLoyaltyStoreItem s ON s.ItemID=c.ItemId
   WHERE c.TenantId=@tenant AND c.CustomerId=@client AND c.GemsCharged>0 AND i.Status<>N'CANCELLED'
   ORDER BY c.CreatedAtUtc DESC,c.InventoryId DESC;`:''}${schools?`
   SELECT TOP(@take) a.AwardID,a.Gems,a.CreatedAtUtc,a.LevelReached,s.NameAr FROM dbo.CutClubSchoolGemAward a
   LEFT JOIN dbo.CutClubSchool s ON s.SchoolID=a.SchoolID
   WHERE a.TenantId=@tenant AND a.ClientID=@client AND a.Status=N'ACTIVE'
   ORDER BY a.CreatedAtUtc DESC,a.AwardID DESC;`:''}`);
 const all=r.recordsets as unknown as unknown[][];
 // With the tree on, its gem history is the 4th result; rewards v2 results follow it.
 // With schools on, their gem history is always the last result.
 const schoolSet=(schools?all[all.length-1]??[]:[]) as Array<{AwardID:number|string;Gems:number;CreatedAtUtc:Date;LevelReached:number;NameAr:string|null}>;
 const treeSet=(tree?all[3]:[]) as Array<{AwardID:number|string;Gems:number;CreatedAtUtc:Date;MilestoneSize:number|null}>;
 const sets=(tree?[all[0],all[1],all[2],all[4],all[5]]:all) as unknown as [Array<{ClientID:number;TierID:number|null;Gems:number|string}>,LoyaltyTierRow[],Array<{ClaimID:number|string;OccurredAt:Date}>,
  Array<{Spent:number|string}>?,Array<{GemsCharged:number;CreatedAtUtc:Date;NameAr:string|null}>?];
 const head=sets[0]??[];
 if(!head.length)return null;
 // Two active loyalty rows for one client is an inconsistent record: show nothing rather than guess.
 if(head.length!==1)throw Error('GEM_RECORD_INCONSISTENT');
 const gems=Number(head[0].Gems);
 if(!Number.isSafeInteger(gems)||gems<0)throw Error('GEM_RECORD_INCONSISTENT');
 const tiers=resolveTiers(sets[1]??[],head[0].TierID==null?null:Number(head[0].TierID),gems);
 const earnedHistory=[...(sets[2]??[]).map(h=>{
  const at=new Date(h.OccurredAt);
  return {id:'REF-'+String(h.ClaimID),title:'صاحب جه بكودك ودفع أول فاتورة',
   occurredAt:Number.isFinite(at.getTime())?at.toISOString():'',gemsDelta:1};
 }),...treeSet.map(h=>{
  const at=new Date(h.CreatedAtUtc);
  return {id:'TREE-'+String(h.AwardID),title:('شجرتك وصلت '+String(h.MilestoneSize??'')+' شخص').trim(),
   occurredAt:Number.isFinite(at.getTime())?at.toISOString():'',gemsDelta:Number(h.Gems)};
 }),...schoolSet.map(h=>{
  const at=new Date(h.CreatedAtUtc);
  return {id:'SCHOOL-'+String(h.AwardID),title:(String(h.NameAr||'مدرستك')+' طلعت المستوى '+String(h.LevelReached)).slice(0,200),
   occurredAt:Number.isFinite(at.getTime())?at.toISOString():'',gemsDelta:Number(h.Gems)};
 })].sort((a,b)=>(b.occurredAt||'').localeCompare(a.occurredAt||'')).slice(0,GEM_HISTORY_MAX);
 if(!v2)return {gems,...tiers,history:earnedHistory};
 const spent=Number(sets[3]?.[0]?.Spent??NaN);
 const available=availableGems(gems,spent);
 const spentHistory=(sets[4]??[]).map((h,i)=>{
  const at=new Date(h.CreatedAtUtc);
  return {id:'SPEND-'+String(Number.isFinite(at.getTime())?at.getTime():0)+'-'+String(i+1),
   title:('مكافأة: '+String(h.NameAr||'CUT CLUB')).slice(0,200),
   occurredAt:Number.isFinite(at.getTime())?at.toISOString():'',gemsDelta:-Number(h.GemsCharged)};
 });
 const history=[...earnedHistory,...spentHistory]
  .sort((a,b)=>(b.occurredAt||'').localeCompare(a.occurredAt||''))
  .slice(0,GEM_HISTORY_MAX);
 return {gems,gemsSpent:spent,gemsAvailable:available,...tiers,history};
}
