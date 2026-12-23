'use client';

import {useEffect,useState} from 'react';
import {Gem,Loader2} from 'lucide-react';

type Tier='GUEST'|'SILVER'|'GOLD';
export type PosGems={gems:number;gemTier:Tier;gemTierName:string;nextTier:{code:Tier;name:string;gemsNeeded:number}|null;
  currentTierName:string|null;effectiveTierName:string|null;raisedByGems:boolean;
  /** Rewards v2 only: gems spent on rewards and gems left to spend. */
  gemsSpent?:number;gemsAvailable?:number};
type State={kind:'loading'}|{kind:'hidden'}|{kind:'error'}|{kind:'ready';g:PosGems};
const tiers:readonly Tier[]=['GUEST','SILVER','GOLD'];
const text=(v:unknown,max=60)=>typeof v==='string'&&v.trim()&&v.length<=max?v:null;

export function parsePosGems(value:unknown,clientId:number):PosGems|null{
  if(!value||typeof value!=='object')return null;
  const v=value as Record<string,unknown>;
  if(v.ok!==true||v.clientId!==clientId)return null;
  const gems=Number(v.gems);
  if(!Number.isSafeInteger(gems)||gems<0)return null;
  if(!tiers.includes(v.gemTier as Tier))return null;
  const gemTierName=text(v.gemTierName);if(!gemTierName)return null;
  let nextTier:PosGems['nextTier']=null;
  if(v.nextTier!==null){
    const n=v.nextTier as Record<string,unknown>|undefined;
    const need=Number(n?.gemsNeeded),name=text(n?.name);
    if(!n||!tiers.includes(n.code as Tier)||!Number.isSafeInteger(need)||need<1||!name)return null;
    nextTier={code:n.code as Tier,name,gemsNeeded:need};
  }
  if(typeof v.raisedByGems!=='boolean')return null;
  let spend:{gemsSpent:number;gemsAvailable:number}|null=null;
  if(v.gemsAvailable!==undefined||v.gemsSpent!==undefined){
    const spent=Number(v.gemsSpent),available=Number(v.gemsAvailable);
    if(!Number.isSafeInteger(spent)||spent<0||!Number.isSafeInteger(available)||available<0||available!==Math.max(0,gems-spent))return null;
    spend={gemsSpent:spent,gemsAvailable:available};
  }
  return {gems,gemTier:v.gemTier as Tier,gemTierName,nextTier,currentTierName:text(v.currentTierName),
    effectiveTierName:text(v.effectiveTierName),raisedByGems:v.raisedByGems,...(spend??{})};
}

/** The selected customer's gems and tier. Shows nothing when switched off. */
export default function PosCutClubGems({clientId}:{clientId:number}){
  const [loaded,setLoaded]=useState<{clientId:number;state:State}|null>(null);
  const state:State=loaded&&loaded.clientId===clientId?loaded.state:{kind:'loading'};
  useEffect(()=>{
    const controller=new AbortController();
    const setState=(next:State)=>setLoaded({clientId,state:next});
    fetch(`/api/pos/cut-club/gems?clientId=${encodeURIComponent(String(clientId))}`,{method:'GET',cache:'no-store',credentials:'same-origin',signal:controller.signal})
      .then(async r=>{
        if(r.status===503||r.status===404||r.status===403){setState({kind:'hidden'});return;}
        const g=r.ok?parsePosGems(await r.json().catch(()=>null),clientId):null;
        setState(g?{kind:'ready',g}:{kind:'error'});
      })
      .catch(()=>{if(!controller.signal.aborted)setState({kind:'error'});});
    return ()=>controller.abort();
  },[clientId]);
  if(state.kind==='hidden')return null;
  return <section dir="rtl" aria-label="جواهر العميل ومستواه" data-testid="pos-cut-club-gems"
    className="rounded-lg border border-border bg-card p-3 space-y-2">
    <div className="flex items-center gap-2">
      <Gem className="w-4 h-4 text-muted-foreground"/>
      <h3 className="text-sm font-semibold">الجواهر والمستوى</h3>
    </div>
    {state.kind==='loading'&&<p className="text-xs text-muted-foreground flex items-center gap-2"><Loader2 className="h-3 w-3 animate-spin"/> جاري التحميل</p>}
    {state.kind==='error'&&<p className="text-xs text-destructive">تعذر تحميل جواهر العميل دلوقتي.</p>}
    {state.kind==='ready'&&<>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm"><span className="font-bold tabular-nums" data-testid="pos-cut-club-gems-count">{state.g.gems}</span> جوهرة</p>
        <p className="text-sm font-semibold" data-testid="pos-cut-club-gems-tier">{state.g.effectiveTierName??state.g.gemTierName}</p>
      </div>
      {state.g.nextTier
        ?<p className="text-[11px] text-muted-foreground" data-testid="pos-cut-club-gems-next">فاضل {state.g.nextTier.gemsNeeded} {state.g.nextTier.gemsNeeded===1?'جوهرة':'جواهر'} على {state.g.nextTier.name}</p>
        :<p className="text-[11px] text-muted-foreground">وصل لأعلى مستوى بالجواهر</p>}
      {state.g.gemsAvailable!==undefined&&<p className="text-[11px] text-muted-foreground" data-testid="pos-cut-club-gems-available">
        متاح يصرف منهم على المكافآت: <span className="font-semibold tabular-nums">{state.g.gemsAvailable}</span>. الصرف مبينزلش المستوى.</p>}
      <p className="text-[11px] text-muted-foreground">العميل بياخد جوهرة مع كل صاحب جديد يجي بكوده ويدفع.</p>
    </>}
  </section>;
}
