import {describe,expect,it} from 'vitest';
import {mysteryBoxEnabled,mysteryBoxAdminEnabled,pickPrize,chancesOf,boxProblem,prizesProblem,MAX_BOX_PRIZES} from './mysteryBox';

describe('mystery box switch',()=>{
  it('is on only with its own flag and rewards v2 both on',()=>{
    expect(mysteryBoxEnabled({})).toBe(false);
    expect(mysteryBoxEnabled({CUT_CLUB_MYSTERY_BOX_ENABLED:'true'})).toBe(false);
    expect(mysteryBoxEnabled({CUT_CLUB_REWARD_PRICING_V2_ENABLED:'true'})).toBe(false);
    expect(mysteryBoxEnabled({CUT_CLUB_REWARD_PRICING_V2_ENABLED:'true',CUT_CLUB_MYSTERY_BOX_ENABLED:'1'})).toBe(false);
    expect(mysteryBoxEnabled({CUT_CLUB_REWARD_PRICING_V2_ENABLED:'true',CUT_CLUB_MYSTERY_BOX_ENABLED:'true'})).toBe(true);
  });
  it('lets the admin set up boxes with rewards v2 on, before customers can see them',()=>{
    expect(mysteryBoxAdminEnabled({})).toBe(false);
    expect(mysteryBoxAdminEnabled({CUT_CLUB_MYSTERY_BOX_ENABLED:'true'})).toBe(false);
    expect(mysteryBoxAdminEnabled({CUT_CLUB_REWARD_PRICING_V2_ENABLED:'true'})).toBe(true);
  });
});

describe('weighted pick',()=>{
  const prizes=[{id:'a',weight:60},{id:'b',weight:30},{id:'c',weight:9},{id:'d',weight:1}];
  it('gives every prize exactly its weight out of the total, over every possible draw',()=>{
    const seen:Record<string,number>={};
    for(let n=0;n<100;n++){const p=pickPrize(prizes,()=>n)!;seen[p.id]=(seen[p.id]??0)+1;}
    expect(seen).toEqual({a:60,b:30,c:9,d:1});
  });
  it('asks the draw for a number below the total weight',()=>{
    let asked=0;pickPrize(prizes,t=>{asked=t;return 0;});
    expect(asked).toBe(100);
  });
  it('refuses a draw outside the range instead of guessing',()=>{
    expect(()=>pickPrize(prizes,()=>100)).toThrow('BOX_DRAW_OUT_OF_RANGE');
    expect(()=>pickPrize(prizes,()=>-1)).toThrow('BOX_DRAW_OUT_OF_RANGE');
    expect(()=>pickPrize(prizes,()=>1.5)).toThrow('BOX_DRAW_OUT_OF_RANGE');
  });
  it('draws nothing from an empty, oversized or badly weighted list',()=>{
    expect(pickPrize([],()=>0)).toBeNull();
    expect(pickPrize(Array.from({length:MAX_BOX_PRIZES+1},()=>({weight:1})),()=>0)).toBeNull();
    expect(pickPrize([{weight:0}],()=>0)).toBeNull();
    expect(pickPrize([{weight:2.5}],()=>0)).toBeNull();
    expect(pickPrize([{weight:10001}],()=>0)).toBeNull();
  });
});

describe('chances shown to customers and the admin',()=>{
  it('rounds each chance to one decimal and leaves out prizes that cannot be drawn',()=>{
    expect(chancesOf([{weight:60},{weight:30},{weight:9},{weight:1}])).toEqual([60,30,9,1]);
    expect(chancesOf([{weight:2},{weight:1}])).toEqual([66.7,33.3]);
    expect(chancesOf([{weight:3},{weight:0},{weight:1}])).toEqual([75,0,25]);
    expect(chancesOf([])).toEqual([]);
  });
});

describe('admin validation',()=>{
  it('accepts a coins-only box with counted stock',()=>{
    expect(boxProblem({priceCoins:60,priceGems:0,stockQuantity:50,unlimitedStock:false,expiresAfterDays:30})).toBeNull();
    expect(boxProblem({priceCoins:60,stockQuantity:0,expiresAfterDays:null})).toBeNull();
  });
  it('refuses a free box, a gems price, unlimited or bad stock and a bad expiry',()=>{
    expect(boxProblem({priceCoins:0,stockQuantity:5})).toMatch(/كوينز/);
    expect(boxProblem({priceCoins:60.123,stockQuantity:5})).toMatch(/كوينز/);
    expect(boxProblem({priceCoins:60,priceGems:1,stockQuantity:5})).toMatch(/جواهر/);
    expect(boxProblem({priceCoins:60,stockQuantity:5,unlimitedStock:true})).toMatch(/عدد/);
    expect(boxProblem({priceCoins:60,stockQuantity:-1})).toMatch(/عدد/);
    expect(boxProblem({priceCoins:60,stockQuantity:5,expiresAfterDays:0})).toMatch(/صلاحية/);
  });
  const eligible=new Set([31,32,33]);
  it('accepts prizes that are eligible rewards with whole weights',()=>{
    expect(prizesProblem([{rewardItemId:31,weight:60},{rewardItemId:32,weight:1}],eligible)).toBeNull();
  });
  it('refuses an empty list, unknown or repeated rewards and bad weights',()=>{
    expect(prizesProblem([],eligible)).toMatch(/جايزة واحدة/);
    expect(prizesProblem([{rewardItemId:99,weight:1}],eligible)).toMatch(/مكافأة شغالة/);
    expect(prizesProblem([{rewardItemId:31,weight:1},{rewardItemId:31,weight:2}],eligible)).toMatch(/متكررة/);
    expect(prizesProblem([{rewardItemId:31,weight:0}],eligible)).toMatch(/وزن/);
    expect(prizesProblem([{rewardItemId:31,weight:1.5}],eligible)).toMatch(/وزن/);
    expect(prizesProblem([{rewardItemId:'31',weight:1}],eligible)).toMatch(/مكافأة شغالة/);
  });
});
