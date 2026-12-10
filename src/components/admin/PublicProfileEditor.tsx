'use client';

import { useCallback, useEffect, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  PUBLIC_PROFILE_DAYS, validateBranchPublicProfile, validateBarberPublicProfile, publicDirectionsUrl,
  type BranchPublicProfile, type BarberPublicProfile, type PublicProfileDay, type PublicWeeklyHours,
} from '@/lib/publicProfiles/profileContract';

type ServiceOption = { id: number; name: string };
const emptyBranch: BranchPublicProfile = { addressEn:null, landmarkAr:null, landmarkEn:null, whatsapp:null, weeklyHours:null, coordinates:null };
const emptyBarber: BarberPublicProfile = { shortBioAr:null, shortBioEn:null, bioAr:null, bioEn:null, specialtyServiceIds:[] };
const days: Record<PublicProfileDay,string> = { mon:'الاثنين', tue:'الثلاثاء', wed:'الأربعاء', thu:'الخميس', fri:'الجمعة', sat:'السبت', sun:'الأحد' };
const emptyWeek = (): PublicWeeklyHours => ({ mon:null,tue:null,wed:null,thu:null,fri:null,sat:null,sun:null });
const fieldClass = 'grid gap-1 text-sm';
const textAreaClass = 'min-h-20 w-full rounded-md border border-border bg-background p-2 text-sm';

