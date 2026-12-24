/** Portable read-only BFF contract. No SQL, session secrets or purchase capability. */
const invalid=():never=>{throw Error('INVALID_MEMBER_REWARD_RESPONSE');};
const obj=(x:unknown):Record<string,unknown>=>{
 if(!x||typeof x!=='object'||Array.isArray(x))return invalid();
 return x as Record<string,unknown>;
};
const integer=(x:unknown,min=0,max=Number.MAX_SAFE_INTEGER):x is number=>
 typeof x==='number'&&Number.isSafeInteger(x)&&x>=min&&x<=max;
const coins=(x:unknown):x is number=>typeof x==='number'&&integer(Math.round(x*100))&&Math.round(x*100)/100===x;
const text=(x:unknown,max:number):x is string=>typeof x==='string'&&x.length<=max;
const approved:Readonly<Record<number,number>>=Object.freeze({15:39,16:22,17:11,18:9});
export function parseMemberRewardCatalogResponse(input:unknown){
 const r=obj(input);
 if(r.ok!==true||r.purchaseEnabled!==false||(r.balance!==null&&!coins(r.balance))||
 !Array.isArray(r.items)||r.items.length>4)return invalid();
 const balance=r.balance as number|null,seen=new Set<number>();
 const items=r.items.map((raw:unknown)=>{
  const i=obj(raw);
  if(!integer(i.id,15,18)||seen.has(i.id)||!text(i.nameAr,100)||!text(i.nameEn,100)||
   !text(i.description,350)||!coins(i.priceCoins)||i.purchaseAvailable!==false||
   (i.stockState!=='available'&&i.stockState!=='out_of_stock')||
   (i.expiresAfterDays!==null&&!integer(i.expiresAfterDays,1))||
   typeof i.serviceMappingReady!=='boolean'||
   i.serviceId!==(i.serviceMappingReady?approved[i.id]:null)||
   i.canAfford!==(balance===null?null:balance>=i.priceCoins))return invalid();
  seen.add(i.id);
  return {id:i.id,nameAr:i.nameAr,nameEn:i.nameEn,description:i.description,priceCoins:i.priceCoins,
   serviceId:i.serviceId as number|null,stockState:i.stockState,
   expiresAfterDays:i.expiresAfterDays as number|null,canAfford:i.canAfford as boolean|null,
   serviceMappingReady:i.serviceMappingReady,purchaseAvailable:false as const};
 });
 return {ok:true as const,balance,purchaseEnabled:false as const,items};
}
/** Separate staging projection; never relax the ordinary read-only decoder. */
export function parseStageMemberRewardCatalogResponse(input:unknown){
 const root=obj(input);
 if(root.ok!==true||root.purchaseEnabled!==true||root.balance===null||!Array.isArray(root.items))return invalid();
 const flags=root.items.map(raw=>{
  const item=obj(raw);if(typeof item.purchaseAvailable!=='boolean')return invalid();
  return item.purchaseAvailable;
 });
 const read=parseMemberRewardCatalogResponse({...root,purchaseEnabled:false,
  items:root.items.map(raw=>({...obj(raw),purchaseAvailable:false}))});
 const items=read.items.map((item,index)=>{
  const available=flags[index];
  if(available&&(!item.serviceMappingReady||item.serviceId===null||item.stockState!=='available'||
   item.canAfford!==true||item.priceCoins<=0))return invalid();
  return {...item,purchaseAvailable:available};
 });
 return {...read,purchaseEnabled:true as const,items};
}
export function parseMemberDynamicRewardsResponse(input:unknown){
 const root=obj(input);
 if(root.ok!==true)return invalid();
 if(root.status==='LINK_REQUIRED'&&root.rewards===null)return {ok:true as const,status:'LINK_REQUIRED' as const,rewards:null};
 if(root.status!=='ACTIVE')return invalid();
 const r=obj(root.rewards);
 if(r.financiallyEnabled!==false||(r.coins!==null&&(!coins(r.coins)||r.coins>99999999.99))||
  !integer(r.promoCreditMinor)||!integer(r.creditEarnedMinor)||!integer(r.creditSpentMinor)||
  r.creditSpentMinor>r.creditEarnedMinor||r.promoCreditMinor!==r.creditEarnedMinor-r.creditSpentMinor||
  !Array.isArray(r.vouchers)||r.vouchers.length>100)return invalid();
 const seen=new Set<number>();
 const vouchers=r.vouchers.map((raw:unknown)=>{
  const v=obj(raw);
  if(!integer(v.voucherId,1)||seen.has(v.voucherId)||!integer(v.discountBps,1,9999)||
   (v.source!=='LEGACY'&&v.source!=='PROGRAM')||(v.source==='LEGACY'&&v.discountBps!==2000)||
   v.redemptionEnabled!==false)return invalid();
  seen.add(v.voucherId);
  return {voucherId:v.voucherId,discountBps:v.discountBps,source:v.source,redemptionEnabled:false as const};
 });
 return {ok:true as const,status:'ACTIVE' as const,rewards:{
  coins:r.coins as number|null,promoCreditMinor:r.promoCreditMinor,creditEarnedMinor:r.creditEarnedMinor,
  creditSpentMinor:r.creditSpentMinor,vouchers,financiallyEnabled:false as const}};
}
/** Production website store: any active free-service reward linked to a real
 * service, up to 24, with per-item purchase availability.
 * Rewards v2 (present only while switched on): gem balance, reward kind, discount
 * percent and gems price. Either all v2 keys are present or none. */
