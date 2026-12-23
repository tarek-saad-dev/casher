import 'server-only';
import {getPool,sql} from '@/lib/db';

/**
 * CUT CLUB Gems (جواهر): the rare currency, earned only by achievements (owner design, 2026-12-23).
 * Coins stay the common currency and are untouched here.
 *
 * Today one achievement exists: a friend the customer referred pays their first invoice
 * (TblReferralVisitClaim APPLIED). A full refund of that invoice reverses the claim, so the
 * gem goes away with it. Gems are read from that record, so nothing is written and past
 * referrals count too. Spending gems is not decided yet; there is no gem spend.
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
 gems:number;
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

export async function readClientGems(input:{tenantId:string;clientId:number;db?:Queryable}):Promise<ClientGems|null>{
 const db=input.db??await getPool();
 const r=await db.request()
  .input('tenant',sql.UniqueIdentifier,input.tenantId).input('client',sql.Int,input.clientId)
  .input('take',sql.Int,GEM_HISTORY_MAX)
  .query(`
   SELECT TOP(2) c.ClientID,cl.TierID,
    (SELECT COUNT_BIG(*) FROM dbo.TblReferralVisitClaim x
      WHERE x.TenantId=c.TenantId AND x.ReferrerClientID=c.ClientID AND x.Status=N'APPLIED') AS Gems
   FROM dbo.TblClient c
   LEFT JOIN dbo.TblClientLoyalty cl ON cl.ClientID=c.ClientID AND cl.IsActive=1
   WHERE c.TenantId=@tenant AND c.ClientID=@client;
   SELECT t.TierID,t.TierCode,t.TierNameAr,t.TierNameEn,t.SortOrder,t.MinLifetimePoints
   FROM dbo.TblLoyaltyTier t WHERE t.IsActive=1;
   SELECT TOP(@take) x.ClaimID,COALESCE(x.AppliedAtUtc,x.ClaimedAtUtc) AS OccurredAt
   FROM dbo.TblReferralVisitClaim x
   WHERE x.TenantId=@tenant AND x.ReferrerClientID=@client AND x.Status=N'APPLIED'
   ORDER BY COALESCE(x.AppliedAtUtc,x.ClaimedAtUtc) DESC,x.ClaimID DESC;`);
 const sets=r.recordsets as unknown as [Array<{ClientID:number;TierID:number|null;Gems:number|string}>,LoyaltyTierRow[],Array<{ClaimID:number|string;OccurredAt:Date}>];
 const head=sets[0]??[];
 if(!head.length)return null;
 // Two active loyalty rows for one client is an inconsistent record: show nothing rather than guess.
 if(head.length!==1)throw Error('GEM_RECORD_INCONSISTENT');
 const gems=Number(head[0].Gems);
 if(!Number.isSafeInteger(gems)||gems<0)throw Error('GEM_RECORD_INCONSISTENT');
 const tiers=resolveTiers(sets[1]??[],head[0].TierID==null?null:Number(head[0].TierID),gems);
 const history=(sets[2]??[]).map(h=>{
  const at=new Date(h.OccurredAt);
  return {id:'REF-'+String(h.ClaimID),title:'صاحب جه بكودك ودفع أول فاتورة',
   occurredAt:Number.isFinite(at.getTime())?at.toISOString():'',gemsDelta:1};
 });
 return {gems,...tiers,history};
}