export default function PublicProfileEditor({ branchId, empId }: { branchId: number; empId?: number }) {
  // Parent keys the editor by branch and employee so unsaved data never crosses scope.
  const uid = useId();
  const isBarber = empId !== undefined;
  const endpoint = `/api/admin/branches/${branchId}/public-profile${isBarber ? '?empId='+empId : ''}`;
  const [branch,setBranch] = useState(emptyBranch);
  const [barber,setBarber] = useState(emptyBarber);
  const [latitude,setLatitude] = useState('');
  const [longitude,setLongitude] = useState('');
  const [services,setServices] = useState<ServiceOption[]>([]);
  const [search,setSearch] = useState('');
  const [revision,setRevision] = useState(0);
  const [published,setPublished] = useState(false);
  const [dirty,setDirty] = useState(false);
  const [confirmed,setConfirmed] = useState(false);
  const [loading,setLoading] = useState(true);
  const [busy,setBusy] = useState(false);
  const [ready,setReady] = useState(false);
  const [error,setError] = useState('');
  const [message,setMessage] = useState('');

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true); setReady(false); setError(''); setMessage('');
    try {
      const response = await fetch(endpoint,{ cache:'no-store',credentials:'same-origin',signal });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || 'تعذر تحميل بيانات الموقع');
      if (signal?.aborted) return;
      if (isBarber) {
        const raw = data.profile ?? {};
        const parsed = validateBarberPublicProfile(raw, new Set<number>(Array.isArray(raw.specialtyServiceIds) ? raw.specialtyServiceIds : []));
        if (!parsed.ok) throw new Error('البيانات المحفوظة تحتاج مراجعة');
        setBarber(parsed.value);
      } else {
        const parsed = validateBranchPublicProfile(data.profile ?? {});
        if (!parsed.ok) throw new Error('البيانات المحفوظة تحتاج مراجعة');
        setBranch(parsed.value);
        setLatitude(parsed.value.coordinates ? String(parsed.value.coordinates.latitude) : '');
        setLongitude(parsed.value.coordinates ? String(parsed.value.coordinates.longitude) : '');
      }
      setServices(Array.isArray(data.services) ? data.services : []);
      setRevision(data.revision); setPublished(data.published === true);
      setDirty(false); setConfirmed(false); setReady(true);
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : 'تعذر الاتصال');
    } finally { if (!signal?.aborted) setLoading(false); }
  },[endpoint,isBarber]);

  useEffect(() => { const controller = new AbortController(); void load(controller.signal); return () => controller.abort(); },[load]);

  function changed() { setDirty(true); setConfirmed(false); setMessage(''); }
  function changeBranch<K extends keyof BranchPublicProfile>(key:K,value:BranchPublicProfile[K]) {
    changed(); setBranch(prev=>({...prev,[key]:value}));
  }
  function changeBarber<K extends keyof BarberPublicProfile>(key:K,value:BarberPublicProfile[K]) {
    changed(); setBarber(prev=>({...prev,[key]:value}));
  }

  async function submit(action:'draft'|'publish'|'unpublish') {
    if (busy || !ready || (action==='publish' && (!confirmed || dirty || revision===0))) return;
    setError(''); setMessage('');
    let profile: unknown;
    if (action==='draft') {
      let candidate = branch;
      if (!isBarber) {
        const lat = latitude.trim(), lng = longitude.trim();
        if (Boolean(lat)!==Boolean(lng)) { setError('أدخل خط العرض وخط الطول معًا'); return; }
        if (lat && (!/^-?\d+(\.\d+)?$/.test(lat) || !/^-?\d+(\.\d+)?$/.test(lng))) { setError('الإحداثيات غير صالحة'); return; }
        candidate = {...branch,coordinates:lat ? {latitude:Number(lat),longitude:Number(lng)} : null};
      }
      const parsed = isBarber ? validateBarberPublicProfile(barber,new Set(services.map(s=>s.id))) : validateBranchPublicProfile(candidate);
      if (!parsed.ok) { setError('راجع الحقل: '+parsed.field); return; }
      profile=parsed.value;
    }
    setBusy(true);
    try {
      const response = await fetch(endpoint,{ method:'PATCH',credentials:'same-origin',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action,expectedRevision:revision,...(action==='draft'?{profile}:action==='publish'?{reviewed:confirmed}:{})}) });
      const data=await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || 'تعذر الحفظ');
      setRevision(data.revision);setPublished(data.published===true);
      setDirty(false);setConfirmed(false);
      setMessage(action==='draft'?'تم حفظ المسودة':action==='publish'?'تم اعتماد النسخة للنشر':'تم إلغاء الاعتماد');
    } catch(err) { setError(err instanceof Error?err.message:'تعذر الاتصال'); }
    finally {setBusy(false);}
  }

  const branchText = (key:'addressEn'|'landmarkAr'|'landmarkEn'|'whatsapp',label:string,limit:number,ltr=false) =>
    <label className={fieldClass} htmlFor={uid+key}>{label}<Input id={uid+key} maxLength={limit} dir={ltr?'ltr':'rtl'} value={branch[key]??''} onChange={e=>changeBranch(key,e.target.value)}/></label>;
  const bioText = (key:'shortBioAr'|'shortBioEn'|'bioAr'|'bioEn',label:string,limit:number,ltr=false) =>
    <label className={fieldClass} htmlFor={uid+key}>{label}<textarea id={uid+key} className={textAreaClass} maxLength={limit} dir={ltr?'ltr':'rtl'} value={barber[key]??''} onChange={e=>changeBarber(key,e.target.value)}/></label>;
  const pin = validateBranchPublicProfile({ coordinates: latitude.trim() && longitude.trim()
    ? { latitude: Number(latitude), longitude: Number(longitude) } : null });
  const verifiedMapPreview = pin.ok && pin.value.coordinates ? publicDirectionsUrl(pin.value.coordinates) : null;
  const selected = new Set(barber.specialtyServiceIds);
  const visibleServices=services.filter(s=>selected.has(s.id)||s.name.toLowerCase().includes(search.trim().toLowerCase()));
  const unavailableIds=barber.specialtyServiceIds.filter(id=>!services.some(s=>s.id===id));

  return <section dir="rtl" className="space-y-4 rounded-xl border border-border bg-surface p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">{isBarber?'الملف العام للحلاق':'بيانات الفرع على الموقع'}</h3>
      {ready && <span className="rounded-md border px-2 py-1 text-xs">{dirty?'تعديلات غير محفوظة':published?'معتمد للنشر':revision?'مسودة':'لم يُنشأ بعد'}</span>}
    </div>
    <p className="text-sm text-muted-foreground">بيانات تسويقية منفصلة عن الحجوزات والرواتب. الاعتماد لا يعني أن الموقع يعرضها قبل تفعيل الربط العام.</p>
    {loading && <p role="status">جاري التحميل…</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {message && <p role="status" className="text-sm text-primary">{message}</p>}
    {!loading && !ready && <Button type="button" variant="outline" onClick={()=>void load()}>إعادة المحاولة</Button>}
    {ready && <fieldset disabled={busy||loading} className="space-y-4">
      {isBarber ? <>
        <div className="grid gap-3 sm:grid-cols-2">
          {bioText('shortBioAr','وصف مختصر بالعربي',160)}{bioText('shortBioEn','وصف مختصر بالإنجليزي',160,true)}
          {bioText('bioAr','نبذة بالعربي',500)}{bioText('bioEn','نبذة بالإنجليزي',500,true)}
        </div>
        <div className="space-y-2">
          <p className="text-sm font-medium">التخصصات المعتمدة ({selected.size}/20)</p>
          <p className="text-xs text-muted-foreground">اختر الخدمات التي تأكدت من تخصص الحلاق فيها؛ لا يغيّر الاختيار صلاحية الحجز.</p>
          <Input aria-label="البحث عن خدمة" placeholder="ابحث عن خدمة" value={search} onChange={e=>setSearch(e.target.value)}/>
          <div className="max-h-56 space-y-2 overflow-y-auto rounded-lg border p-3">
            {unavailableIds.map(id=><label key={id} className="flex gap-2 text-sm text-destructive"><input type="checkbox" checked onChange={()=>changeBarber('specialtyServiceIds',barber.specialtyServiceIds.filter(x=>x!==id))}/>خدمة لم تعد متاحة #{id} — أزلها</label>)}
            {visibleServices.map(s=><label key={s.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={selected.has(s.id)} disabled={!selected.has(s.id)&&selected.size>=20} onChange={e=>changeBarber('specialtyServiceIds',e.target.checked?[...barber.specialtyServiceIds,s.id]:barber.specialtyServiceIds.filter(x=>x!==s.id))}/>{s.name}</label>)}
            {!visibleServices.length&&!unavailableIds.length&&<p className="text-xs text-muted-foreground">لا توجد خدمات مطابقة</p>}
          </div>
        </div>
      </> : <>
        <p className="text-xs text-muted-foreground">العنوان العربي والهاتف من نموذج بيانات الاتصال الحالي.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {branchText('addressEn','العنوان بالإنجليزي',256,true)}
          {branchText('whatsapp','واتساب بالصيغة الدولية (+20…)',16,true)}
          {branchText('landmarkAr','علامة مميزة بالعربي',160)}
          {branchText('landmarkEn','علامة مميزة بالإنجليزي',160,true)}
          <label className={fieldClass}>خط العرض<Input dir="ltr" inputMode="decimal" value={latitude} onChange={e=>{changed();setLatitude(e.target.value);}}/></label>
          <label className={fieldClass}>خط الطول<Input dir="ltr" inputMode="decimal" value={longitude} onChange={e=>{changed();setLongitude(e.target.value);}}/></label>
        </div>
        {verifiedMapPreview && <a href={verifiedMapPreview} target="_blank" rel="noopener noreferrer" className="inline-flex text-sm underline text-primary">راجع الموقع على Google Maps قبل الاعتماد</a>}
        <div className="space-y-2 rounded-lg border p-3">
          <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={branch.weeklyHours!==null} onChange={e=>changeBranch('weeklyHours',e.target.checked?emptyWeek():null)}/>تحديد مواعيد العرض الأسبوعية</label>
          <p className="text-xs text-muted-foreground">هذه المواعيد للعرض فقط. فعّل الأيام التي يعمل فيها الفرع وحدد الإغلاق في اليوم التالي عند الحاجة.</p>
          {branch.weeklyHours&&PUBLIC_PROFILE_DAYS.map(day=>{
            const week=branch.weeklyHours!;
            const hours=week[day];
            return <div key={day} className="grid gap-2 border-t pt-2 sm:grid-cols-[100px_1fr_1fr_auto] sm:items-center">
              <label className="flex gap-2 text-sm"><input type="checkbox" checked={hours!==null} onChange={e=>changeBranch('weeklyHours',{...week,[day]:e.target.checked?{opens:'',closes:'',closesNextDay:false}:null})}/>{days[day]}</label>
              {hours ? <>
                <Input aria-label={days[day]+' فتح'} type="time" value={hours.opens} onChange={e=>changeBranch('weeklyHours',{...week,[day]:{...hours,opens:e.target.value}})}/>
                <Input aria-label={days[day]+' إغلاق'} type="time" value={hours.closes} onChange={e=>changeBranch('weeklyHours',{...week,[day]:{...hours,closes:e.target.value}})}/>
                <label className="flex gap-1 text-xs"><input type="checkbox" checked={hours.closesNextDay} onChange={e=>changeBranch('weeklyHours',{...week,[day]:{...hours,closesNextDay:e.target.checked}})}/>اليوم التالي</label>
              </>:<span className="text-xs text-muted-foreground">مغلق</span>}
            </div>;
          })}
        </div>
      </>}
      {published&&dirty&&<p className="text-sm text-destructive">حفظ التعديل يلغي اعتماد النسخة السابقة حتى اعتمادها من جديد.</p>}
      {revision>0&&!published&&!dirty&&<label className="flex gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>راجعت صحة البيانات والتخصصات أو الموقع والمواعيد، وأوافق على اعتمادها للنشر.</label>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={!dirty&&revision>0} onClick={()=>void submit('draft')}>حفظ المسودة</Button>
        {!published&&<Button type="button" variant="outline" disabled={!confirmed||dirty||revision===0} onClick={()=>void submit('publish')}>اعتماد للنشر</Button>}
        {published&&<Button type="button" variant="outline" disabled={dirty} onClick={()=>void submit('unpublish')}>إلغاء الاعتماد</Button>}
        <Button type="button" variant="ghost" onClick={()=>{if(!dirty||window.confirm('تجاهل التعديلات غير المحفوظة؟'))void load();}}>إعادة التحميل</Button>
      </div>
    </fieldset>}
  </section>;
}
