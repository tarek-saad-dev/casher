import {beforeEach,describe,expect,it,vi} from 'vitest';
import {purchaseRewardWithVerifiedSession} from '@/lib/cut-club/stagingRewardSettlement';
import type {PurchaseReceipt,RewardPurchasePort,RewardPurchaseTransaction,StoredPurchaseCommand,RewardItemForPurchase} from '@/lib/cut-club/stagingRewardSettlement';
const m=vi.hoisted(()=>({session:vi.fn()}));
vi.mock('@/lib/cut-club/memberOtp',()=>({getCutClubSession:m.session}));
const tenantId='c9413a3e-dc87-4a70-bc6e-d00d76f9066b';

type Item=RewardItemForPurchase;
const items:Record<number,Item>={
  1:{itemId:1,priceCoins:90,priceGems:0,isActive:true,requiresTierRank:1,unlimitedStock:false,expiresAfterDays:30},
  2:{itemId:2,priceCoins:200,priceGems:1,isActive:true,requiresTierRank:1,unlimitedStock:false,expiresAfterDays:30},
  3:{itemId:3,priceCoins:0,priceGems:2,isActive:true,requiresTierRank:1,unlimitedStock:false,expiresAfterDays:null},
};
/** In-memory port that keeps every write of a transaction or none of them, like SQL Server. */
class Store implements RewardPurchasePort{
  coins=500;earned=3;spent=0;stock:Record<number,number>={1:5,2:5,3:5};ledger:number[]=[];vouchers=0;
  commands=new Map<string,StoredPurchaseCommand>();gemsReadable=true;
  private tail:Promise<unknown>=Promise.resolve();
  async serializable<T>(work:(tx:RewardPurchaseTransaction)=>Promise<T>):Promise<T>{
    const run=async()=>{
      const p={coins:this.coins,spent:this.spent,stock:{...this.stock},ledger:[...this.ledger],vouchers:this.vouchers,commands:new Map(this.commands)};
      const store=this;
      const tx:RewardPurchaseTransaction={
        async lockMember(){return true;},
        async authorizeSession(){return true;},
        async findCommand(_o,k){return p.commands.get(k)??null;},
        async findPublishedItem(_o,id){return items[id]??null;},
        async lockMemberBalance(){return {clientLoyaltyId:100,balanceCoins:p.coins,tierRank:1};},
        ...(store.gemsReadable?{async lockMemberGems(){return {earned:store.earned,spent:p.spent};}}:{}),
        async reserveOneStock(_o,id){if(p.stock[id]<1)return false;p.stock[id]--;return true;},
        async debitCoins(_o,_l,amount){if(p.coins<amount)return null;const before=p.coins;p.coins-=amount;return {before,after:p.coins};},
        async createLedger(_o,i){p.ledger.push(-i.priceCoins);return true;},
        async createOwnedVoucher(){p.vouchers++;return p.vouchers;},
        async recordCommand(_o,k,r:PurchaseReceipt){p.commands.set(k,{itemId:r.itemId,receipt:r});p.spent+=r.gemsCharged??0;return true;},
      };
      const result=await work(tx);
      Object.assign(this,{coins:p.coins,spent:p.spent,stock:p.stock,ledger:p.ledger,vouchers:p.vouchers,commands:p.commands});
      return result;
    };
    const next=this.tail.then(run,run);this.tail=next.catch(()=>null);return next;
  }
}
let store:Store;
const buy=(itemId:number,expectedCoins:number,expectedGems:number|undefined,key='KEY_V2_PURCHASE_000000001')=>purchaseRewardWithVerifiedSession({
  enabled:true,trustedTenantId:tenantId,trustedBranchId:1,cookieToken:'A'.repeat(43),nowSeconds:1_900_000_000,
  itemId,idempotencyKey:key,expectedCoins,expectedGems,stageReady:async()=>true,verifyOwnedCustomerAndBranch:async()=>true,port:store,
});
beforeEach(()=>{
  store=new Store();
  m.session.mockResolvedValue({tenantId,legacyClientId:42,linkStatus:'ACTIVE',accountId:'11111111-1111-4111-8111-111111111111'});
});
describe('rewards v2 settlement: coins, gems or both',()=>{
  it('sells a coins-only discount reward exactly as before, with no gems on the receipt',async()=>{
    const r=await buy(1,90,0);
    expect(r).toMatchObject({ok:true,replayed:false,receipt:{coinsCharged:90,balanceAfter:410}});
    if(!r.ok)throw Error();
    expect(r.receipt.gemsCharged).toBeUndefined();
    expect(store).toMatchObject({coins:410,spent:0,vouchers:1,ledger:[-90]});
  });
  it('charges coins and gems together in one purchase',async()=>{
    const r=await buy(2,200,1);
    expect(r).toMatchObject({ok:true,receipt:{coinsCharged:200,balanceAfter:300,gemsCharged:1,gemsAfter:2}});
    expect(store).toMatchObject({coins:300,spent:1,vouchers:1,ledger:[-200]});
  });
  it('sells a gems-only reward without touching coins or the coins ledger',async()=>{
    const r=await buy(3,0,2);
    expect(r).toMatchObject({ok:true,receipt:{coinsCharged:0,balanceAfter:500,gemsCharged:2,gemsAfter:1}});
    expect(store).toMatchObject({coins:500,spent:2,vouchers:1,ledger:[]});
  });
  it('refuses when the customer has fewer gems left than the price, charging nothing',async()=>{
    store.spent=2; // earned 3, spent 2: one gem left
    expect(await buy(3,0,2)).toEqual({ok:false,reason:'unavailable'});
    expect(store).toMatchObject({coins:500,spent:2,vouchers:0,stock:{3:5}});
  });
  it('treats more spent than earned (a reversed referral) as zero gems left',async()=>{
    store.earned=1;store.spent=2;
    expect(await buy(2,200,1)).toEqual({ok:false,reason:'unavailable'});
    expect(store.coins).toBe(500);
  });
  it('refuses a changed or missing gems price, so the customer always pays what they agreed to',async()=>{
    expect(await buy(2,200,0)).toEqual({ok:false,reason:'unavailable'});
    expect(await buy(2,200,undefined)).toEqual({ok:false,reason:'unavailable'});
    expect(await buy(2,200,2)).toEqual({ok:false,reason:'unavailable'});
    expect(await buy(1,90,1)).toEqual({ok:false,reason:'unavailable'});
    expect(await buy(3,0,0)).toEqual({ok:false,reason:'unavailable'});
    expect(await buy(3,0,1.5)).toEqual({ok:false,reason:'unavailable'});
    expect(store).toMatchObject({coins:500,spent:0,vouchers:0});
  });
  it('refuses a gems price on a port that cannot read gems',async()=>{
    store.gemsReadable=false;
    expect(await buy(3,0,2)).toEqual({ok:false,reason:'unavailable'});
    expect((await buy(1,90,0,'KEY_V2_PURCHASE_000000009')).ok).toBe(true);
  });
  it('replays the same purchase without spending gems twice, and refuses the key with another gems price',async()=>{
    const first=await buy(2,200,1);
    const again=await buy(2,200,1);
    expect(again).toMatchObject({ok:true,replayed:true});
    expect(store).toMatchObject({coins:300,spent:1,vouchers:1});
    expect(first.ok).toBe(true);
    expect(await buy(2,200,0)).toEqual({ok:false,reason:'unavailable'});
  });
  it('lets only one of many concurrent purchases spend the last gems',async()=>{
    store.earned=2;
    const results=await Promise.all(Array.from({length:5},(_,i)=>buy(3,0,2,'KEY_V2_RACE_00000000000'+i)));
    expect(results.filter(r=>r.ok)).toHaveLength(1);
    expect(store).toMatchObject({spent:2,vouchers:1,coins:500});
  });
});
