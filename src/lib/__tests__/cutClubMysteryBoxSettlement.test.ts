import {beforeEach,describe,expect,it,vi} from 'vitest';
import {purchaseRewardWithVerifiedSession,cryptoDrawIndex} from '@/lib/cut-club/stagingRewardSettlement';
import type {PurchaseReceipt,RewardPurchasePort,RewardPurchaseTransaction,StoredPurchaseCommand,RewardItemForPurchase} from '@/lib/cut-club/stagingRewardSettlement';
import type {BoxPrize} from '@/lib/cut-club/mysteryBox';
const m=vi.hoisted(()=>({session:vi.fn()}));
vi.mock('@/lib/cut-club/memberOtp',()=>({getCutClubSession:m.session}));
const tenantId='c9413a3e-dc87-4a70-bc6e-d00d76f9066b';

const BOX=50;
const items:Record<number,RewardItemForPurchase>={
  [BOX]:{itemId:BOX,priceCoins:60,priceGems:0,isActive:true,requiresTierRank:1,unlimitedStock:false,expiresAfterDays:14,isMysteryBox:true},
  51:{itemId:51,priceCoins:60,priceGems:1,isActive:true,requiresTierRank:1,unlimitedStock:false,expiresAfterDays:14,isMysteryBox:true},
};
const prizeDefs:BoxPrize[]=[
  {rewardId:1,prizeItemId:31,weight:60,expiresAfterDays:30,nameAr:'خصم 20% على الفيد',kind:'DISCOUNT_PERCENT',discountPercent:20},
  {rewardId:2,prizeItemId:32,weight:30,expiresAfterDays:null,nameAr:'خصم 50% على الفيد',kind:'DISCOUNT_PERCENT',discountPercent:50},
  {rewardId:3,prizeItemId:33,weight:10,expiresAfterDays:30,nameAr:'بروتين مجانًا',kind:'FREE_SERVICE',discountPercent:null},
];
type Voucher={itemId:number;priceCoins:number;expiresAt:Date|null};
/** In-memory port that keeps every write of a transaction or none of them, like SQL Server. */
class Store implements RewardPurchasePort{
  coins=500;stock:Record<number,number>={[BOX]:3,51:3,31:5,32:5,33:1};ledger:number[]=[];vouchers:Voucher[]=[];
  commands=new Map<string,StoredPurchaseCommand>();boxReadable=true;
  private tail:Promise<unknown>=Promise.resolve();
  async serializable<T>(work:(tx:RewardPurchaseTransaction)=>Promise<T>):Promise<T>{
    const run=async()=>{
      const p={coins:this.coins,stock:{...this.stock},ledger:[...this.ledger],vouchers:[...this.vouchers],commands:new Map(this.commands)};
      const tx:RewardPurchaseTransaction={
        async lockMember(){return true;},
        async authorizeSession(){return true;},
        async findCommand(_o,k){return p.commands.get(k)??null;},
        async findPublishedItem(_o,id){return items[id]??null;},
        async lockMemberBalance(){return {clientLoyaltyId:100,balanceCoins:p.coins,tierRank:1};},
        async lockMemberGems(){return {earned:5,spent:0};},
        ...(this.boxReadable?{async lockBoxPrizes(){return prizeDefs.filter(x=>p.stock[x.prizeItemId]>0);}}:{}),
        async reserveOneStock(_o,id){if(!(p.stock[id]>0))return false;p.stock[id]--;return true;},
        async debitCoins(_o,_l,amount){if(p.coins<amount)return null;const before=p.coins;p.coins-=amount;return {before,after:p.coins};},
        async createLedger(_o,i){p.ledger.push(-i.priceCoins);return true;},
        async createOwnedVoucher(_o,v){p.vouchers.push({itemId:v.itemId,priceCoins:v.priceCoins,expiresAt:v.expiresAt});return p.vouchers.length;},
        async recordCommand(_o,k,r:PurchaseReceipt){p.commands.set(k,{itemId:r.itemId,receipt:r});return true;},
      };
      const result=await work(tx);
      Object.assign(this,p);
      return result;
    };
    const next=this.tail.then(run,run);this.tail=next.catch(()=>null);return next;
  }
}
let store:Store;
const open=(draw:number|((t:number)=>number),key='KEY_MYSTERY_BOX_00000001',itemId=BOX,expectedCoins=60,expectedGems?:number)=>purchaseRewardWithVerifiedSession({
  enabled:true,trustedTenantId:tenantId,trustedBranchId:1,cookieToken:'A'.repeat(43),nowSeconds:1_900_000_000,
  itemId,idempotencyKey:key,expectedCoins,expectedGems,stageReady:async()=>true,verifyOwnedCustomerAndBranch:async()=>true,port:store,
  drawIndex:typeof draw==='number'?()=>draw:draw,
});
beforeEach(()=>{
  store=new Store();
  m.session.mockResolvedValue({tenantId,legacyClientId:42,linkStatus:'ACTIVE',accountId:'11111111-1111-4111-8111-111111111111'});
});

