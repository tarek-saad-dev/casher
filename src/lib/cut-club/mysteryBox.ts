/**
 * CUT CLUB mystery box (owner, 2026-12-24). The customer pays Coins only, never money
 * and never gems, and does not know which prize comes out. Every opening wins: a box is
 * sold only while at least one of its prizes has counted stock, and the draw picks only
 * among prizes in stock. A prize is an ordinary CUT CLUB reward (a free service or a % off
 * one service), so the cashier applies it exactly like a bought reward.
 *
 * Default closed behind CUT_CLUB_MYSTERY_BOX_ENABLED, which also needs rewards v2 on.
 * The draw runs on the server, inside the same SERIALIZABLE purchase transaction, with
 * crypto.randomInt (see stagingRewardSettlement). This file stays free of Node APIs so the admin page can use it. Weights are whole numbers; a prize's chance is its weight over the
 * total weight of the prizes in stock at that moment.
 */
import {rewardPricingV2Enabled,type Env,type WebsiteRewardKind} from './rewardPricingV2';

export function mysteryBoxEnabled(e:Env=process.env):boolean{
  return rewardPricingV2Enabled(e)&&e.CUT_CLUB_MYSTERY_BOX_ENABLED==='true';
}

/**
 * The admin can set up boxes and prizes while customers cannot see them yet (owner, 2026-12-24:
 * "keep admin control"). Saving needs only rewards v2; customers see and open boxes only with
 * CUT_CLUB_MYSTERY_BOX_ENABLED on.
 */
export function mysteryBoxAdminEnabled(e:Env=process.env):boolean{
  return rewardPricingV2Enabled(e);
}

export const MAX_BOX_PRIZES=12;
export const MAX_PRIZE_WEIGHT=10000;

export type BoxPrize=Readonly<{
  rewardId:number;prizeItemId:number;weight:number;expiresAfterDays:number|null;
  nameAr:string;kind:WebsiteRewardKind;discountPercent:number|null;
}>;

const whole=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;

/** Weighted pick. drawIndex must return a whole number in [0,total). Returns null when nothing can be drawn. */
export function pickPrize<T extends {weight:number}>(prizes:readonly T[],drawIndex:(total:number)=>number):T|null{
  if(prizes.length===0||prizes.length>MAX_BOX_PRIZES)return null;
  if(prizes.some(p=>!whole(p.weight,1,MAX_PRIZE_WEIGHT)))return null;
  const total=prizes.reduce((s,p)=>s+p.weight,0);
  const n=drawIndex(total);
  if(!whole(n,0,total-1))throw Error('BOX_DRAW_OUT_OF_RANGE');
  let left=n;
  for(const p of prizes){if(left<p.weight)return p;left-=p.weight;}
  return null;
}

/** Each prize's chance in percent, rounded to one decimal, for the website and the admin. */
export function chancesOf<T extends {weight:number}>(prizes:readonly T[]):number[]{
  const total=prizes.reduce((s,p)=>s+(whole(p.weight,1,MAX_PRIZE_WEIGHT)?p.weight:0),0);
  return prizes.map(p=>total>0&&whole(p.weight,1,MAX_PRIZE_WEIGHT)?Math.round(p.weight*1000/total)/10:0);
}

const coins=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>0&&
  v<=Number.MAX_SAFE_INTEGER/100&&Number(v.toFixed(2))===v;

/** Arabic reason why a box definition cannot be saved, or null. */
export function boxProblem(d:Readonly<{priceCoins:unknown;priceGems?:unknown;stockQuantity:unknown;unlimitedStock?:unknown;expiresAfterDays?:unknown}>):string|null{
  if(!coins(d.priceCoins))return 'سعر الصندوق لازم يكون كوينز أكتر من صفر';
  if(d.priceGems!==undefined&&d.priceGems!==0&&d.priceGems!==null)return 'الصندوق بيتفتح بالكوينز بس، من غير جواهر';
  if(d.unlimitedStock===true)return 'الصندوق لازم يبقى ليه عدد محدد';
  if(!whole(d.stockQuantity,0,100000))return 'عدد الصناديق لازم يكون رقم صحيح من 0 لـ 100000';
  if(d.expiresAfterDays!==undefined&&d.expiresAfterDays!==null&&!whole(d.expiresAfterDays,1,3650))
    return 'مدة صلاحية الجايزة لازم تكون من يوم لـ 3650 يوم';
  return null;
}

export type PrizeInput=Readonly<{rewardItemId:unknown;weight:unknown}>;
/** Arabic reason why a prize list cannot be saved, or null. eligible = reward ids that can be prizes. */
export function prizesProblem(list:readonly PrizeInput[],eligible:ReadonlySet<number>):string|null{
  if(!Array.isArray(list)||list.length===0)return 'الصندوق لازم يبقى فيه جايزة واحدة على الأقل';
  if(list.length>MAX_BOX_PRIZES)return `أقصى عدد جوايز في الصندوق ${MAX_BOX_PRIZES}`;
  const seen=new Set<number>();
  for(const p of list){
    if(!whole(p.rewardItemId,1,2147483647)||!eligible.has(p.rewardItemId))
      return 'كل جايزة لازم تكون مكافأة شغالة (خدمة مجانية أو خصم على خدمة) وليها عدد';
    if(seen.has(p.rewardItemId))return 'نفس المكافأة متكررة في الصندوق';
    seen.add(p.rewardItemId);
    if(!whole(p.weight,1,MAX_PRIZE_WEIGHT))return `وزن الجايزة لازم يكون رقم صحيح من 1 لـ ${MAX_PRIZE_WEIGHT}`;
  }
  return null;
}
