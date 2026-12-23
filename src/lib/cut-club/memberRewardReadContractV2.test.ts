import {describe,expect,it} from 'vitest';
import {parseProductionMemberRewardCatalogResponse as parse} from './memberRewardReadContract';
const base={id:21,nameAr:'خصم 50% على الحلاقة',nameEn:'50% off a haircut',description:'',priceCoins:90,serviceId:9,
  stockState:'available',expiresAfterDays:30,canAfford:true,serviceMappingReady:true,purchaseAvailable:true};
const v2={...base,kind:'DISCOUNT_PERCENT',discountPercent:50,priceGems:1,canAffordGems:true};
describe('production reward catalog contract with rewards v2',()=>{
  it('keeps today\'s shape when v2 is off and refuses stray v2 keys',()=>{
    expect(parse({ok:true,balance:100,purchaseEnabled:true,items:[base]}).items[0]).not.toHaveProperty('kind');
    expect(()=>parse({ok:true,balance:100,purchaseEnabled:true,items:[{...base,priceGems:1}]})).toThrow();
  });
  it('passes the gem balance, kind, percent and gems price through when v2 is on',()=>{
    const r=parse({ok:true,balance:100,gemBalance:3,purchaseEnabled:true,items:[v2]});
    expect(r).toMatchObject({gemBalance:3,items:[{kind:'DISCOUNT_PERCENT',discountPercent:50,priceGems:1,canAffordGems:true,purchaseAvailable:true}]});
  });
  it('allows a gems-only reward priced at zero coins',()=>{
    const r=parse({ok:true,balance:0,gemBalance:2,purchaseEnabled:true,
      items:[{...v2,priceCoins:0,canAfford:true,kind:'FREE_SERVICE',discountPercent:null,priceGems:2,canAffordGems:true}]});
    expect(r.items[0]).toMatchObject({priceCoins:0,priceGems:2});
  });
  it('refuses inconsistent v2 items',()=>{
    const bad=(item:Record<string,unknown>,root:Record<string,unknown>={})=>()=>parse({ok:true,balance:100,gemBalance:3,purchaseEnabled:true,items:[item],...root});
    expect(bad({...v2,discountPercent:100})).toThrow();
    expect(bad({...v2,kind:'FREE_SERVICE'})).toThrow();
    expect(bad({...v2,canAffordGems:false})).toThrow();
    expect(bad({...v2,priceGems:5,canAffordGems:false})).toThrow(); // still offered for purchase without enough gems
    expect(bad({...v2,priceCoins:0,priceGems:0,canAffordGems:true})).toThrow();
    expect(bad(v2,{gemBalance:null})).toThrow(); // purchase on without a gem balance
    expect(bad({...v2,kind:'MYSTERY_BOX'})).toThrow();
  });
});
