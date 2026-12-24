'use client';

import {useCallback,useEffect,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';

type Step={size:number;coins:number;gems:number;titleAr:string|null};
type Settings={
  secondVisit:{enabled:boolean;friendCoins:number;referrerCoins:number;minPaidEgp:number;minDaysAfterFirst:number;maxDaysAfterFirst:number};
  level2:{enabled:boolean;coins:number};
  milestones:{enabled:boolean;depth:1|2;steps:Step[]};
  limits:{monthlyCoinCap:number;sameDayJoinFlag:number};
};
type SettingsReply={ok:true;stored:boolean;storedInvalid:boolean;revision:number|null;settings:Settings;defaults:Settings;payoutsOn:boolean};
type Node={clientId:number;parentId:number;depth:1|2;name:string|null;joinedAt:string|null;returned:boolean;samePhoneAsRoot:boolean};
type Award={id:string;kind:string;label:string;coins:number;gems:number;titleAr:string|null;status:string;holdReason:string|null;
  reversalReason:string|null;milestoneSize:number|null;sourceName:string|null;sourceInvoiceId:number|null;createdAt:string|null};
type Tree={root:{clientId:number;name:string|null};referrer:{clientId:number;name:string|null}|null;size:number;direct:number;level2:number;returned:number;
  nodes:Node[];milestones:{depth:number;steps:(Step&{reached:boolean})[];next:{size:number;needed:number}|null;title:string|null};
  earned:{coins:number;gems:number;withheld:number};awards:Award[];flags:{sameDayJoins:{day:string;count:number}[];samePhone:number};settingsStored:boolean};
type Top={top:{clientId:number;name:string|null;direct:number;level2:number;size:number}[];totals:{kind:string;status:string;count:number;coins:number;gems:number}[]};

const KIND:Record<string,string>={LEVEL2:'مستوى تاني',SECOND_VISIT_FRIEND:'زيارة تانية (الصاحب)',SECOND_VISIT_REFERRER:'زيارة تانية (صاحب الكود)',MILESTONE:'جايزة حجم الشجرة'};
const STATUS:Record<string,string>={ACTIVE:'اتصرفت',WITHHELD:'متوقفة للمراجعة',REVERSED:'اتسحبت'};
const HOLD:Record<string,string>={SAME_PHONE:'نفس رقم الموبايل',MONTHLY_CAP:'تعدّى الحد الشهري'};
const ERR:Record<string,string>={TREE_SETTINGS_CHANGED:'حد تاني عدّل الإعدادات. حدّث الصفحة وجرب تاني.',TREE_SETTING_DUPLICATE_MILESTONE:'فيه جايزتين على نفس الحجم.',
  TREE_SETTING_EMPTY_MILESTONE:'كل جايزة لازم يبقى فيها كوينز أو جواهر أو لقب.',TREE_SETTING_INVALID:'فيه رقم مش مقبول',CLIENT_NOT_FOUND:'مفيش عميل بالرقم ده.'};
const field='block h-9 w-24 rounded-md border bg-background px-2 text-sm tabular-nums';

function Num({label,value,onChange,min=0,max=100000}:{label:string;value:number;onChange:(n:number)=>void;min?:number;max?:number}){
  return <label className="space-y-1 text-sm"><span className="block text-muted-foreground">{label}</span>
    <input type="number" inputMode="numeric" className={field} min={min} max={max} step={1} value={value}
      onChange={e=>onChange(Math.trunc(Number(e.target.value)||0))}/></label>;
}
function Toggle({label,value,onChange}:{label:string;value:boolean;onChange:(b:boolean)=>void}){
  return <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={value} onChange={e=>onChange(e.target.checked)}/>{label}</label>;
}

function SettingsPanel(){
  const [data,setData]=useState<SettingsReply|null|'off'|'error'>(null);
  const [draft,setDraft]=useState<Settings|null>(null);
  const [msg,setMsg]=useState<string|null>(null);
  const [saving,setSaving]=useState(false);
  const load=useCallback(async()=>{
    const r=await fetch('/api/admin/cut-club/referrals/tree/settings',{cache:'no-store'}).catch(()=>null);
    if(r?.status===503){const b=await r.json().catch(()=>null);setData(b?.code==='TREE_NOT_READY'?'off':'error');return;}
    const b=r?.ok?await r.json().catch(()=>null) as SettingsReply|null:null;
    if(!b?.ok){setData('error');return;}
    setData(b);setDraft(JSON.parse(JSON.stringify(b.settings)));
  },[]);
  useEffect(()=>{let live=true;void Promise.resolve().then(()=>{if(live)void load();});return ()=>{live=false;};},[load]);
  if(data==='off')return <p className="text-sm text-muted-foreground">شجرة الإحالات لسه مقفولة على السيستم.</p>;
  if(data==='error')return <div role="alert" className="flex items-center gap-3"><p>تعذر تحميل إعدادات الشجرة.</p><Button variant="outline" onClick={()=>{setData(null);void load();}}>إعادة المحاولة</Button></div>;
  if(!data||!draft)return <p role="status">جاري التحميل…</p>;
  const set=(f:(d:Settings)=>void)=>setDraft(d=>{if(!d)return d;const n=JSON.parse(JSON.stringify(d)) as Settings;f(n);return n;});
  async function save(){
    if(!draft||!data||typeof data!=='object')return;
    setSaving(true);setMsg(null);
    const r=await fetch('/api/admin/cut-club/referrals/tree/settings',{method:'PUT',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({expectedRevision:data.revision,settings:draft})}).catch(()=>null);
    const b=await r?.json().catch(()=>null) as {ok?:boolean;code?:string;field?:string}|null;
    setSaving(false);
    if(r?.ok&&b?.ok){setMsg('اتحفظت.');void load();return;}
    setMsg((ERR[b?.code??'']??'تعذر الحفظ')+(b?.field?' ('+b.field+')':''));
  }
  return <div className="space-y-5">
    <p className="text-sm text-muted-foreground">
      {data.stored?'دي الأرقام المحفوظة.':'دي أرقام مقترحة ولسه محدش حفظها. المكافآت مش هتنزل لحد ما تحفظ الأرقام.'}
      {' '}{data.payoutsOn?'المكافآت شغالة دلوقتي.':'المكافآت لسه مقفولة، فتقدر تجهز الأرقام براحتك.'}
      {data.storedInvalid&&' الأرقام المحفوظة فيها مشكلة، فمفيش مكافآت بتنزل لحد ما تحفظها تاني.'}
    </p>
    <p className="text-sm">المستوى الأول زي ما هو: صاحب الكود ياخد 25 كوين وجوهرة لما صاحبه يدفع أول فاتورة.</p>
    <fieldset className="space-y-3 rounded-lg border p-4"><legend className="px-1 font-semibold">الزيارة التانية</legend>
      <Toggle label="شغّال" value={draft.secondVisit.enabled} onChange={v=>set(d=>{d.secondVisit.enabled=v;})}/>
      <div className="flex flex-wrap gap-4">
        <Num label="كوينز للصاحب" value={draft.secondVisit.friendCoins} onChange={n=>set(d=>{d.secondVisit.friendCoins=n;})} max={10000}/>
        <Num label="كوينز لصاحب الكود" value={draft.secondVisit.referrerCoins} onChange={n=>set(d=>{d.secondVisit.referrerCoins=n;})} max={10000}/>
        <Num label="أقل مبلغ للفاتورة (ج.م)" value={draft.secondVisit.minPaidEgp} onChange={n=>set(d=>{d.secondVisit.minPaidEgp=n;})}/>
        <Num label="بعد أول زيارة بـ (أيام) على الأقل" value={draft.secondVisit.minDaysAfterFirst} min={1} max={60} onChange={n=>set(d=>{d.secondVisit.minDaysAfterFirst=n;})}/>
        <Num label="وفي خلال (أيام)" value={draft.secondVisit.maxDaysAfterFirst} min={1} max={365} onChange={n=>set(d=>{d.secondVisit.maxDaysAfterFirst=n;})}/>
      </div>
    </fieldset>
    <fieldset className="space-y-3 rounded-lg border p-4"><legend className="px-1 font-semibold">المستوى التاني</legend>
      <p className="text-xs text-muted-foreground">لما الصاحب يجيب حد ويدفع أول فاتورة، الصاحب ياخد المكافأة كاملة، وصاحب الكود الأول ياخد المبلغ ده. الكوينز بتقف عند مستويين.</p>
      <Toggle label="شغّال" value={draft.level2.enabled} onChange={v=>set(d=>{d.level2.enabled=v;})}/>
      <Num label="كوينز لصاحب الكود الأول" value={draft.level2.coins} onChange={n=>set(d=>{d.level2.coins=n;})} max={10000}/>
    </fieldset>
    <fieldset className="space-y-3 rounded-lg border p-4"><legend className="px-1 font-semibold">جوايز حجم الشجرة</legend>
      <Toggle label="شغّالة" value={draft.milestones.enabled} onChange={v=>set(d=>{d.milestones.enabled=v;})}/>
      <label className="flex items-center gap-2 text-sm">بنعدّ الناس لحد
        <select className="h-9 rounded-md border bg-background px-2" value={draft.milestones.depth}
          onChange={e=>set(d=>{d.milestones.depth=Number(e.target.value)===1?1:2;})}>
          <option value={1}>مستوى واحد (أصحابه بس)</option><option value={2}>مستويين (أصحابه وأصحاب أصحابه)</option>
        </select></label>
      {draft.milestones.steps.map((s,i)=><div key={i} className="flex flex-wrap items-end gap-3 border-t pt-3">
        <Num label="لما الشجرة توصل" value={s.size} min={2} max={1000} onChange={n=>set(d=>{d.milestones.steps[i].size=n;})}/>
        <Num label="كوينز" value={s.coins} max={10000} onChange={n=>set(d=>{d.milestones.steps[i].coins=n;})}/>
        <Num label="جواهر" value={s.gems} max={20} onChange={n=>set(d=>{d.milestones.steps[i].gems=n;})}/>
        <label className="space-y-1 text-sm"><span className="block text-muted-foreground">لقب (اختياري)</span>
          <Input className="h-9 w-40" maxLength={40} value={s.titleAr??''} onChange={e=>set(d=>{d.milestones.steps[i].titleAr=e.target.value||null;})}/></label>
        <Button type="button" variant="outline" onClick={()=>set(d=>{d.milestones.steps.splice(i,1);})}>شيل</Button>
      </div>)}
      {draft.milestones.steps.length<8&&<Button type="button" variant="outline" onClick={()=>set(d=>{d.milestones.steps.push({size:(d.milestones.steps.at(-1)?.size??0)+10,coins:0,gems:1,titleAr:null});})}>زوّد جايزة</Button>}
    </fieldset>
    <fieldset className="space-y-3 rounded-lg border p-4"><legend className="px-1 font-semibold">الحماية</legend>
      <p className="text-xs text-muted-foreground">العميل مينفعش يحيل نفسه. مكافأة بين حسابين على نفس الموبايل بتتوقف للمراجعة، والمرتجع بيسحب المكافأة اللي اتبنت على الفاتورة.</p>
      <div className="flex flex-wrap gap-4">
        <Num label="أقصى كوينز للعميل في الشهر من الشجرة" value={draft.limits.monthlyCoinCap} onChange={n=>set(d=>{d.limits.monthlyCoinCap=n;})}/>
        <Num label="نبّهني لو العميل جاب في يوم واحد" value={draft.limits.sameDayJoinFlag} min={2} max={100} onChange={n=>set(d=>{d.limits.sameDayJoinFlag=n;})}/>
      </div>
    </fieldset>
    <div className="flex flex-wrap items-center gap-3">
      <Button type="button" disabled={saving} onClick={()=>void save()}>{saving?'جاري الحفظ…':'احفظ الأرقام'}</Button>
      <Button type="button" variant="outline" disabled={saving} onClick={()=>setDraft(JSON.parse(JSON.stringify(data.defaults)))}>رجّع الأرقام المقترحة</Button>
      {msg&&<p role="status" className="text-sm">{msg}</p>}
    </div>
  </div>;
}

function TreeView({tree}:{tree:Tree}){
  const kids=(id:number)=>tree.nodes.filter(n=>n.parentId===id);
  const Item=({n}:{n:Node})=><li className="space-y-1">
    <span className="inline-flex flex-wrap items-center gap-2 rounded border px-2 py-1 text-sm">
      <bdi>{n.name??'عميل'}</bdi><span className="text-xs text-muted-foreground">#{n.clientId}</span>
      {n.joinedAt&&<span className="text-xs text-muted-foreground">{n.joinedAt}</span>}
      {n.returned&&<span className="text-xs text-green-700">رجع زيارة تانية</span>}
      {n.samePhoneAsRoot&&<span className="text-xs text-destructive">نفس موبايل صاحب الشجرة</span>}
    </span>
    {kids(n.clientId).length>0&&<ul className="ms-6 mt-1 space-y-1 border-s ps-3">{kids(n.clientId).map(k=><Item key={k.clientId} n={k}/>)}</ul>}
  </li>;
  return <div className="space-y-4">
    <div className="grid gap-3 sm:grid-cols-4">
      {[['في الشجرة',tree.size],['جم بكوده',tree.direct],['عن طريق أصحابه',tree.level2],['رجعوا زيارة تانية',tree.returned]].map(([l,v])=>
        <div key={String(l)} className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">{l}</p><p className="text-xl font-bold tabular-nums">{v}</p></div>)}
    </div>
    <p className="text-sm">{tree.milestones.title?'اللقب: '+tree.milestones.title+'. ':''}
      كسب من الشجرة {tree.earned.coins} كوين و{tree.earned.gems} جوهرة.{tree.earned.withheld?' فيه '+tree.earned.withheld+' مكافأة متوقفة للمراجعة.':''}
      {tree.referrer?' جه بكود '+(tree.referrer.name??'عميل')+' #'+tree.referrer.clientId+'.':''}</p>
    {(tree.flags.sameDayJoins.length>0||tree.flags.samePhone>0)&&<div role="alert" className="rounded-lg border border-destructive/40 p-3 text-sm">
      {tree.flags.samePhone>0&&<p>{tree.flags.samePhone} في الشجرة على نفس موبايل صاحبها.</p>}
      {tree.flags.sameDayJoins.map(f=><p key={f.day}>{f.count} أشخاص دفعوا أول فاتورة بكوده يوم {f.day}.</p>)}
    </div>}
    <div><p className="mb-2 font-semibold"><bdi>{tree.root.name??'عميل'}</bdi> #{tree.root.clientId}</p>
      {tree.nodes.length?<ul className="space-y-1">{kids(tree.root.clientId).map(n=><Item key={n.clientId} n={n}/>)}</ul>:<p className="text-sm text-muted-foreground">لسه محدش دفع بكوده.</p>}</div>
    {tree.awards.length>0&&<div className="overflow-x-auto rounded-lg border"><table className="w-full min-w-[40rem] text-right text-sm">
      <thead className="border-b"><tr>{['المكافأة','عن طريق','كوينز','جواهر','الحالة','التاريخ'].map(h=><th key={h} scope="col" className="p-2">{h}</th>)}</tr></thead>
      <tbody>{tree.awards.map(a=><tr key={a.id} className="border-b last:border-0">
        <td className="p-2">{KIND[a.kind]??a.label}{a.milestoneSize?' ('+a.milestoneSize+')':''}{a.titleAr?' · '+a.titleAr:''}</td>
        <td className="p-2">{a.sourceName??'—'}{a.sourceInvoiceId?' · فاتورة '+a.sourceInvoiceId:''}</td>
        <td className="p-2 tabular-nums">{a.coins}</td><td className="p-2 tabular-nums">{a.gems}</td>
        <td className="p-2">{STATUS[a.status]??a.status}{a.holdReason?' · '+(HOLD[a.holdReason]??a.holdReason):''}</td>
        <td className="p-2">{a.createdAt?.slice(0,10)??'—'}</td></tr>)}</tbody></table></div>}
  </div>;
}

function TreesPanel(){
  const [query,setQuery]=useState('');
  const [tree,setTree]=useState<Tree|null>(null);
  const [top,setTop]=useState<Top|null|'off'|'error'>(null);
  const [msg,setMsg]=useState<string|null>(null);
  const [rec,setRec]=useState<string|null>(null);
  useEffect(()=>{
    fetch('/api/admin/cut-club/referrals/tree',{cache:'no-store'}).then(async r=>{
      if(r.status===503){setTop('off');return;}
      const b=r.ok?await r.json().catch(()=>null):null;setTop(b?.ok?b as Top:'error');
    }).catch(()=>setTop('error'));
  },[]);
  async function find(q:string){
    setMsg(null);setTree(null);
    const r=await fetch('/api/admin/cut-club/referrals/tree?client='+encodeURIComponent(q.trim()),{cache:'no-store'}).catch(()=>null);
    const b=await r?.json().catch(()=>null) as {ok?:boolean;code?:string;tree?:Tree}|null;
    if(r?.ok&&b?.ok&&b.tree){setTree(b.tree);return;}
    setMsg(ERR[b?.code??'']??'تعذر تحميل الشجرة.');
  }
  async function reconcile(){
    setRec('جاري المراجعة…');
    const r=await fetch('/api/admin/cut-club/referrals/tree/reconcile',{method:'POST'}).catch(()=>null);
    const b=await r?.json().catch(()=>null) as {ok?:boolean;code?:string;result?:{checked:number;granted:number;withheld:number;reversed:number;failed:number}}|null;
    if(!r?.ok||!b?.result){setRec(b?.code==='TREE_PAYOUTS_OFF'?'المكافآت مقفولة، فمفيش حاجة تتراجع.':'تعذرت المراجعة.');return;}
    const x=b.result;setRec(`راجعت ${x.checked} فاتورة: ${x.granted} مكافأة جديدة، ${x.withheld} متوقفة، ${x.reversed} اتسحبت${x.failed?'، و'+x.failed+' فشلت':''}.`);
  }
  if(top==='off')return null;
  return <div className="space-y-5">
    <form className="flex flex-wrap items-end gap-2" onSubmit={e=>{e.preventDefault();if(query.trim())void find(query);}}>
      <label className="space-y-1"><span className="text-sm">رقم العميل أو الموبايل</span>
        <Input dir="ltr" value={query} maxLength={20} onChange={e=>setQuery(e.target.value)} placeholder="مثال 1234 أو 010..."/></label>
      <Button type="submit">اعرض الشجرة</Button>
    </form>
    {msg&&<p role="alert" className="text-sm">{msg}</p>}
    {tree&&<TreeView tree={tree}/>}
    {top&&typeof top==='object'&&<div className="space-y-2">
      <h3 className="font-semibold">أكبر الشجر</h3>
      {top.top.length===0?<p className="text-sm text-muted-foreground">لسه مفيش إحالات مدفوعة.</p>:
      <ol className="space-y-1 text-sm">{top.top.map(t=><li key={t.clientId}>
        <button type="button" className="underline underline-offset-4" onClick={()=>{setQuery(String(t.clientId));void find(String(t.clientId));}}>
          <bdi>{t.name??'عميل'}</bdi> #{t.clientId}</button> · {t.size} ({t.direct} مباشر و{t.level2} مستوى تاني)</li>)}</ol>}
      {top.totals.length>0&&<p className="text-xs text-muted-foreground">{top.totals.filter(t=>t.status==='ACTIVE').map(t=>`${KIND[t.kind]??t.kind}: ${t.count} (${t.coins} كوين${t.gems?'، '+t.gems+' جوهرة':''})`).join(' · ')}</p>}
    </div>}
    {top===null&&<p role="status">جاري التحميل…</p>}
    {top==='error'&&<p role="alert" className="text-sm">تعذر تحميل أكبر الشجر.</p>}
    <div className="flex flex-wrap items-center gap-3"><Button type="button" variant="outline" onClick={()=>void reconcile()}>راجع مكافآت الشجرة</Button>{rec&&<p className="text-sm" role="status">{rec}</p>}</div>
  </div>;
}

/** Admin CUT CLUB: referral tree numbers (owner sets them before payouts start) and the trees themselves. */
export default function ReferralTreeAdmin(){
  const [view,setView]=useState<'trees'|'settings'>('settings');
  return <section dir="rtl" className="space-y-4">
    <div role="group" aria-label="شجرة الإحالات" className="flex flex-wrap gap-2">
      <Button type="button" variant={view==='settings'?'default':'outline'} aria-pressed={view==='settings'} onClick={()=>setView('settings')}>الأرقام والجوايز</Button>
      <Button type="button" variant={view==='trees'?'default':'outline'} aria-pressed={view==='trees'} onClick={()=>setView('trees')}>الشجر</Button>
    </div>
    {view==='settings'?<SettingsPanel/>:<TreesPanel/>}
  </section>;
}
