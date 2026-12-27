'use client';

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle, ArrowLeft, CheckCircle2, Clock3, Link2, LockKeyhole,
  RefreshCw, Search, ShieldCheck, ShieldOff, UserRoundCheck, Users,
} from 'lucide-react';

type Member={
  accountId:string;phoneMasked:string;clientName:string|null;
  linkStatus:'ACTIVE'|'UNLINKED'|'REVIEW_REQUIRED';
  accessStatus:'ENABLED'|'SUSPENDED';createdAt:string;
  /** Server: still waiting on staff (several profiles on the number, or staff unlinked it). */
  waiting?:boolean;
  /** Server: accepted new member whose number has no cashier profile yet. */
  newMember?:boolean;
  legacyPreview?:{records:number;name:string|null;visits:number;points:number;valid:number;expiring:number;lastVisit:string|null}|null;
};
type Split={balance:number;valid:number;expiring:number};
type Candidate={clientId:number;name:string|null;visits:number|null;hasLoyalty:boolean;linkedElsewhere:boolean;
  points?:Split|null;lastVisit?:string|null;tierName?:string|null};
type Tab='all'|'review'|'active'|'suspended';
const panel='rounded-xl border border-border bg-card';
const field='w-full min-h-11 rounded-lg border border-border bg-background px-4 text-sm text-foreground outline-none placeholder:text-muted-foreground focus:border-warning/60';
const button='inline-flex min-h-10 items-center justify-center gap-2 rounded-xl px-4 text-sm font-bold transition disabled:cursor-not-allowed disabled:opacity-40';
const num=(n:number|null|undefined)=>new Intl.NumberFormat('ar-EG-u-nu-latn',{maximumFractionDigits:2}).format(Number(n)||0);
const dateLabel=(raw:string|null|undefined)=>{if(!raw)return '';const d=new Date(raw);return Number.isFinite(d.getTime())?d.toLocaleDateString('ar-EG-u-nu-latn'):'';};
const isPending=(m:Member)=>m.waiting??(m.accessStatus==='ENABLED'&&m.linkStatus!=='ACTIVE');
const isActive=(m:Member)=>m.accessStatus==='ENABLED'&&(m.linkStatus==='ACTIVE'||Boolean(m.newMember));
const displayName=(m:Member)=>m.clientName||m.legacyPreview?.name||null;
function PointsSplit({p,days,compact=false}:{p:Split;days:number;compact?:boolean}){
  if(compact)return <span className="text-xs tabular-nums">
    <span className="text-foreground">{num(p.valid)} صالحة</span>
    {p.expiring>0&&<span className="text-muted-foreground"> · {num(p.expiring)} هتنتهي</span>}
  </span>;
  return <div className="mt-3 grid grid-cols-3 gap-2 text-center" aria-label="تفاصيل النقاط القديمة">
    <div className="rounded-lg border border-border bg-muted/40 p-2"><p className="text-[11px] text-muted-foreground">الرصيد القديم</p><p className="mt-1 text-lg font-black tabular-nums">{num(p.balance)}</p></div>
    <div className="rounded-lg border border-success/30 bg-success-soft p-2"><p className="text-[11px] text-success">صالحة</p><p className="mt-1 text-lg font-black tabular-nums text-success">{num(p.valid)}</p><p className="text-[10px] text-muted-foreground">آخر {days} يوم</p></div>
    <div className="rounded-lg border border-border bg-muted/20 p-2 opacity-70"><p className="text-[11px] text-muted-foreground">هتنتهي</p><p className="mt-1 text-lg font-black tabular-nums text-muted-foreground line-through decoration-muted-foreground/50">{num(p.expiring)}</p><p className="text-[10px] text-muted-foreground">أقدم من {days} يوم</p></div>
  </div>;
}
function StateTag({m}:{m:Member}){
  if(m.accessStatus==='SUSPENDED')return <span className="rounded-full border border-destructive/30 bg-destructive-soft px-3 py-1 text-xs font-bold text-destructive">موقوف</span>;
  if(m.linkStatus==='ACTIVE')return <span className="rounded-full border border-success/30 bg-success-soft px-3 py-1 text-xs font-bold text-success">نشط</span>;
  if(m.newMember)return <span className="rounded-full border border-info/30 bg-info-soft px-3 py-1 text-xs font-bold text-info">عضو جديد</span>;
  if(m.linkStatus==='REVIEW_REQUIRED')return <span className="rounded-full border border-warning/30 bg-warning-soft px-3 py-1 text-xs font-bold text-warning">تحت المراجعة</span>;
  return <span className="rounded-full border border-info/30 bg-info-soft px-3 py-1 text-xs font-bold text-info">عضو جديد</span>;
}
export default function CutClubMemberReviewPage(){
  const [items,setItems]=useState<Member[]>([]);
  const [stats,setStats]=useState<{all:number;active:number;review:number;suspended:number}|null>(null);
  const [serverPhone,setServerPhone]=useState<string|null>(null);
  const [selected,setSelected]=useState('');
  const [tab,setTab]=useState<Tab>('all');
  const [search,setSearch]=useState('');
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [candidates,setCandidates]=useState<Candidate[]|null>(null);
  const [candidateLoading,setCandidateLoading]=useState(false);
  const [clientId,setClientId]=useState('');
  const [manual,setManual]=useState(false);
  const [proof,setProof]=useState(false);
  const [reason,setReason]=useState('');

  const reload=useCallback(async(phone?:string)=>{
    setLoading(true);setError('');
    try{
      const url='/api/admin/cut-club/member-link'+(phone?'?phone='+encodeURIComponent(phone):'');
      const res=await fetch(url,{cache:'no-store',credentials:'same-origin'});
      const data=await res.json();
      if(!res.ok||!data.ok)throw new Error(data?.code||'CUT_CLUB_UNAVAILABLE');
      setItems(data.items||[]);
      setStats(data.stats||null);
      if(typeof data.expiryDays==='number')setExpiryDays(data.expiryDays);
    }catch{setError('تعذر تحميل العضويات. تحقق من صلاحيات الإدارة واتصال Casher.');}
    finally{setLoading(false);}
  },[]);
  useEffect(()=>{void reload();},[reload]);
  const [expiryDays,setExpiryDays]=useState(90);
  const [tabChosen,setTabChosen]=useState(false);
  useEffect(()=>{
    const q=new URLSearchParams(window.location.search).get('tab');
    if(q==='review'||q==='active'||q==='suspended'||q==='all'){setTab(q);setTabChosen(true);}
  },[]);
  useEffect(()=>{if(!tabChosen&&stats&&stats.review>0){setTab('review');setTabChosen(true);}},[stats,tabChosen]);
  const current=items.find(a=>a.accountId===selected)||null;
  const counts=useMemo(()=>stats||({
    all:items.length,
    active:items.filter(isActive).length,
    review:items.filter(isPending).length,
    suspended:items.filter(a=>a.accessStatus==='SUSPENDED').length,
  }),[items,stats]);
  const filtered=useMemo(()=>items.filter(a=>{
    if(tab==='active'&&!isActive(a))return false;
    if(tab==='review'&&!isPending(a))return false;
    if(tab==='suspended'&&a.accessStatus!=='SUSPENDED')return false;
    const q=search.trim().toLowerCase();
    return !q||(serverPhone===search.trim())||a.phoneMasked.includes(q)||Boolean(displayName(a)?.toLowerCase().includes(q));
  }).sort((x,y)=>Number(isPending(y))-Number(isPending(x))),[items,tab,search,serverPhone]);

  const choose=async(a:Member)=>{
    setSelected(a.accountId);setError('');setNotice('');setProof(false);setReason('');
    setClientId('');setCandidates(null);setManual(false);
    if(a.linkStatus==='ACTIVE'||a.accessStatus==='SUSPENDED'||a.newMember)return;
    setCandidateLoading(true);
    try{
      const r=await fetch('/api/admin/cut-club/member-link/candidates?accountId='+encodeURIComponent(a.accountId),{
        cache:'no-store',credentials:'same-origin',
      });
      const d=await r.json();
      if(!r.ok||!d.ok)throw Error(d.code||'DENIED');
      setCandidates(d.items||[]);
    }catch{setError('تعذر تحميل السجلات المطابقة. لا تربط حسابًا قبل التحقق من ملكيته.');setCandidates(null);}
    finally{setCandidateLoading(false);}
  };
  const approve=async(e:FormEvent)=>{
    e.preventDefault();
    const id=Number(clientId);
    if(!current||current.accessStatus==='SUSPENDED'||current.linkStatus==='ACTIVE'||!proof||
       !Number.isSafeInteger(id)||id<1)return;
    setBusy(true);setError('');setNotice('');
    try{
      const r=await fetch('/api/admin/cut-club/member-link',{
        method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({accountId:current.accountId,clientId:id,proofType:'IN_PERSON_ID',confirmedInPerson:true}),
      });
      const d=await r.json();
      if(!r.ok||!d.ok)throw Error(d.code||'DENIED');
      setNotice('تم ربط العضوية بعد التحقق من الهوية. المحفظة جاهزة للعضو.');
      setSelected('');await reload(serverPhone||undefined);
    }catch(e){
      setError(e instanceof Error&&e.message==='CLIENT_ALREADY_LINKED'
        ?'سجل العميل مربوط بعضوية أخرى، يجب مراجعة التعارض.'
        :'الربط لم يكتمل. راجع هوية العميل ورقم الموبايل والسجل المختار.');
    }finally{setBusy(false);}
  };
  const moderate=async(action:'SUSPEND'|'RESUME')=>{
    if(!current||reason.trim().length<5||busy)return;
    if(action==='SUSPEND'&&!window.confirm('تأكيد إيقاف CUT CLUB لهذا العضو؟ لن تظهر له المحفظة حتى إعادة التفعيل.'))return;
    setBusy(true);setError('');setNotice('');
    try{
      const r=await fetch('/api/admin/cut-club/member-account',{
        method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({accountId:current.accountId,action,reason:reason.trim()}),
      });
      const d=await r.json();
      if(!r.ok||!d.ok)throw Error(d.code||'DENIED');
      setNotice(action==='SUSPEND'?'تم إيقاف العضوية. العميل هيشوف حالة المراجعة بدون محفظة.':'تم إعادة تفعيل العضوية.');
      setReason('');await reload(serverPhone||undefined);
    }catch{setError('تعذر تحديث حالة العضوية. راجع الصلاحيات وحاول مرة أخرى.');}
    finally{setBusy(false);}
  };

  return <main dir="rtl" lang="ar" className="bg-background py-4 text-foreground">
    <div className="mx-auto max-w-[1500px] space-y-6">
      <header className="flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
        <div className="space-y-2">
                    <h1 className="text-2xl font-black sm:text-3xl">إدارة عضويات CUT CLUB</h1>
          <p className="max-w-2xl text-sm leading-7 text-muted-foreground">راجع الحالات الاستثنائية، اربط السجلات القديمة بعد التحقق من الهوية، أو أوقف حساب عضو بدون المساس بنقاطه.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a href="/admin/cut-club/member-support" className={button+' border border-border text-foreground hover:bg-muted'}>دعم الأعضاء <ArrowLeft size={15}/></a>
          <button type="button" onClick={()=>void reload()} disabled={loading} className={button+' border border-border bg-muted text-foreground hover:bg-muted'}>
            <RefreshCw size={16} className={loading?'animate-spin':''}/> تحديث
          </button>
        </div>
      </header>
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="ملخص حالات العضوية">
        {([
          {id:'all' as Tab,label:'إجمالي الأعضاء',value:counts.all,icon:Users,color:'text-warning'},
          {id:'active' as Tab,label:'نشط',value:counts.active,icon:UserRoundCheck,color:'text-success'},
          {id:'review' as Tab,label:'مستنيين مراجعة',value:counts.review,icon:Clock3,color:'text-warning'},
          {id:'suspended' as Tab,label:'موقوف',value:counts.suspended,icon:ShieldOff,color:'text-destructive'},
        ]).map(t=><button key={t.id} type="button" onClick={()=>setTab(t.id)}
          className={panel+' flex items-center justify-between gap-2 p-4 text-right transition hover:border-warning/40 '+(tab===t.id?'!border-warning/60 bg-warning-soft':'')}>
          <div><p className="text-xs text-muted-foreground">{t.label}</p><p className="mt-2 text-2xl font-black tabular-nums">{t.value}</p></div>
          <t.icon className={t.color} size={22}/>
        </button>)}
      </section>
      {error&&<div role="alert" className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive-soft px-4 py-3 text-sm text-destructive"><AlertTriangle size={17}/>{error}</div>}
      {notice&&<div role="status" className="flex items-center gap-2 rounded-xl border border-success/30 bg-success-soft px-4 py-3 text-sm text-success"><CheckCircle2 size={18}/>{notice}</div>}
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.35fr)_minmax(350px,1fr)]">
        <section className={panel+' overflow-hidden'}>
          <div className="border-b border-border p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-bold">الأعضاء <span className="text-xs font-normal text-muted-foreground">(أحدث 200 حساب)</span></h2>
              <span className="text-xs text-muted-foreground">{filtered.length} نتيجة</span>
            </div>
            <label className="relative mt-4 block">
              <Search size={18} className="absolute right-4 top-1/2 -translate-y-1/2 text-muted-foreground"/>
              <input aria-label="بحث عن عضو" className={field+' pr-11'} value={search} onChange={e=>{
                setSearch(e.target.value);
                if(serverPhone){setServerPhone(null);void reload();}
              }} placeholder="بحث بالاسم أو رقم الموبايل"/>
            </label>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] leading-5 text-muted-foreground">بحث الاسم في آخر 200 حساب، أو أدخل رقم كامل للبحث في كل الأعضاء.</p>
              <button type="button" className={button+' border border-warning/30 text-warning hover:bg-muted'}
                onClick={()=>{
                  if(!/^(?:01[0125]\\d{8}|(?:\\+?20|0020)1[0125]\\d{8})$/.test(search.trim())){
                    setError('اكتب رقم موبايل مصري كامل علشان نبحث في كل الحسابات.');return;
                  }
                  setError('');setServerPhone(search.trim());void reload(search.trim());
                }}>
                <Search size={15}/> بحث بالرقم في كل الحسابات
              </button>
            </div>
          </div>
          {loading?<div className="p-8 text-center text-muted-foreground">جاري تحميل العضويات…</div>
            :filtered.length===0?<div className="px-5 py-14 text-center text-sm text-muted-foreground">مفيش حسابات مطابقة للبحث أو الفلتر.</div>
            :<div className="max-h-[650px] overflow-y-auto divide-y divide-border">
              {filtered.map(a=><button key={a.accountId} type="button" onClick={()=>void choose(a)}
                className={'flex w-full items-center gap-3 px-4 py-4 text-right transition hover:bg-muted sm:px-5 '+(selected===a.accountId?'bg-warning-soft':'')}>
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-warning-soft text-warning"><Users size={19}/></div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-bold">{displayName(a)||'عضو جديد بدون سجل قديم'}</p>
                  <p dir="ltr" className="mt-1 text-right text-xs tabular-nums text-muted-foreground">{a.phoneMasked}</p>
                  {isPending(a)&&a.legacyPreview&&<p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span>{num(a.legacyPreview.visits)} زيارة</span>
                    {a.legacyPreview.lastVisit&&<span>آخر زيارة {dateLabel(a.legacyPreview.lastVisit)}</span>}
                    <PointsSplit p={{balance:a.legacyPreview.points,valid:a.legacyPreview.valid,expiring:a.legacyPreview.expiring}} days={expiryDays} compact/>
                    {a.legacyPreview.records>1&&<span className="text-warning">{a.legacyPreview.records} سجلات بنفس الرقم</span>}
                  </p>}
                </div>
                <div className="flex shrink-0 flex-col items-end gap-2"><StateTag m={a}/><span className="text-[11px] text-muted-foreground">{dateLabel(a.createdAt)}</span></div>
              </button>)}
            </div>}
        </section>
        <section className={panel+' p-5 sm:p-6'}>
          {!current?<div className="py-14 text-center">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-warning/30 bg-warning-soft"><ShieldCheck className="text-warning"/></div>
            <h2 className="mt-5 text-lg font-black">اختار عضو من القائمة</h2>
            <p className="mt-2 text-sm leading-7 text-muted-foreground">هتظهر بيانات الربط والحالة والاختيارات المتاحة للعضو المحدد.</p>
          </div>:<>
            <div className="mb-5 flex items-start justify-between gap-3">
              <div><p className="text-xs font-bold text-warning">بيانات العضو</p>
                <h2 className="mt-2 text-xl font-black">{displayName(current)||'عضو جديد'}</h2>
                <p dir="ltr" className="mt-1 text-right text-sm text-muted-foreground">{current.phoneMasked}</p>
              </div><StateTag m={current}/>
            </div>
            <div className="rounded-xl border border-border bg-muted/40 p-4 text-sm leading-7 text-foreground">
              {current.accessStatus==='SUSPENDED'
                ?'الحساب موقوف من الإدارة. المحفظة والأرصدة الخاصة مخفية حتى إعادة التفعيل.'
                :current.linkStatus==='ACTIVE'
                  ?'العضو مرتبط بسجل عميل معتمد، ويقدر يشوف محفظته.'
                  :current.linkStatus==='REVIEW_REQUIRED'
                    ?'رقم واتساب متحقق منه، لكن بيانات العميل القديمة تحتاج مراجعة هوية قبل إظهار المحفظة.'
                    :'عضو جديد مقبول ومفعّل. رقمه لسه ملوش ملف في الكاشير، وأول ما الملف يتعمل في زيارته الأولى بيترَبط لوحده.'}
            </div>
            {current.accessStatus==='ENABLED'&&current.linkStatus!=='ACTIVE'&&!current.newMember&&<form onSubmit={approve} className="mt-6 space-y-4">
              <h3 className="flex items-center gap-2 font-bold"><Link2 size={18} className="text-warning"/> ربط سجل عميل قديم</h3>
              {candidateLoading?<p className="text-sm text-muted-foreground">جاري جلب السجلات المطابقة…</p>:
                candidates?.length ?<div className="space-y-2">
                  {candidates.length>1&&<p className="rounded-lg border border-warning/30 bg-warning-soft px-3 py-2 text-xs leading-6 text-warning">الرقم مستخدم في أكتر من سجل. لازم التأكد من العميل شخصيًا؛ ممنوع الاختيار تلقائيًا.</p>}
                  {candidates.map(c=><label key={c.clientId} className={'block cursor-pointer rounded-xl border p-3 text-sm transition-colors '+
                    (clientId===String(c.clientId)?'border-warning/60 bg-warning-soft/40 ':'border-border ')+(c.linkedElsewhere?'opacity-45':'hover:bg-muted/60')}>
                    <span className="flex items-center gap-3">
                      <input type="radio" name="client" disabled={c.linkedElsewhere} checked={clientId===String(c.clientId)} onChange={()=>{setClientId(String(c.clientId));setProof(false);}}/>
                      <span className="flex-1"><strong className="block">{c.name||'بدون اسم'}</strong>
                        <span className="text-xs text-muted-foreground">سجل رقم {c.clientId} · {num(c.visits)} زيارة{c.lastVisit?' · آخر زيارة '+dateLabel(c.lastVisit):''}{c.tierName?' · '+c.tierName:''}</span></span>
                      {c.linkedElsewhere&&<span className="text-xs text-destructive">مرتبط بعضوية تانية</span>}
                    </span>
                    {c.points?<PointsSplit p={c.points} days={expiryDays}/>
                      :<span className="mt-2 block text-xs text-muted-foreground">السجل ده مالوش رصيد نقاط قديم.</span>}
                  </label>)}
                  <p className="text-[11px] leading-5 text-muted-foreground">النقاط الصالحة هي اللي اتكسبت في آخر {expiryDays} يوم، والصرف بيتحسب من الأقدم الأول. الاعتماد دلوقتي بيربط الرصيد كله زي ما هو، ومش بيشيل النقاط القديمة لحد ما قاعدة الانتهاء تتطبق.</p>
                </div>:candidates?.length===0?<p className="text-sm text-muted-foreground">مفيش سجل قديم بنفس الرقم؛ العضو يقدر يستخدم CUT CLUB بدون محفظة تاريخية.</p>:null}
              {manual?<label className="block text-sm font-semibold">ClientID بعد مراجعة الإدارة
                <input type="number" min="1" value={clientId} onChange={e=>{setClientId(e.target.value);setProof(false);}} className={field+' mt-2'} placeholder="رقم سجل العميل"/>
              </label>:<button type="button" onClick={()=>setManual(true)} className="text-xs text-warning underline underline-offset-4">إدخال ClientID يدويًا</button>}
              <label className="flex items-start gap-3 text-xs leading-6 text-foreground">
                <input type="checkbox" checked={proof} onChange={e=>setProof(e.target.checked)} className="mt-1"/>
                أؤكد أني راجعت هوية العميل داخل الفرع وأن رقم السجل يخصه فعلًا.
              </label>
              <button type="submit" disabled={!proof||!clientId||busy||candidateLoading} className={button+' w-full bg-warning text-warning-foreground hover:bg-warning/90'}><Link2 size={16}/> اعتماد ربط المحفظة</button>
            </form>}
            <div className="mt-6 space-y-3 border-t border-border pt-5">
              <h3 className="flex items-center gap-2 font-bold">{current.accessStatus==='SUSPENDED'?<ShieldCheck size={18} className="text-success"/>:<LockKeyhole size={18} className="text-warning"/>}
                {current.accessStatus==='SUSPENDED'?'إعادة تفعيل الحساب':'إيقاف وصول العضو'}</h3>
              <p className="text-xs leading-6 text-muted-foreground">الإجراء بيغيّر الوصول للعضوية فقط، من غير حذف Coins أو القسائم. كل تغيير بيتسجل باسم الموظف والسبب.</p>
              <textarea value={reason} onChange={e=>setReason(e.target.value)} rows={3} maxLength={300}
                placeholder="سبب الإجراء (5 حروف على الأقل)" aria-label="سبب تغيير حالة العضوية"
                className={field+' resize-y py-3'}/>
              {current.accessStatus==='SUSPENDED'
                ?<button type="button" disabled={busy||reason.trim().length<5} onClick={()=>void moderate('RESUME')} className={button+' w-full bg-success-soft text-success ring-1 ring-success/30 hover:bg-success-soft'}><ShieldCheck size={17}/> إعادة التفعيل</button>
                :<button type="button" disabled={busy||reason.trim().length<5} onClick={()=>void moderate('SUSPEND')} className={button+' w-full bg-destructive-soft text-destructive ring-1 ring-destructive/30 hover:bg-destructive-soft'}><ShieldOff size={17}/> إيقاف CUT CLUB للعضو</button>}
            </div>
          </>}
        </section>
      </div>
    </div>
  </main>;
}