export function parseProductionMemberRewardCatalogResponse(input:unknown){
 const r=obj(input);
 if(r.ok!==true||typeof r.purchaseEnabled!=='boolean'||(r.balance!==null&&!coins(r.balance))||
  !Array.isArray(r.items)||r.items.length>24)return invalid();
 if(r.purchaseEnabled&&r.balance===null)return invalid();
 const v2='gemBalance' in r;
 if(v2&&r.gemBalance!==null&&!integer(r.gemBalance,0,1000000))return invalid();
 if(v2&&r.purchaseEnabled&&r.gemBalance===null)return invalid();
 const gemBalance=v2?r.gemBalance as number|null:null;
 const balance=r.balance as number|null,enabled=r.purchaseEnabled,seen=new Set<number>();
 const items=r.items.map((raw:unknown)=>{
  const i=obj(raw);
  if(!integer(i.id,1,2147483647)||seen.has(i.id)||!text(i.nameAr,100)||!text(i.nameEn,100)||
   !text(i.description,350)||!coins(i.priceCoins)||typeof i.purchaseAvailable!=='boolean'||
   (i.stockState!=='available'&&i.stockState!=='out_of_stock')||
   (i.expiresAfterDays!==null&&!integer(i.expiresAfterDays,1))||
   typeof i.serviceMappingReady!=='boolean'||
   (i.serviceMappingReady?!integer(i.serviceId,1,2147483647):i.serviceId!==null)||
   i.canAfford!==(balance===null?null:balance>=i.priceCoins))return invalid();
  if(!v2){
   if(['kind','discountPercent','priceGems','canAffordGems'].some(k=>k in i))return invalid();
   if(i.purchaseAvailable&&(!enabled||!i.serviceMappingReady||i.stockState!=='available'||i.canAfford!==true||i.priceCoins<=0))return invalid();
  }else{
   if(i.kind!=='FREE_SERVICE'&&i.kind!=='DISCOUNT_PERCENT')return invalid();
   if(i.kind==='DISCOUNT_PERCENT'?!integer(i.discountPercent,1,99):i.discountPercent!==null)return invalid();
   if(!integer(i.priceGems,0,1000)||((i.priceCoins as number)<=0&&(i.priceGems as number)<=0))return invalid();
   if(i.canAffordGems!==(gemBalance===null?null:gemBalance>=(i.priceGems as number)))return invalid();
   if(i.purchaseAvailable&&(!enabled||!i.serviceMappingReady||i.stockState!=='available'||i.canAfford!==true||i.canAffordGems!==true))return invalid();
  }
  seen.add(i.id);
  return {id:i.id,nameAr:i.nameAr,nameEn:i.nameEn,description:i.description,priceCoins:i.priceCoins,
   serviceId:i.serviceId as number|null,stockState:i.stockState,
   expiresAfterDays:i.expiresAfterDays as number|null,canAfford:i.canAfford as boolean|null,
   serviceMappingReady:i.serviceMappingReady,purchaseAvailable:i.purchaseAvailable,
   ...(v2?{kind:i.kind as 'FREE_SERVICE'|'DISCOUNT_PERCENT',discountPercent:i.discountPercent as number|null,
    priceGems:i.priceGems as number,canAffordGems:i.canAffordGems as boolean|null}:{})};
 });
 // Mystery boxes: present only while the box is switched on, which needs rewards v2.
 let boxes:ReturnType<typeof parseBox>[]|undefined;
 if('boxes' in r){
  if(!v2||!Array.isArray(r.boxes)||r.boxes.length>6)return invalid();
  const ids=new Set<number>(seen);
  boxes=r.boxes.map(raw=>{const box=parseBox(raw,balance,enabled);if(ids.has(box.id))return invalid();ids.add(box.id);return box;});
 }
 return {ok:true as const,balance,purchaseEnabled:enabled,items,...(v2?{gemBalance}:{}),...(boxes?{boxes}:{})};
}
function parseBox(raw:unknown,balance:number|null,enabled:boolean){
 const b=obj(raw);
 const keys=Object.keys(b).sort().join(',');
 if(keys!=='canAfford,description,expiresAfterDays,id,nameAr,nameEn,priceCoins,prizes,purchaseAvailable,stockState')return invalid();
 if(!integer(b.id,1,2147483647)||!text(b.nameAr,100)||!text(b.nameEn,100)||!text(b.description,350)||
  !coins(b.priceCoins)||(b.priceCoins as number)<=0||typeof b.purchaseAvailable!=='boolean'||
  (b.stockState!=='available'&&b.stockState!=='out_of_stock')||
  (b.expiresAfterDays!==null&&!integer(b.expiresAfterDays,1))||
  b.canAfford!==(balance===null?null:balance>=(b.priceCoins as number))||
  !Array.isArray(b.prizes)||b.prizes.length>12)return invalid();
 const prizes=b.prizes.map((rawPrize:unknown)=>{
  const p=obj(rawPrize);
  if(Object.keys(p).sort().join(',')!=='chancePercent,discountPercent,kind,nameAr'||!text(p.nameAr,100)||
   (p.kind!=='FREE_SERVICE'&&p.kind!=='DISCOUNT_PERCENT')||
   (p.kind==='DISCOUNT_PERCENT'?!integer(p.discountPercent,1,99):p.discountPercent!==null)||
   typeof p.chancePercent!=='number'||!Number.isFinite(p.chancePercent)||p.chancePercent<0||p.chancePercent>100)return invalid();
  return {nameAr:p.nameAr as string,kind:p.kind as 'FREE_SERVICE'|'DISCOUNT_PERCENT',
   discountPercent:p.discountPercent as number|null,chancePercent:p.chancePercent as number};
 });
 // Every opening wins: a box with nothing to draw is never offered.
 if(b.stockState==='available'&&prizes.length===0)return invalid();
 if(b.purchaseAvailable&&(!enabled||b.stockState!=='available'||b.canAfford!==true))return invalid();
 return {id:b.id as number,nameAr:b.nameAr as string,nameEn:b.nameEn as string,description:b.description as string,
  priceCoins:b.priceCoins as number,stockState:b.stockState as 'available'|'out_of_stock',
  expiresAfterDays:b.expiresAfterDays as number|null,canAfford:b.canAfford as boolean|null,
  purchaseAvailable:b.purchaseAvailable as boolean,prizes};
}
