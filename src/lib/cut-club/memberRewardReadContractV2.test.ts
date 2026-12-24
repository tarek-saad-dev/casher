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

const box={id:50,nameAr:'صندوق المفاجأة',nameEn:'Mystery box',description:'',priceCoins:60,stockState:'available',
  expiresAfterDays:14,canAfford:true,purchaseAvailable:true,prizes:[
    {nameAr:'خصم 20% على الفيد',kind:'DISCOUNT_PERCENT',discountPercent:20,chancePercent:60},
    {nameAr:'بروتين مجانًا',kind:'FREE_SERVICE',discountPercent:null,chancePercent:1},
  ]};
describe('production reward catalog contract with the mystery box',()=>{
  const root={ok:true,balance:100,gemBalance:3,purchaseEnabled:true,items:[v2]};
  it('passes boxes with their prizes and chances through only alongside rewards v2',()=>{
    const r=parse({...root,boxes:[box]});
    expect(r.boxes?.[0]).toMatchObject({id:50,priceCoins:60,purchaseAvailable:true,prizes:[{chancePercent:60},{kind:'FREE_SERVICE'}]});
    expect(parse(root)).not.toHaveProperty('boxes');
    expect(()=>parse({ok:true,balance:100,purchaseEnabled:true,items:[base],boxes:[box]})).toThrow();
  });
  it('refuses inconsistent boxes',()=>{
    const bad=(b:Record<string,unknown>,r:Record<string,unknown>={})=>()=>parse({...root,...r,boxes:[b]});
    expect(bad({...box,priceCoins:0,canAfford:true})).toThrow();
    expect(bad({...box,priceGems:1})).toThrow(); // no extra keys: a box never has a gems price
    expect(bad({...box,prizes:[]})).toThrow(); // offered with nothing to win
    expect(bad({...box,canAfford:false})).toThrow();
    expect(bad({...box,priceCoins:200,canAfford:false})).toThrow(); // offered without enough coins
    expect(bad({...box,id:21})).toThrow(); // same id as a reward
    expect(bad({...box,prizes:[{...box.prizes[0],discountPercent:100}]})).toThrow();
    expect(bad({...box,prizes:[{...box.prizes[0],chancePercent:101}]})).toThrow();
    expect(bad({...box,prizes:[{...box.prizes[0],code:'X'}]})).toThrow();
    expect(bad(box,{purchaseEnabled:false,gemBalance:null})).toThrow();
  });
  it('shows a sold-out box with no prizes but never offers it',()=>{
    const r=parse({...root,boxes:[{...box,stockState:'out_of_stock',prizes:[],purchaseAvailable:false}]});
    expect(r.boxes?.[0].purchaseAvailable).toBe(false);
  });
});
