'use client';

import { useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  assertReferralProgram, monthlyTierEntitlement, permanentReferralPreset, referralMonthKey,
  simulateBudgetedReferral, type ReferralProgramVersion, type ReferralEvaluationFacts, type RewardUnit,
} from '@/lib/referrals/programRules';
import ReferralLifecyclePanel from './ReferralLifecyclePanel';
import ReferralProgramAnalyticsPanel from './ReferralProgramAnalyticsPanel';
import {referralFixedSegments} from '@/lib/referrals/programSegments';
import {budgetUnit,type LimitReason,type ReferralLimits} from '@/lib/referrals/programBudget';
import {parseDraftSave,type DraftRules} from '@/lib/referrals/programDraftContract';

type TierDraft = { count: string; total: string };
type Draft = {
  priority: string; start: string; end: string; zone: string; enabled: boolean;
  audience: ReferralProgramVersion['inviteeAudience']; inactiveDays: string;
  referrerSegments: string; inviteeSegments: string; branches: string; services: string;
  minimum: string; discount: string; unit: RewardUnit; kind: 'PER_REFERRAL' | 'MONTHLY_TIERS';
  amount: string; tiers: TierDraft[];
  programClaimsCap:string; memberClaimsCap:string; programRewardCap:string; memberRewardCap:string;
};
type Scenario = {
  date: string; branch: string; services: string; referrerSegments: string; inviteeSegments: string;
  invoice: string; count: string; visited: boolean; inactiveDays: string;
  paid: boolean; active: boolean; claimed: boolean; self: boolean;
  programClaimsUsed:string; memberClaimsUsed:string; programRewardUsed:string; memberRewardUsed:string;
};
const initialDraft = (): Draft => ({
  priority:'100', start:'', end:'', zone:'Africa/Cairo', enabled:true, audience:'NEW',
  inactiveDays:'90', referrerSegments:'', inviteeSegments:'', branches:'', services:'',
  minimum:'0', discount:'50', unit:'CREDIT_MINOR', kind:'MONTHLY_TIERS', amount:'20',
  tiers:[{count:'1',total:'20'},{count:'2',total:'45'},{count:'3',total:'75'}],
  programClaimsCap:'',memberClaimsCap:'',programRewardCap:'',memberRewardCap:'',
});
const initialScenario = (): Scenario => ({
  date:'2026-12-15T10:00', branch:'1', services:'7', referrerSegments:'', inviteeSegments:'',
  invoice:'400', count:'0', visited:false, inactiveDays:'90', paid:true, active:true, claimed:false, self:false,
  programClaimsUsed:'',memberClaimsUsed:'',programRewardUsed:'',memberRewardUsed:'',
});
const selectClass = 'h-11 w-full rounded-lg border border-input bg-background px-2 text-sm';
function Field({label,children}:{label:string;children:ReactNode}) {
  return <label className="grid gap-1 text-sm"><span>{label}</span>{children}</label>;
}
function Toggle({label,value,onChange}:{label:string;value:boolean;onChange:(v:boolean)=>void}) {
  return <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={value} onChange={e=>onChange(e.target.checked)}/>{label}</label>;
}
function integer(text:string) {
  if(!/^\d+$/.test(text)) throw Error('أدخل عددًا صحيحًا صالحًا.');
  const n=Number(text);
  if(!Number.isSafeInteger(n)) throw Error('القيمة أكبر من الحد المسموح.');
  return n;
}
function minor(text:string) {
  if(!/^\d+(?:\.\d{1,2})?$/.test(text)) throw Error('أدخل مبلغًا أو نسبة بحد أقصى منزلتين عشريتين.');
  const [whole,fraction='']=text.split('.');
  const n=Number(whole)*100+Number(fraction.padEnd(2,'0'));
  if(!Number.isSafeInteger(n)) throw Error('القيمة أكبر من الحد المسموح.');
  return n;
}
const keys=(text:string)=>text.trim()?text.split(',').map(s=>s.trim()):[];
const ids=(text:string)=>keys(text).map(integer);
function utc(text:string):string|null {
  if(!text) return null;
  if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?$/.test(text)) throw Error('أدخل تاريخًا ووقتًا صالحين.');
  const full=text.length===16?text+':00':text;
  const dot=full.indexOf('.');
  return (dot<0?full:full.slice(0,dot+1)+full.slice(dot+1).padEnd(3,'0'))+'Z';
}
function quantity(unit:RewardUnit,text:string) {
  return unit==='COINS'?integer(text):minor(text);
}
function format(unit:RewardUnit,value:number) {
  return unit==='COINS'?value+' نقطة':(value/100).toLocaleString('en-US',{maximumFractionDigits:2})+(unit==='VOUCHER_BPS'?'% قسيمة':' جنيه رصيد');
}
const rewardLimitLabel=(unit:RewardUnit)=>unit==='CREDIT_MINOR'?'جنيه رصيد':unit==='COINS'?'نقطة':'قسيمة';
const limitQuantity=(unit:RewardUnit,text:string)=>unit==='CREDIT_MINOR'?minor(text):integer(text);
const limitValue=(text:string,parse:(s:string)=>number)=>text.trim()===''?null:parse(text);
function draftLimits(d:Draft):ReferralLimits|undefined{
 const limits={maxProgramClaims:limitValue(d.programClaimsCap,integer),maxReferrerMonthClaims:limitValue(d.memberClaimsCap,integer),
   maxProgramRewardUnits:limitValue(d.programRewardCap,s=>limitQuantity(d.unit,s)),maxReferrerMonthRewardUnits:limitValue(d.memberRewardCap,s=>limitQuantity(d.unit,s))};
 return Object.values(limits).every(v=>v===null)?undefined:limits;
}
const limitReasons:Record<LimitReason,string>={
 PROGRAM_CLAIM_LIMIT:'تم بلوغ الحد الإجمالي للإحالات في البرنامج.',
 REFERRER_MONTH_CLAIM_LIMIT:'تم بلوغ الحد الشهري لإحالات صاحب الكود.',
 PROGRAM_REWARD_BUDGET:'ميزانية المكافآت المتبقية لا تكفي.',
 REFERRER_MONTH_REWARD_LIMIT:'تم بلوغ سقف مكافآت العميل الشهري.',
};
function build(d:Draft):ReferralProgramVersion {
  const reward = d.kind==='MONTHLY_TIERS'
    ? {kind:'MONTHLY_TIERS' as const,unit:d.unit==='COINS'?'COINS' as const:'CREDIT_MINOR' as const,tiers:d.tiers.map(t=>({count:integer(t.count),total:quantity(d.unit,t.total)}))}
    : {kind:'PER_REFERRAL' as const,unit:d.unit,amount:quantity(d.unit,d.amount)};
  if(d.kind==='MONTHLY_TIERS'&&d.unit==='VOUCHER_BPS') throw Error('القسيمة النسبية متاحة لكل إحالة فقط.');
  const limits=draftLimits(d);
  const program:ReferralProgramVersion={
    ...permanentReferralPreset('simulation'),programId:'draft',enabled:d.enabled,
    priority:integer(d.priority),startsAtUtc:utc(d.start),endsAtUtc:utc(d.end),timeZone:d.zone,
    inviteeAudience:d.audience,inactiveDays:integer(d.inactiveDays),referrerSegments:keys(d.referrerSegments),
    inviteeSegments:keys(d.inviteeSegments),branchIds:ids(d.branches),serviceIds:ids(d.services),
    minimumInvoiceMinor:minor(d.minimum),friendDiscountBps:minor(d.discount),reward,...(limits?{limits}:{}),
  };
  assertReferralProgram(program);
  return program;
}
function calculate(d:Draft,s:Scenario) {
  const program=build(d);
  const occurredAtUtc=utc(s.date);
  if(!occurredAtUtc) throw Error('حدد وقت العملية التجريبية.');
  const facts:ReferralEvaluationFacts={
    tenantId:'simulation',occurredAtUtc,referrerId:1,inviteeId:s.self?1:2,
    referrerHasPaidVisit:s.paid,inviteeHasPaidVisit:s.visited,
    inviteeDaysSinceLastPaidVisit:s.visited?integer(s.inactiveDays):null,codeActive:s.active,alreadyClaimed:s.claimed,
    branchId:integer(s.branch),serviceIds:ids(s.services),referrerSegments:keys(s.referrerSegments),
    inviteeSegments:keys(s.inviteeSegments),invoiceMinor:minor(s.invoice),
  };
  const period=referralMonthKey(facts.occurredAtUtc,program.timeZone);
  const count=integer(s.count);
  const prior=program.reward.kind==='MONTHLY_TIERS'?monthlyTierEntitlement(program.reward,count):0;
  const usage=program.limits?{
    tenantId:facts.tenantId,referrerId:1,programId:program.programId,monthKey:period,unit:budgetUnit(program.reward.unit),
    programClaims:integer(s.programClaimsUsed),referrerMonthClaims:integer(s.memberClaimsUsed),
    programRewardUnits:limitQuantity(d.unit,s.programRewardUsed),referrerMonthRewardUnits:limitQuantity(d.unit,s.memberRewardUsed),
  }:undefined;
  const decision=simulateBudgetedReferral(program,facts,{
    tenantId:facts.tenantId,referrerId:1,programId:program.programId,version:program.version,
    monthKey:period,qualifyingCount:count,alreadyAwarded:prior,
  },usage);
  return {outcome:decision.reward,reason:decision.reason,period,discount:program.friendDiscountBps,prior};
}

