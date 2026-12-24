import {describe,expect,it,vi} from 'vitest';
vi.mock('server-only',()=>({}));
import {APPROVED_CATALOG} from '../../../scripts/cut-club/reward-catalog-setup-admin';
import {websiteRewardProblem} from './rewardPricingV2';

describe('owner-approved reward catalog (proposed 2026-12-23, published 2026-12-24)',()=>{
  it('has nine rewards that the website can sell and the cashier can apply',()=>{
    expect(APPROVED_CATALOG).toHaveLength(9);
    expect(new Set(APPROVED_CATALOG.map(r=>r.code)).size).toBe(9);
    for(const r of APPROVED_CATALOG){
      expect(websiteRewardProblem({itemType:r.itemType,value:r.value,serviceId:7,priceCoins:r.priceCoins,priceGems:r.priceGems})).toBeNull();
      expect(Number.isSafeInteger(r.stock)&&r.stock>0).toBe(true);
    }
  });
  it('keeps the two free services gem-priced',()=>{
    for(const r of APPROVED_CATALOG.filter(r=>r.itemType==='FREE_SERVICE'))expect(r.priceGems).toBeGreaterThan(0);
  });
});
