'use client';

import {useEffect,useState} from 'react';
import {Loader2,Network} from 'lucide-react';

export type PosTree={size:number;direct:number;level2:number;returned:number;friendsNotBackYet:number;title:string|null;
  next:{size:number;needed:number;coins:number;gems:number;titleAr:string|null}|null;earned:{coins:number;gems:number};secondVisitCoins:number};
type State={kind:'loading'}|{kind:'hidden'}|{kind:'error'}|{kind:'ready';t:PosTree};
const count=(v:unknown)=>{const n=Number(v);return Number.isSafeInteger(n)&&n>=0&&n<=1000000?n:null;};
const text=(v:unknown,max=40)=>typeof v==='string'&&v.trim()&&v.length<=max?v:null;

export function parsePosTree(value:unknown,clientId:number):PosTree|null{
  if(!value||typeof value!=='object')return null;
  const v=value as {ok?:unknown;clientId?:unknown;tree?:Record<string,unknown>};
  if(v.ok!==true||v.clientId!==clientId||!v.tree||typeof v.tree!=='object')return null;
  const t=v.tree;
  const nums=['size','direct','level2','returned','friendsNotBackYet','secondVisitCoins'].map(k=>count(t[k]));
  if(nums.some(n=>n===null))return null;
  const e=t.earned as Record<string,unknown>|undefined;
  const coins=count(e?.coins),gems=count(e?.gems);
  if(coins===null||gems===null)return null;
  let next:PosTree['next']=null;
  if(t.next!==null){
    const n=t.next as Record<string,unknown>|undefined;
    const size=count(n?.size),needed=count(n?.needed),c=count(n?.coins),g=count(n?.gems);
    if(!n||size===null||needed===null||needed<1||c===null||g===null)return null;
    next={size,needed,coins:c,gems:g,titleAr:text(n.titleAr)};
  }
  const [size,direct,level2,returned,friendsNotBackYet,secondVisitCoins]=nums as number[];
  return {size,direct,level2,returned,friendsNotBackYet,secondVisitCoins,title:text(t.title),next,earned:{coins,gems}};
}

function prize(n:NonNullable<PosTree['next']>){
  const parts=[n.gems?n.gems+' جوهرة':'',n.coins?n.coins+' كوين':'',n.titleAr?'لقب '+n.titleAr:''].filter(Boolean);
  return parts.join(' و');
}

/** The selected customer's referral tree in numbers, so the cashier can say what's next. Hidden when off. */
export default function PosReferralTree({clientId}:{clientId:number}){
  const [loaded,setLoaded]=useState<{clientId:number;state:State}|null>(null);
  const state:State=loaded&&loaded.clientId===clientId?loaded.state:{kind:'loading'};
  useEffect(()=>{
    const controller=new AbortController();
    const set=(next:State)=>setLoaded({clientId,state:next});
    fetch(`/api/pos/cut-club/referral-tree?clientId=${encodeURIComponent(String(clientId))}`,{cache:'no-store',credentials:'same-origin',signal:controller.signal})
      .then(async r=>{
        if(r.status===503||r.status===404||r.status===403){set({kind:'hidden'});return;}
        const t=r.ok?parsePosTree(await r.json().catch(()=>null),clientId):null;
        set(t?{kind:'ready',t}:{kind:'error'});
      })
      .catch(()=>{if(!controller.signal.aborted)set({kind:'error'});});
    return ()=>controller.abort();
  },[clientId]);
  if(state.kind==='hidden')return null;
  return <section dir="rtl" aria-label="شجرة إحالات العميل" data-testid="pos-referral-tree" className="rounded-lg border border-border bg-card p-3 space-y-2">
    <div className="flex items-center gap-2"><Network className="w-4 h-4 text-muted-foreground"/><h3 className="text-sm font-semibold">شجرة الإحالات</h3></div>
    {state.kind==='loading'&&<p className="text-xs text-muted-foreground flex items-center gap-2"><Loader2 className="h-3 w-3 animate-spin"/> جاري التحميل</p>}
    {state.kind==='error'&&<p className="text-xs text-destructive">تعذر تحميل شجرة العميل دلوقتي.</p>}
    {state.kind==='ready'&&<>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm"><span className="font-bold tabular-nums" data-testid="pos-referral-tree-size">{state.t.size}</span> شخص في شجرته</p>
        {state.t.title&&<p className="text-sm font-semibold" data-testid="pos-referral-tree-title">{state.t.title}</p>}
      </div>
      <p className="text-xs text-muted-foreground">{state.t.direct} جم بكوده، و{state.t.level2} جم عن طريق أصحابه.</p>
      {state.t.next&&<p className="text-xs" data-testid="pos-referral-tree-next">فاضل {state.t.next.needed} ويوصل {state.t.next.size}: {prize(state.t.next)}</p>}
      {state.t.friendsNotBackYet>0&&state.t.secondVisitCoins>0&&<p className="text-xs text-muted-foreground">
        {state.t.friendsNotBackYet} من أصحابه لسه مرجعوش زيارة تانية. لما يرجعوا ياخد {state.t.secondVisitCoins} كوين على كل واحد.</p>}
    </>}
  </section>;
}
