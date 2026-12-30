import {describe,expect,it,vi} from 'vitest';
vi.mock('server-only',()=>({}));
import {APPROVED_PRIZES,APPROVED_BOX} from '../../../scripts/cut-club/mystery-box-setup-admin';
import {boxProblem,prizesProblem,chancesOf} from './mysteryBox';
import {websiteRewardProblem} from './rewardPricingV2';

describe('owner-approved mystery box numbers (2026-12-24)',()=>{
  it('are 150 coins, 50 boxes, and chances 60/20/15/4/1 with two free proteins',()=>{
    expect(APPROVED_BOX).toMatchObject({priceCoins:150,stockQuantity:50,isActive:true});
    expect(boxProblem({...APPROVED_BOX,priceGems:0,unlimitedStock:false})).toBeNull();
    expect(chancesOf(APPROVED_PRIZES)).toEqual([60,20,15,4,1]);
    expect(APPROVED_PRIZES.find(p=>p.code==='BOXP-FREE-PROTEIN')).toMatchObject({stock:2,itemType:'FREE_SERVICE'});
  });
  it('are valid prize-only rewards and a valid prize list',()=>{
    for(const p of APPROVED_PRIZES)
      expect(websiteRewardProblem({itemType:p.itemType,value:p.value,serviceId:7,priceCoins:0,priceGems:0},{allowPrizeOnly:true})).toBeNull();
    const ids=APPROVED_PRIZES.map((_,i)=>i+1);
    expect(prizesProblem(APPROVED_PRIZES.map((p,i)=>({rewardItemId:ids[i],weight:p.weight})),new Set(ids))).toBeNull();
  });
});
