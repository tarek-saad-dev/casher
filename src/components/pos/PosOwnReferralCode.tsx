'use client';

import {useEffect,useState} from 'react';
import {Check,Copy,Loader2,MessageCircle,Share2} from 'lucide-react';
import {Button,buttonVariants} from '@/components/ui/button';

type OwnCode={status:'ACTIVE'|'NOT_YET';code:string|null;successfulReferrals:number;whatsappTo:string|null};
type State={kind:'loading'}|{kind:'hidden'}|{kind:'error'}|{kind:'ready';own:OwnCode};

export function parseOwnReferralCode(value:unknown,clientId:number):OwnCode|null{
  if(!value||typeof value!=='object')return null;
  const v=value as Record<string,unknown>;
  if(v.ok!==true||v.clientId!==clientId)return null;
  if(v.status!=='ACTIVE'&&v.status!=='NOT_YET')return null;
  const code=v.status==='ACTIVE'&&typeof v.code==='string'&&/^CUT-[0-9A-F]{24}$/.test(v.code)?v.code:null;
  if(v.status==='ACTIVE'&&!code)return null;
  const count=Number(v.successfulReferrals);
  if(!Number.isSafeInteger(count)||count<0)return null;
  const to=typeof v.whatsappTo==='string'&&/^201[0125][0-9]{8}$/.test(v.whatsappTo)?v.whatsappTo:null;
  return {status:v.status,code,successfulReferrals:count,whatsappTo:to};
}

export function ownCodeShareText(code:string){
  return `استخدم كودي ${code} في CUT Salon وخد خصم على أول زيارة ليك.`;
}

export function whatsappLink(code:string,to:string|null){
  return `https://wa.me/${to??''}?text=${encodeURIComponent(ownCodeShareText(code))}`;
}

/** The selected customer's own code, so the cashier can hand it over. Shows nothing when switched off. */
export default function PosOwnReferralCode({clientId}:{clientId:number}){
  const [loaded,setLoaded]=useState<{clientId:number;state:State}|null>(null);
  const [copiedFor,setCopiedFor]=useState<string|null>(null);
  const state:State=loaded&&loaded.clientId===clientId?loaded.state:{kind:'loading'};
  useEffect(()=>{
    const controller=new AbortController();
    const setState=(next:State)=>setLoaded({clientId,state:next});
    fetch(`/api/pos/referrals/own-code?clientId=${encodeURIComponent(String(clientId))}`,{method:'GET',cache:'no-store',credentials:'same-origin',signal:controller.signal})
      .then(async r=>{
        if(r.status===503||r.status===404||r.status===403){setState({kind:'hidden'});return;}
        const own=r.ok?parseOwnReferralCode(await r.json().catch(()=>null),clientId):null;
        setState(own?{kind:'ready',own}:{kind:'error'});
      })
      .catch(()=>{if(!controller.signal.aborted)setState({kind:'error'});});
    return ()=>controller.abort();
  },[clientId]);
  if(state.kind==='hidden')return null;
  const copied=state.kind==='ready'&&!!state.own.code&&copiedFor===state.own.code;
  async function copy(code:string){
    try{await navigator.clipboard.writeText(code);setCopiedFor(code);setTimeout(()=>setCopiedFor(null),2000);}catch{setCopiedFor(null);}
  }
  return <section dir="rtl" aria-label="كود الإحالة بتاع العميل" data-testid="pos-own-referral-code"
    className="rounded-lg border border-border bg-card p-3 space-y-2">
    <div className="flex items-center gap-2">
      <Share2 className="w-4 h-4 text-muted-foreground"/>
      <h3 className="text-sm font-semibold">كود العميل يشاركه مع أصحابه</h3>
    </div>
    {state.kind==='loading'&&<p className="text-xs text-muted-foreground flex items-center gap-2"><Loader2 className="h-3 w-3 animate-spin"/> جاري تحميل الكود</p>}
    {state.kind==='error'&&<p className="text-xs text-destructive">تعذر تحميل كود العميل دلوقتي.</p>}
    {state.kind==='ready'&&state.own.status==='NOT_YET'&&<p className="text-xs text-muted-foreground" data-testid="pos-own-referral-code-pending">
      الكود هيتعمل للعميل مع أول فاتورة مدفوعة.</p>}
    {state.kind==='ready'&&state.own.code&&<>
      <p dir="ltr" className="rounded bg-muted px-2 py-2 text-center font-mono text-sm font-semibold select-all" data-testid="pos-own-referral-code-value">{state.own.code}</p>
      <div className="flex gap-2">
        <Button type="button" variant="outline" className="h-9 flex-1" onClick={()=>copy(state.own.code!)} data-testid="pos-own-referral-copy">
          {copied?<Check className="h-4 w-4 ml-1"/>:<Copy className="h-4 w-4 ml-1"/>}{copied?'اتنسخ':'نسخ الكود'}
        </Button>
        <a href={whatsappLink(state.own.code,state.own.whatsappTo)} target="_blank" rel="noopener noreferrer"
          className={buttonVariants({variant:'outline',className:'h-9 flex-1'})} data-testid="pos-own-referral-whatsapp">
          <MessageCircle className="h-4 w-4 ml-1"/>ابعته واتساب
        </a>
      </div>
      <p className="text-[11px] text-muted-foreground">أصحاب العميل اللي جم بالكود: {state.own.successfulReferrals}</p>
    </>}
  </section>;
}
