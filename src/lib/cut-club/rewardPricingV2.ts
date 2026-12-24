/**
 * CUT CLUB rewards v2 (owner, 2026-12-23): rewards are not only free services.
 * A reward can be a percentage discount on one service, and its price can be
 * Coins, Gems or both. Default closed behind CUT_CLUB_REWARD_PRICING_V2_ENABLED.
 * While it is off nothing reads or writes the v2 columns (DRVO migration 050).
 *
 * Gems spending: every website purchase stores the gems it spent on its receipt
 * (CutClubRewardCommand.GemsCharged). Available gems are the gems earned minus the
 * gems spent, never below zero. Tiers keep counting gems EARNED, so spending gems
 * never lowers a customer's tier.
 */
export type Env=Readonly<Record<string,string|undefined>>;
export function rewardPricingV2Enabled(e:Env=process.env):boolean{
  return e.CUT_CLUB_REWARD_PRICING_V2_ENABLED==='true';
}

/** Reward kinds the website sells. FREE_SERVICE = 100% off one service line. */
export const WEBSITE_REWARD_KINDS=['FREE_SERVICE','DISCOUNT_PERCENT'] as const;
export type WebsiteRewardKind=typeof WEBSITE_REWARD_KINDS[number];
export const MAX_PRICE_GEMS=1000;
export const MIN_DISCOUNT_PERCENT=1;
export const MAX_DISCOUNT_PERCENT=99;

const coins=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&
  v<=Number.MAX_SAFE_INTEGER/100&&Number(v.toFixed(2))===v;
const gems=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=MAX_PRICE_GEMS;

export function isWebsiteRewardKind(t:unknown):t is WebsiteRewardKind{
  return typeof t==='string'&&(WEBSITE_REWARD_KINDS as readonly string[]).includes(t);
}

/** A discount reward's percent, or null when the stored value is not a whole 1..99. */
export function discountPercentOf(value:unknown):number|null{
  return typeof value==='number'&&Number.isSafeInteger(value)&&value>=MIN_DISCOUNT_PERCENT&&value<=MAX_DISCOUNT_PERCENT?value:null;
}

export type RewardDefinition=Readonly<{
  itemType:unknown;value:unknown;serviceId:unknown;priceCoins:unknown;priceGems:unknown;
}>;
/**
 * Arabic reason why a reward cannot be sold on the website, or null when it can.
 * Used by the admin form and the API so a reward is never created that the
 * cashier could not apply.
 */
export function websiteRewardProblem(d:RewardDefinition,opts:Readonly<{allowPrizeOnly?:boolean}>={}):string|null{
  if(!isWebsiteRewardKind(d.itemType))return null; // other kinds stay admin-only and are never sold online
  if(!Number.isSafeInteger(d.serviceId)||(d.serviceId as number)<1)return 'اختار الخدمة اللي المكافأة بتتطبق عليها';
  if(!coins(d.priceCoins))return 'سعر الكوينز لازم يكون رقم صحيح أو بكسرين عشريين';
  if(!gems(d.priceGems))return `سعر الجواهر لازم يكون رقم صحيح من 0 لـ ${MAX_PRICE_GEMS}`;
  // With the mystery box on, a reward with no price is a box prize only: it is never sold on its own.
  if((d.priceCoins as number)<=0&&(d.priceGems as number)<=0&&opts.allowPrizeOnly!==true)return 'المكافأة لازم يبقى ليها سعر: كوينز أو جواهر أو الاتنين';
  if(d.itemType==='DISCOUNT_PERCENT'&&discountPercentOf(d.value)===null)
    return `نسبة الخصم لازم تكون رقم صحيح من ${MIN_DISCOUNT_PERCENT} لـ ${MAX_DISCOUNT_PERCENT}`;
  return null;
}

/** Gems the customer can spend now. A reversed referral can leave spent above earned: then zero. */
export function availableGems(earned:number,spent:number):number{
  if(!Number.isSafeInteger(earned)||!Number.isSafeInteger(spent)||earned<0||spent<0)throw Error('GEM_RECORD_INCONSISTENT');
  return Math.max(0,earned-spent);
}

/** Short Arabic label for what the reward gives, for the website, the POS and the admin list. */
export function rewardEffectLabel(kind:string,percent:number|null,serviceName?:string|null):string{
  const on=serviceName?` على ${serviceName}`:'';
  if(kind==='DISCOUNT_PERCENT'&&percent!==null)return `خصم ${percent}%${on}`;
  if(kind==='FREE_SERVICE')return serviceName?`${serviceName} مجانًا`:'خدمة مجانية';
  return '';
}