type ScopeOption={id:number;name:string};
type DraftScope={branches:ScopeOption[];services:ScopeOption[];truncated:boolean};
type SavedDraft={programId:string;version:number;name:string;rules:DraftRules};
const endpoint='/api/admin/cut-club/referrals/programs';
function readSaved(raw:unknown):SavedDraft{
  if(!raw||typeof raw!=='object')throw Error('INVALID_RESPONSE');
  const row=raw as Record<string,unknown>;
  if(typeof row.programId!=='string'||typeof row.version!=='number'||!Number.isInteger(row.version)||row.version<1||row.version>10000)throw Error('INVALID_RESPONSE');
  const validated=parseDraftSave({programId:row.programId,expectedVersion:Math.min(row.version,9999),name:row.name,rules:row.rules});
  return {programId:row.programId,version:row.version,name:validated.name,rules:validated.rules};
}
function fromRules(r:DraftRules):Draft{
  const display=(n:number)=>String(r.reward.unit==='COINS'?n:n/100);
  const cap=(n:number|null|undefined)=>n==null?'':String(n);
  const rewardCap=(n:number|null|undefined)=>n==null?'':String(r.reward.unit==='CREDIT_MINOR'?n/100:n);
  return {...initialDraft(),priority:String(r.priority),start:r.startsAtUtc?.slice(0,-1)??'',end:r.endsAtUtc?.slice(0,-1)??'',
    zone:r.timeZone,audience:r.inviteeAudience,inactiveDays:String(r.inactiveDays),referrerSegments:r.referrerSegments.join(','),
    inviteeSegments:r.inviteeSegments.join(','),branches:r.branchIds.join(','),services:r.serviceIds.join(','),
    minimum:String(r.minimumInvoiceMinor/100),discount:String(r.friendDiscountBps/100),
    kind:r.reward.kind,unit:r.reward.unit,
    programClaimsCap:cap(r.limits?.maxProgramClaims),memberClaimsCap:cap(r.limits?.maxReferrerMonthClaims),
    programRewardCap:rewardCap(r.limits?.maxProgramRewardUnits),memberRewardCap:rewardCap(r.limits?.maxReferrerMonthRewardUnits),
    ...(r.reward.kind==='MONTHLY_TIERS'?{tiers:r.reward.tiers.map(t=>({count:String(t.count),total:display(t.total)}))}:{amount:display(r.reward.amount)})};
}
/** Simulation is local; only explicit user actions call the draft-only API. */
export default function ReferralProgramBuilder(){
  const [draft,setDraft]=useState<Draft>(initialDraft);
  const [scenario,setScenario]=useState<Scenario>(initialScenario);
  const [result,setResult]=useState<ReturnType<typeof calculate>|null>(null);
  const [error,setError]=useState('');
  const [name,setName]=useState('');
  const [selected,setSelected]=useState<SavedDraft|null>(null);
  const [rows,setRows]=useState<SavedDraft[]|null>(null);
  const [scope,setScope]=useState<DraftScope|null>(null);
  const [hasMore,setHasMore]=useState(false);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [blocked,setBlocked]=useState(false);
  const [dirty,setDirty]=useState(false);
  const [pendingSelection,setPendingSelection]=useState<SavedDraft|null|undefined>(undefined);
  const lock=useRef(false);
  function begin(){if(lock.current)return false;lock.current=true;setBusy(true);setNotice('');return true;}
  function end(){lock.current=false;setBusy(false);}
  function open(row:SavedDraft|null){
    setSelected(row);setName(row?.name??'');setDraft(row?fromRules(row.rules):initialDraft());
    setDirty(false);setBlocked(false);setPendingSelection(undefined);setResult(null);setError('');setNotice('');
  }
  function choose(row:SavedDraft|null){if(dirty||blocked)setPendingSelection(row);else open(row);}
  async function load(){
    if(!begin())return;
    try{
      const res=await fetch(endpoint,{cache:'no-store',credentials:'same-origin'});
      const body=await res.json();
      if(!res.ok||body.ok!==true){
        setNotice(body.code==='DRAFTS_DISABLED'?'حفظ المسودات غير مفعّل حاليًا. المحاكاة متاحة.':'تعذر قراءة المسودات.');return;
      }
      if(!Array.isArray(body.rows)||body.rows.length>100||typeof body.hasMore!=='boolean')throw Error('INVALID_RESPONSE');
      const list:SavedDraft[]=body.rows.map(readSaved);
      if(new Set(list.map(r=>r.programId.toLowerCase())).size!==list.length)throw Error('INVALID_RESPONSE');
      setRows(list);setHasMore(body.hasMore);
      setNotice(blocked?'راجع القائمة واختر المسودة الصحيحة قبل متابعة الحفظ.':'تم تحميل المسودات.');
    }catch{setNotice('تعذر قراءة المسودات. لم تتغير القواعد الحالية.');}
    finally{end();}
  }
  async function loadScope(){
    if(!begin())return;
    try{
      const res=await fetch(endpoint+'/scope',{cache:'no-store',credentials:'same-origin'});
      const body=await res.json();
      const valid=(items:unknown,max:number):items is ScopeOption[]=>Array.isArray(items)&&items.length<=max&&items.every(x=>x&&Number.isInteger(x.id)&&x.id>0&&typeof x.name==='string')&&new Set(items.map(x=>x.id)).size===items.length;
      if(!res.ok||body.ok!==true||!valid(body.branches,200)||!valid(body.services,500)||typeof body.truncated!=='boolean')throw Error('INVALID_SCOPE');
      setScope({branches:body.branches,services:body.services,truncated:body.truncated});setNotice('تم تحميل نطاق المنشأة.');
    }catch{setNotice('تعذر تحميل الفروع والخدمات. لم تتغير القواعد الحالية.');}
    finally{end();}
  }
  function toggleScope(key:'branches'|'services',id:number,checked:boolean){
    const values=keys(draft[key]);
    const next=checked?[...new Set([...values,String(id)])]:values.filter(v=>v!==String(id));
    change(key,next.join(','));
  }
  async function save(){
    if(blocked||!dirty||!begin())return;
    let payload;
    try{
      const {tenantId: _tenant,programId: _id,version: _version,enabled: _enabled,...rules}=build(draft);
      payload=parseDraftSave({programId:selected?.programId??null,expectedVersion:selected?.version??0,name,rules});
    }catch{setNotice('راجع اسم البرنامج والقواعد والمكافآت قبل الحفظ.');end();return;}
    try{
      const res=await fetch(endpoint,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
      const body=await res.json();
      if(!res.ok||body.ok!==true){
        if(body.code==='VERSION_CONFLICT'||body.code==='DRAFT_NOT_FOUND'){
          setBlocked(true);setNotice('الإصدار تغيّر. حمّل المسودات واختر أحدث إصدار بعد مراجعة تعديلاتك.');
        }else if(['DRAFTS_DISABLED','INVALID_DRAFT','INVALID_ACTOR','INVALID_ORIGIN_OR_CONTENT','DRAFT_TOO_LARGE','INVALID_SCOPE'].includes(body.code)){
          setNotice(body.code==='DRAFTS_DISABLED'?'حفظ المسودات غير مفعّل حاليًا.':body.code==='INVALID_SCOPE'?'أحد الفروع أو الخدمات غير متاح للمنشأة. راجع النطاق.':'لم يتم قبول المسودة.');
        }else{setBlocked(true);setNotice('نتيجة الحفظ غير مؤكدة. حمّل المسودات وتحقق منها قبل أي محاولة أخرى.');}
        return;
      }
      const saved=readSaved(body.draft);
      if(saved.version!==payload.expectedVersion+1||
        (payload.programId&&saved.programId.toLowerCase()!==payload.programId.toLowerCase())||
        saved.name!==payload.name||JSON.stringify(saved.rules)!==JSON.stringify(payload.rules))throw Error('INVALID_RESPONSE');
      setSelected(saved);setName(saved.name);setDirty(false);
      setRows(old=>[saved,...(old??[]).filter(r=>r.programId.toLowerCase()!==saved.programId.toLowerCase())].slice(0,100));
      setNotice('تم حفظ المسودة — الإصدار '+saved.version+'. لم يتم نشر البرنامج.');
    }catch{setBlocked(true);setNotice('نتيجة الحفظ غير مؤكدة. حمّل المسودات وتحقق منها قبل أي محاولة أخرى.');}
    finally{end();}
  }
  function change<K extends keyof Draft>(key:K,value:Draft[K]){setDraft(d=>({...d,[key]:value,...(key==='unit'&&d.unit!==value?{programRewardCap:'',memberRewardCap:''}:{})}));if(key!=='enabled')setDirty(true);setResult(null);setError('');}
  function fact<K extends keyof Scenario>(key:K,value:Scenario[K]){setScenario(s=>({...s,[key]:value}));setResult(null);setError('');}
  function preset(monthly:boolean){
    setDraft(monthly?initialDraft():{...initialDraft(),kind:'PER_REFERRAL',unit:'VOUCHER_BPS',priority:'0'});
    setDirty(true);setResult(null);setError('');
  }
  function run(){
    try{setResult(calculate(draft,scenario));setError('');}
    catch(e){setResult(null);setError(e instanceof Error&&/^[\u0600-\u06FF]/.test(e.message)?e.message:'راجع الفترة والنسب والشرائح والمستويات والقيم المدخلة. يجب أن تزيد المستويات والمكافآت بالترتيب.');}
  }
  const text=(label:string,key:Extract<keyof Draft,string>,type='text')=>
    <Field label={label}><Input type={type} step={type==='datetime-local'?0.001:undefined} value={String(draft[key])} onChange={e=>change(key,e.target.value as never)}/></Field>;
  const hasLimits=[draft.programClaimsCap,draft.memberClaimsCap,draft.programRewardCap,draft.memberRewardCap].some(v=>v.trim()!=='');
  const simText=(label:string,key:Extract<keyof Scenario,string>,type='text')=>
    <Field label={label}><Input type={type} value={String(scenario[key])} onChange={e=>fact(key,e.target.value as never)}/></Field>;
  return <section dir="rtl" className="space-y-5" aria-label="مصمم برامج الإحالات">
    <div className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-4">
      <h2 className="text-lg font-bold">مصمم برامج الإحالات</h2>
      <p className="mt-1 text-sm">تصميم ومحاكاة وحفظ واعتماد إداري للبرامج — لا تشغيل مالي أو صرف مكافآت. بيانات المحاكاة افتراضية، ومعرّفات النطاق لم تُعتمد بعد.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="button" disabled={busy||pendingSelection!==undefined} variant="outline" onClick={()=>preset(false)}>قالب 50% / 20%</Button>
        <Button type="button" disabled={busy||pendingSelection!==undefined} variant="outline" onClick={()=>preset(true)}>تحدي شهري 20 / 45 / 75</Button>
      </div>
    </div>
    <fieldset disabled={busy||pendingSelection!==undefined} className="space-y-5 min-w-0">
    <div className="space-y-3 rounded-xl border p-4">
      <h3 className="font-semibold">البرامج المحفوظة</h3>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={load}>تحميل المسودات</Button>
        <Button type="button" variant="outline" onClick={()=>choose(null)}>مسودة جديدة</Button>
      </div>
      {rows!==null&&<div className="space-y-2 max-h-60 overflow-auto">
        {!rows.length&&<p className="text-sm text-muted-foreground">لا توجد مسودات محفوظة.</p>}
        {rows.map(row=><div key={row.programId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2">
          <div className="min-w-0 break-words"><strong>{row.name}</strong> <span className="text-sm text-muted-foreground">الإصدار {row.version}</span></div>
          <Button type="button" variant="outline" aria-label={'فتح '+row.name} onClick={()=>choose(row)}>فتح</Button>
        </div>)}
        {hasMore&&<p className="text-xs text-muted-foreground">تُعرض أحدث 100 مسودة فقط.</p>}
      </div>}
      <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
        <Field label="اسم البرنامج"><Input maxLength={120} value={name} onChange={e=>{setName(e.target.value);setDirty(true);}}/></Field>
        <Button type="button" disabled={!dirty||blocked||(selected?.version??0)>=10000} onClick={save}>{selected?'حفظ إصدار جديد':'حفظ المسودة'}</Button>
      </div>
      <p className="text-xs text-muted-foreground">{selected?'الإصدار المفتوح: '+selected.version:'مسودة غير محفوظة'}{dirty?' — تعديلات غير محفوظة':''}</p>
      {notice&&<p role="status" data-testid="draft-save-notice" className="text-sm">{notice}</p>}
      {blocked&&<p className="text-sm text-muted-foreground">الحفظ متوقف لحين مراجعة المسودات. فتح مسودة أخرى يستبدل التعديلات الحالية.</p>}
    </div>
    {selected&&!dirty&&!blocked&&<ReferralLifecyclePanel key={selected.programId+":"+selected.version} programId={selected.programId} version={selected.version}/>}
    {selected&&!dirty&&!blocked&&<ReferralProgramAnalyticsPanel key={"analytics:"+selected.programId+":"+selected.version} programId={selected.programId}/>}
    {selected&&dirty&&<p className="text-sm text-muted-foreground">احفظ التعديلات قبل مراجعة اعتماد البرنامج.</p>}
    <div className="grid gap-4 xl:grid-cols-2">
      <div className="space-y-4 rounded-xl border p-4">
        <h3 className="font-semibold">1. قواعد البرنامج</h3>
        <Toggle label="البرنامج نشط في المحاكاة" value={draft.enabled} onChange={v=>change('enabled',v)}/>
        <div className="grid gap-3 sm:grid-cols-2">
          {text('أولوية البرنامج','priority','number')}
          {text('المنطقة الزمنية','zone')}
          {text('بداية البرنامج (UTC)','start','datetime-local')}
          {text('نهاية البرنامج (UTC) — غير شاملة','end','datetime-local')}
          <Field label="شريحة العميل المدعو"><select className={selectClass} value={draft.audience} onChange={e=>change('audience',e.target.value as Draft['audience'])}><option value="NEW">جديد فقط</option><option value="INACTIVE">غير نشط</option><option value="ALL">الجميع</option></select></Field>
          {draft.audience==='INACTIVE'&&text('أيام عدم النشاط','inactiveDays','number')}
          {text('شرائح صاحب الكود (بفواصل)','referrerSegments')}
          {text('شرائح المدعو (بفواصل)','inviteeSegments')}
          <div className="space-y-2 rounded-lg border p-3">
            <p className="text-sm font-medium">الشرائح المتاحة للاعتماد الإداري</p>
            {(['referrerSegments','inviteeSegments'] as const).map(key=><div key={key} className="space-y-1">
              <p className="text-xs">{key==='referrerSegments'?'صاحب الكود':'المدعو'}</p>
              <div className="flex flex-wrap gap-2">{referralFixedSegments.map(segment=>
                <Toggle key={segment.key} label={segment.label} value={draft[key].split(',').map(v=>v.trim()).includes(segment.key)}
                  onChange={checked=>{const values=draft[key].split(',').map(v=>v.trim()).filter(Boolean).filter(v=>v!==segment.key);
                    change(key,[...values,...(checked?[segment.key]:[])].join(','));}}/>)}</div>
            </div>)}
            <p className="text-xs text-muted-foreground">حدود مخصصة: VISITS_AT_LEAST_5 تعني 5 فواتير مدفوعة، وSPEND_MINOR_AT_LEAST_100000 تعني إنفاق 1000 جنيه. أضفها في حقل الشرائح. يكفي تطابق شريحة واحدة داخل كل قائمة، مع تطبيق باقي شروط البرنامج. بيانات العملاء الحقيقية تحت الاختبار؛ لا تشغيل مالي.</p>
          </div>
          {text('معرّفات الفروع (بفواصل)','branches')}
          {text('معرّفات الخدمات (بفواصل)','services')}
          {text('الحد الأدنى للفاتورة (جنيه)','minimum','number')}
          {text('خصم المدعو (%)','discount','number')}
        </div>
        <div className="space-y-2 rounded-lg border p-3">
          <Button type="button" variant="outline" onClick={loadScope}>تحميل فروع وخدمات المنشأة</Button>
          {scope&&<>
            <p className="text-xs text-muted-foreground">اختر الفروع وعناصر الكتالوج المسعّرة. حفظ المسودة يتحقق من الملكية والنشاط؛ الأهلية المالية تحتاج تحققًا منفصلًا.</p>
            {(['branches','services'] as const).map(key=><div key={key}>
              <h4 className="text-sm font-medium">{key==='branches'?'الفروع':'الكتالوج'}</h4>
              <div className="max-h-40 overflow-y-auto space-y-1">
                {scope[key].map(item=><Toggle key={item.id} label={item.name+' (#'+item.id+')'} value={keys(draft[key]).includes(String(item.id))} onChange={v=>toggleScope(key,item.id,v)}/>)}
              </div>
            </div>)}
            {scope.truncated&&<p className="text-xs text-muted-foreground">القائمة محدودة؛ لا تعتبرها حصرًا كاملًا.</p>}
          </>}
        </div>
        <p className="text-xs text-muted-foreground">اترك قوائم الشرائح والفروع والخدمات فارغة لعدم التقييد. التوقيت المدخل UTC، والشهر يحسب حسب المنطقة الزمنية.</p>
        <h3 className="font-semibold">2. المكافأة والمستويات</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="طريقة المكافأة"><select className={selectClass} value={draft.kind} onChange={e=>{
            const kind=e.target.value as Draft['kind'];
            setDraft(d=>({...d,kind,...(kind==='MONTHLY_TIERS'&&d.unit==='VOUCHER_BPS'?{unit:'CREDIT_MINOR' as const,programRewardCap:'',memberRewardCap:''}:{})}));setDirty(true);setResult(null);setError('');
          }}><option value="PER_REFERRAL">لكل إحالة</option><option value="MONTHLY_TIERS">تراكمي خلال الشهر</option></select></Field>
          <Field label="نوع المكافأة"><select className={selectClass} value={draft.unit} onChange={e=>change('unit',e.target.value as RewardUnit)}>
            <option value="CREDIT_MINOR">رصيد بالجنيه</option><option value="COINS">نقاط</option>{draft.kind==='PER_REFERRAL'&&<option value="VOUCHER_BPS">قسيمة خصم %</option>}
          </select></Field>
        </div>
        {draft.kind==='PER_REFERRAL'?text('قيمة المكافأة','amount','number'):<>
          {draft.tiers.map((tier,i)=><div key={i} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
            <Field label={'عدد الإحالات للمستوى '+(i+1)}><Input type="number" min={1} value={tier.count} onChange={e=>change('tiers',draft.tiers.map((t,j)=>j===i?{...t,count:e.target.value}:t))}/></Field>
            <Field label={'إجمالي المكافأة للمستوى '+(i+1)}><Input type="number" min={0} value={tier.total} onChange={e=>change('tiers',draft.tiers.map((t,j)=>j===i?{...t,total:e.target.value}:t))}/></Field>
            <Button type="button" variant="outline" disabled={draft.tiers.length===1} aria-label={'حذف المستوى '+(i+1)} onClick={()=>change('tiers',draft.tiers.filter((_,j)=>i!==j))}>حذف</Button>
          </div>)}
          <Button type="button" variant="outline" disabled={draft.tiers.length>=100} onClick={()=>change('tiers',[...draft.tiers,{count:'',total:''}])}>إضافة مستوى</Button>
          <p className="text-xs text-muted-foreground">الإجمالي تراكمي؛ 20 ثم 45 يعني صرف فرق 25 فقط، وليس 45 مرة أخرى.</p>
        </>}
        <div className="space-y-3 rounded-lg border p-3">
          <h3 className="font-semibold">حدود الإحالات وميزانية المكافآت</h3>
          <p className="text-xs text-muted-foreground">فارغ = بلا حد، وصفر يمنع أي استخدام إضافي موجب. الحدود على إجمالي البرنامج عبر إصداراته؛ الشهر بتوقيت البرنامج.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {text('إجمالي الإحالات المسموح بها','programClaimsCap','number')}
            {text('إحالات العميل في الشهر','memberClaimsCap','number')}
            {text('ميزانية المكافآت الإجمالية ('+rewardLimitLabel(draft.unit)+')','programRewardCap','number')}
            {text('سقف مكافآت العميل الشهري ('+rewardLimitLabel(draft.unit)+')','memberRewardCap','number')}
          </div>
          <p className="text-xs text-muted-foreground">السقف بالقيمة الممنوحة أو عدد القسائم، وليس التكلفة الفعلية لخصومات الفواتير. عند تغيير نوع المكافأة أعد تحديد سقفها. لا يتم تجزئة مكافأة المستوى عند تجاوز السقف.</p>
        </div>
      </div>
      <div className="space-y-4 rounded-xl border p-4">
        <h3 className="font-semibold">3. حالة تجريبية</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          {simText('وقت العملية التجريبية (UTC)','date','datetime-local')}
          {simText('فرع العملية','branch','number')}
          {simText('خدمات العملية (بفواصل)','services')}
          {simText('شرائح صاحب الكود التجريبية','referrerSegments')}
          {simText('شرائح المدعو التجريبية','inviteeSegments')}
          {simText('قيمة الفاتورة (جنيه)','invoice','number')}
          {draft.kind==='MONTHLY_TIERS'&&simText('الإحالات السابقة في نفس الشهر','count','number')}
          {scenario.visited&&simText('أيام منذ آخر زيارة مدفوعة','inactiveDays','number')}
        </div>
        {hasLimits&&<div className="space-y-2 rounded-lg border p-3">
          <h4 className="font-medium">الاستخدام السابق للميزانية (بيانات محاكاة)</h4>
          <p className="text-xs text-muted-foreground">أدخل الإجمالي عبر كل الإصدارات، وإجمالي العميل في الشهر نفسه. اكتب صفرًا إذا لم يوجد استخدام سابق.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {simText('إحالات البرنامج السابقة','programClaimsUsed','number')}
            {simText('إحالات العميل السابقة عبر الإصدارات','memberClaimsUsed','number')}
            {simText('مكافآت البرنامج السابقة ('+rewardLimitLabel(draft.unit)+')','programRewardUsed','number')}
            {simText('مكافآت العميل السابقة ('+rewardLimitLabel(draft.unit)+')','memberRewardUsed','number')}
          </div>
        </div>}
        <Toggle label="صاحب الكود لديه زيارة مدفوعة" value={scenario.paid} onChange={v=>fact('paid',v)}/>
        <Toggle label="المدعو لديه زيارة سابقة" value={scenario.visited} onChange={v=>fact('visited',v)}/>
        <Toggle label="الكود نشط" value={scenario.active} onChange={v=>fact('active',v)}/>
        <Toggle label="سبق للمدعو استخدام إحالة" value={scenario.claimed} onChange={v=>fact('claimed',v)}/>
        <Toggle label="إحالة ذاتية" value={scenario.self} onChange={v=>fact('self',v)}/>
        <Button type="button" className="w-full" onClick={run}>حساب المحاكاة</Button>
        {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
        {result&&<div role="status" className="space-y-2 rounded-lg border p-3" data-testid="referral-simulation-result">
          <p className="text-sm text-muted-foreground">شهر المحاسبة: {result.period}</p>
          {result.outcome?<><p className="font-semibold">مؤهل في المحاكاة</p>
            <p>خصم المدعو: {result.discount/100}%</p>
            <p>المكافأة الإضافية: <strong>{format(result.outcome.unit,result.outcome.additionalAward)}</strong></p>
            {result.outcome.cumulativeEntitlement!==null&&<p>الإجمالي التراكمي: <strong>{format(result.outcome.unit,result.outcome.cumulativeEntitlement)}</strong></p>}
          </>:<p>{result.reason&&result.reason!=='INELIGIBLE'?limitReasons[result.reason]:'غير مؤهل وفق القواعد المدخلة.'}</p>}
          <p className="text-xs text-muted-foreground">ليست مكافأة مستحقة أو رصيدًا حقيقيًا.</p>
        </div>}
      </div>
    </div>
    </fieldset>
    {pendingSelection!==undefined&&<div role="alert" className="space-y-2 rounded-lg border p-3"><p>فتح المسودة المطلوبة يستبدل تعديلاتك غير المحفوظة. هل تريد المتابعة؟</p><div className="flex gap-2"><Button type="button" variant="outline" onClick={()=>open(pendingSelection)}>استبدال التعديلات</Button><Button type="button" onClick={()=>setPendingSelection(undefined)}>إلغاء</Button></div></div>}
  </section>;
}
