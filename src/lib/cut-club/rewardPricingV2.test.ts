import {describe,expect,it} from 'vitest';
import {availableGems,discountPercentOf,rewardEffectLabel,rewardPricingV2Enabled,websiteRewardProblem} from './rewardPricingV2';

const def=(o:Record<string,unknown>)=>({itemType:'DISCOUNT_PERCENT',value:50,serviceId:22,priceCoins:90,priceGems:0,...o});
describe('CUT CLUB rewards v2 rules',()=>{
  it('is off unless the switch is exactly true',()=>{
    expect(rewardPricingV2Enabled({})).toBe(false);
    expect(rewardPricingV2Enabled({CUT_CLUB_REWARD_PRICING_V2_ENABLED:'1'})).toBe(false);
    expect(rewardPricingV2Enabled({CUT_CLUB_REWARD_PRICING_V2_ENABLED:'true'})).toBe(true);
  });
  it('accepts a discount on one service priced in coins, gems or both',()=>{
    expect(websiteRewardProblem(def({}))).toBeNull();
    expect(websiteRewardProblem(def({priceCoins:0,priceGems:2}))).toBeNull();
    expect(websiteRewardProblem(def({priceCoins:200,priceGems:1}))).toBeNull();
    expect(websiteRewardProblem(def({itemType:'FREE_SERVICE',value:null,priceCoins:50}))).toBeNull();
  });
  it('refuses rewards the cashier could not apply or that cost nothing',()=>{
    expect(websiteRewardProblem(def({serviceId:null}))).toMatch(/الخدمة/);
    expect(websiteRewardProblem(def({priceCoins:0,priceGems:0}))).toMatch(/سعر/);
    expect(websiteRewardProblem(def({priceGems:1.5}))).toMatch(/الجواهر/);
    expect(websiteRewardProblem(def({priceGems:1001}))).toMatch(/الجواهر/);
    expect(websiteRewardProblem(def({priceCoins:-1}))).toMatch(/الكوينز/);
    expect(websiteRewardProblem(def({priceCoins:10.555}))).toMatch(/الكوينز/);
    for(const value of [0,100,12.5,null,'50'])expect(websiteRewardProblem(def({value}))).toMatch(/نسبة الخصم/);
  });
  it('leaves other reward kinds to the admin, since the website never sells them',()=>{
    expect(websiteRewardProblem(def({itemType:'MYSTERY_BOX',serviceId:null,priceCoins:0}))).toBeNull();
  });
  it('reads a stored percent only when it is a whole 1..99',()=>{
    expect(discountPercentOf(50)).toBe(50);
    expect(discountPercentOf(50.0)).toBe(50);
    expect(discountPercentOf(99)).toBe(99);
    expect(discountPercentOf(100)).toBeNull();
    expect(discountPercentOf(20.5)).toBeNull();
    expect(discountPercentOf(null)).toBeNull();
  });
  it('counts gems left as earned minus spent, never below zero',()=>{
    expect(availableGems(5,2)).toBe(3);
    expect(availableGems(2,2)).toBe(0);
    // A referral was refunded after the gem was spent: nothing is taken back from the customer.
    expect(availableGems(1,2)).toBe(0);
    expect(()=>availableGems(-1,0)).toThrow();
    expect(()=>availableGems(1,0.5)).toThrow();
  });
  it('labels what a reward gives',()=>{
    expect(rewardEffectLabel('DISCOUNT_PERCENT',50,'البروتين')).toBe('خصم 50% على البروتين');
    expect(rewardEffectLabel('FREE_SERVICE',null,'فوطة سخنة')).toBe('فوطة سخنة مجانًا');
    expect(rewardEffectLabel('FREE_SERVICE',null)).toBe('خدمة مجانية');
  });
});

describe('prize-only rewards for the mystery box',()=>{
  it('refuses a reward with no price unless the mystery box allows a prize-only reward',()=>{
    const free={itemType:'DISCOUNT_PERCENT',value:20,serviceId:11,priceCoins:0,priceGems:0};
    expect(websiteRewardProblem(free)).toMatch(/سعر/);
    expect(websiteRewardProblem(free,{allowPrizeOnly:true})).toBeNull();
    // Everything else is still checked.
    expect(websiteRewardProblem({...free,serviceId:null},{allowPrizeOnly:true})).toMatch(/الخدمة/);
    expect(websiteRewardProblem({...free,value:150},{allowPrizeOnly:true})).toMatch(/نسبة/);
  });
});
