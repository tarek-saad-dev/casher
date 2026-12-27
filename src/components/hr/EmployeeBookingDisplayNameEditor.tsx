'use client';
import {useEffect,useId,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
type Names={nameAr:string|null;nameEn:string|null;canonicalName:string};
type State=Names|false|null;
export default function EmployeeBookingDisplayNameEditor({employeeId}:{employeeId:number}){
 const id=useId(),path='/api/admin/employees/'+employeeId+'/booking-display-names';
 const [state,setState]=useState<State>(null),[ar,setAr]=useState(''),[en,setEn]=useState(''),[pending,setPending]=useState(false),[msg,setMsg]=useState(''),[stale,setStale]=useState(false),[reload,setReload]=useState(0);
 const writing=useRef<AbortController|null>(null);
 useEffect(()=>{
  const controller=new AbortController();setState(null);setAr('');setEn('');setPending(false);setMsg('');setStale(false);
  fetch(path,{cache:'no-store',signal:controller.signal}).then(async r=>{
   const v=await r.json();if(controller.signal.aborted)return;
   if(!r.ok)throw Error(v.error||'تعذر تحميل الأسماء');
   if(v.available===false){setState(false);return;}
   if(v.available!==true||typeof v.canonicalName!=='string'||(v.nameAr!==null&&typeof v.nameAr!=='string')||(v.nameEn!==null&&typeof v.nameEn!=='string'))throw Error('بيانات الأسماء غير صالحة');
   setState({nameAr:v.nameAr,nameEn:v.nameEn,canonicalName:v.canonicalName});setAr(v.nameAr||'');setEn(v.nameEn||'');
  }).catch(err=>{if(!controller.signal.aborted)setMsg(err.message||'تعذر تحميل الأسماء');});
  return ()=>{controller.abort();writing.current?.abort();writing.current=null;};
 },[path,reload]);
 const nextAr=ar.trim()||null,nextEn=en.trim()||null;
 const canSave=!!state&&!pending&&!stale&&ar.length<=200&&en.length<=200&&(state.nameAr!==nextAr||state.nameEn!==nextEn);
 async function save(){
  if(!state||!canSave||writing.current)return;
  const guard=new AbortController();writing.current=guard;setPending(true);setMsg('');
  try{
   const r=await fetch(path,{method:'PUT',headers:{'Content-Type':'application/json'},signal:guard.signal,body:JSON.stringify({nameAr:nextAr,nameEn:nextEn,expectedNameAr:state.nameAr,expectedNameEn:state.nameEn})});
   const v=await r.json();if(guard.signal.aborted)return;
   if(!r.ok){if(r.status===409)setStale(true);throw Error(v.error||'تعذر حفظ الأسماء');}
   if(v.ok!==true||v.nameAr!==nextAr||v.nameEn!==nextEn)throw Error('تعذر تأكيد الحفظ');
   setState({...state,nameAr:nextAr,nameEn:nextEn});setAr(nextAr||'');setEn(nextEn||'');setMsg('تم حفظ أسماء الحجز');
  }catch(err){if(!guard.signal.aborted)setMsg(err instanceof Error?err.message:'تعذر حفظ الأسماء');}
  finally{if(writing.current===guard)writing.current=null;if(!guard.signal.aborted)setPending(false);}
 }
 return <section className="rounded-lg border border-border p-3 space-y-2">
   <h4 className="font-medium text-sm">أسماء الموظف في موقع الحجز</h4>
   <p className="text-xs text-muted-foreground">عرض فقط؛ لا تغير الاسم الأساسي أو المرتبات أو المواعيد.</p>
   {state===false?<p className="text-xs">تحتاج الأسماء إلى الترحيل المعتمد.</p>:state&&<>
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
     <div><Label htmlFor={id+'-ar'}>اسم العرض بالعربية</Label><Input id={id+'-ar'} dir="rtl" value={ar} maxLength={200} onChange={e=>setAr(e.target.value)} placeholder={state.canonicalName} disabled={pending||stale}/></div>
     <div><Label htmlFor={id+'-en'}>اسم العرض بالإنجليزية</Label><Input id={id+'-en'} dir="ltr" value={en} maxLength={200} onChange={e=>setEn(e.target.value)} disabled={pending||stale}/></div>
    </div>
    <Button type="button" size="sm" onClick={save} disabled={!canSave}>حفظ أسماء الحجز فقط</Button>
   </>}
   {msg&&<p role="status" className="text-xs">{msg}</p>}
   {stale&&<Button type="button" size="sm" variant="outline" onClick={()=>setReload(v=>v+1)}>إعادة تحميل الأسماء</Button>}
  </section>;
}