describe('mystery box settlement',()=>{
  it('charges the box price in coins and gives a voucher for the prize drawn',async()=>{
    const r=await open(75); // 60 + 30 weights: 75 lands on the 50% prize
    expect(r).toMatchObject({ok:true,replayed:false,receipt:{itemId:BOX,coinsCharged:60,balanceAfter:440,
      prize:{itemId:32,nameAr:'خصم 50% على الفيد',kind:'DISCOUNT_PERCENT',discountPercent:50}}});
    expect(store.ledger).toEqual([-60]);
    expect(store.vouchers).toHaveLength(1);
    expect(store.vouchers[0]).toMatchObject({itemId:32,priceCoins:60});
    // Box and prize stock both go down by one.
    expect(store.stock).toMatchObject({[BOX]:2,32:4,31:5,33:1});
  });
  it("uses the prize's own expiry, else the box's",async()=>{
    await open(0,'KEY_MYSTERY_BOX_00000001');
    expect(store.vouchers[0].expiresAt?.toISOString()).toBe(new Date((1_900_000_000+30*86400)*1000).toISOString());
    await open(75,'KEY_MYSTERY_BOX_00000002');
    expect(store.vouchers[1].expiresAt?.toISOString()).toBe(new Date((1_900_000_000+14*86400)*1000).toISOString());
  });
  it('draws only from prizes in stock, so an empty prize is never given',async()=>{
    expect(await open(95,'KEY_MYSTERY_BOX_00000001')).toMatchObject({ok:true,receipt:{prize:{itemId:33}}});
    expect(store.stock[33]).toBe(0);
    // The free protein is gone: the next draw asks for a total of 90 and can only give the two discounts.
    let asked=0;
    const next=await open(t=>{asked=t;return t-1;},'KEY_MYSTERY_BOX_00000002');
    expect(asked).toBe(90);
    expect(next).toMatchObject({ok:true,receipt:{prize:{itemId:32}}});
  });
  it('refuses a box with no prize in stock and charges nothing, so every opening wins',async()=>{
    store.stock={...store.stock,31:0,32:0,33:0};
    expect(await open(0)).toEqual({ok:false,reason:'unavailable'});
    expect(store).toMatchObject({coins:500,ledger:[],vouchers:[]});
    expect(store.stock[BOX]).toBe(3);
  });
  it('refuses when the box is sold out',async()=>{
    store.stock[BOX]=0;
    expect(await open(0)).toEqual({ok:false,reason:'unavailable'});
    expect(store.coins).toBe(500);
  });
  it('refuses a box priced in gems, even with the gems price agreed',async()=>{
    expect(await open(0,'KEY_MYSTERY_BOX_00000001',51,60,1)).toEqual({ok:false,reason:'unavailable'});
    expect(store).toMatchObject({coins:500,vouchers:[]});
  });
  it('refuses a box on a port that cannot read prizes',async()=>{
    store.boxReadable=false;
    expect(await open(0)).toEqual({ok:false,reason:'unavailable'});
    expect(store.coins).toBe(500);
  });
  it('refuses when the customer has too few coins or agreed to another price',async()=>{
    store.coins=59;
    expect(await open(0)).toEqual({ok:false,reason:'unavailable'});
    store.coins=500;
    expect(await open(0,'KEY_MYSTERY_BOX_00000001',BOX,50)).toEqual({ok:false,reason:'unavailable'});
    expect(store.vouchers).toEqual([]);
  });
  it('rolls everything back when the draw source fails',async()=>{
    expect(await open(()=>{throw Error('rng');})).toEqual({ok:false,reason:'unavailable'});
    expect(await open(100)).toEqual({ok:false,reason:'unavailable'}); // outside [0,100)
    expect(store).toMatchObject({coins:500,ledger:[],vouchers:[],stock:{[BOX]:3,31:5,32:5,33:1}});
  });
  it('replays the same key with the same prize and never draws or charges again',async()=>{
    const first=await open(0);
    const again=await open(99);
    expect(again).toMatchObject({ok:true,replayed:true,receipt:{prize:{itemId:31}}});
    if(!first.ok||!again.ok)throw Error();
    expect(again.receipt).toEqual(first.receipt);
    expect(store).toMatchObject({coins:440,ledger:[-60]});
    expect(store.vouchers).toHaveLength(1);
  });
  it('serializes two openings so the last free protein goes to one of them only',async()=>{
    const last=(t:number)=>t-1; // always the last prize in stock
    const [a,b]=await Promise.all([open(last,'KEY_MYSTERY_BOX_00000001'),open(last,'KEY_MYSTERY_BOX_00000002')]);
    const prizes=[a,b].map(r=>r.ok?r.receipt.prize?.itemId:null);
    expect(prizes.filter(x=>x===33)).toHaveLength(1);
    expect(prizes).toContain(32);
    expect(store.stock[33]).toBe(0);
    expect(store.coins).toBe(380);
  });
  it('a reward that is not a box carries no prize',async()=>{
    items[60]={itemId:60,priceCoins:40,priceGems:0,isActive:true,requiresTierRank:1,unlimitedStock:false,expiresAfterDays:null};
    store.stock[60]=2;
    const r=await open(0,'KEY_MYSTERY_BOX_00000001',60,40);
    expect(r.ok&&r.receipt.prize).toBeFalsy();
    expect(store.vouchers[0].itemId).toBe(60);
  });
});

describe('default draw source',()=>{
  it('returns whole numbers inside the range and refuses a bad total',()=>{
    for(let i=0;i<200;i++){const n=cryptoDrawIndex(7);expect(Number.isSafeInteger(n)&&n>=0&&n<7).toBe(true);}
    expect(()=>cryptoDrawIndex(0)).toThrow();
    expect(()=>cryptoDrawIndex(1.5)).toThrow();
    expect(()=>cryptoDrawIndex(120001)).toThrow();
  });
});
