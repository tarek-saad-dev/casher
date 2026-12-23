import {describe,expect,it} from 'vitest';
import {productionRewardPurchaseScope} from './rewardPurchaseProductionPolicy';
const tenant='413d433e-f36b-1410-8820-009ec495c7e1';
const on={
  CUT_CLUB_REWARD_PURCHASE_PRODUCTION:'1',CUT_CLUB_REWARD_PURCHASE_PRODUCTION_DB:'last132',
  CUT_CLUB_REWARD_PURCHASE_PRODUCTION_BRANCH_ID:'1',CUT_CLUB_REWARD_PURCHASE_PRODUCTION_SCOPES:`${tenant}:1,${tenant}:3`,
};
describe('productionRewardPurchaseScope',()=>{
  it('admits only the full production configuration',()=>{
    expect(productionRewardPurchaseScope(tenant,on)).toEqual({tenant,branchId:1,db:'last132'});
    expect(productionRewardPurchaseScope(tenant.toUpperCase(),on)?.tenant).toBe(tenant);
  });
  it('stays closed by default and on any missing or wrong part',()=>{
    expect(productionRewardPurchaseScope(tenant,{})).toBeNull();
    expect(productionRewardPurchaseScope(tenant,{...on,CUT_CLUB_REWARD_PURCHASE_PRODUCTION:'true'})).toBeNull();
    expect(productionRewardPurchaseScope(null,on)).toBeNull();
    expect(productionRewardPurchaseScope('not-a-uuid',on)).toBeNull();
    expect(productionRewardPurchaseScope(tenant,{...on,CUT_CLUB_REWARD_PURCHASE_PRODUCTION_DB:'last132_agent'})).toBeNull();
    expect(productionRewardPurchaseScope(tenant,{...on,CUT_CLUB_REWARD_PURCHASE_PRODUCTION_DB:'last132;drop'})).toBeNull();
    expect(productionRewardPurchaseScope(tenant,{...on,CUT_CLUB_REWARD_PURCHASE_PRODUCTION_BRANCH_ID:'2'})).toBeNull();
    expect(productionRewardPurchaseScope(tenant,{...on,CUT_CLUB_REWARD_PURCHASE_PRODUCTION_BRANCH_ID:'01'})).toBeNull();
    expect(productionRewardPurchaseScope(tenant,{...on,CUT_CLUB_REWARD_PURCHASE_PRODUCTION_SCOPES:''})).toBeNull();
  });
  it('never runs together with the staging pilot',()=>{
    expect(productionRewardPurchaseScope(tenant,{...on,CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED:'true'})).toBeNull();
  });
});

import {parseProductionMemberRewardCatalogResponse} from './memberRewardReadContract';
describe('production catalog contract',()=>{
  const item={id:101,nameAr:'حلاقة',nameEn:'Cut',description:'',priceCoins:40,serviceId:22,stockState:'available',
    expiresAfterDays:null,canAfford:true,serviceMappingReady:true,purchaseAvailable:true};
  it('accepts new reward ids and per-item availability',()=>{
    const r=parseProductionMemberRewardCatalogResponse({ok:true,balance:100,purchaseEnabled:true,items:[item,{...item,id:102,stockState:'out_of_stock',purchaseAvailable:false}]});
    expect(r.items.map(i=>i.purchaseAvailable)).toEqual([true,false]);
  });
  it('never offers an item that is out of stock, unaffordable, unlinked or while purchase is off',()=>{
    for(const bad of [{...item,stockState:'out_of_stock'},{...item,priceCoins:500,canAfford:false},{...item,serviceMappingReady:false,serviceId:null}]){
      expect(()=>parseProductionMemberRewardCatalogResponse({ok:true,balance:100,purchaseEnabled:true,items:[bad]})).toThrow();
    }
    expect(()=>parseProductionMemberRewardCatalogResponse({ok:true,balance:100,purchaseEnabled:false,items:[item]})).toThrow();
    expect(()=>parseProductionMemberRewardCatalogResponse({ok:true,balance:null,purchaseEnabled:true,items:[]})).toThrow();
  });
});
