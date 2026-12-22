'use client';
import {useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {parseProgramId,type LifecycleAction,type LifecycleEvent} from '@/lib/referrals/programLifecycle';

const endpoint='/api/admin/cut-club/referrals/programs/lifecycle';
const phases={DRAFT:'مسودة',SCHEDULED:'مجدول',IN_WINDOW:'داخل فترة البرنامج',EXPIRED:'انتهت الفترة',PAUSED:'متوقف مؤقتًا',ENDED:'منتهٍ نهائيًا'} as const;
const actions:Record<LifecycleAction,string>={APPROVE:'اعتماد الإصدار إداريًا',PAUSE:'إيقاف مؤقت',RESUME:'استئناف',END:'إنهاء البرنامج'};
type Status={programId:string;latestDraftVersion:number;event:LifecycleEvent|null;phase:keyof typeof phases;financiallyEnabled:false};
const integer=(v:unknown,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0&&v<=max;
function readStatus(raw:unknown,id:string):Status{
 if(!raw||typeof raw!=='object')throw Error('INVALID_RESPONSE');
 const x=raw as Record<string,unknown>;
 if(x.ok!==true||parseProgramId(x.programId)!==parseProgramId(id)||x.financiallyEnabled!==false||
   !integer(x.latestDraftVersion,10000)||typeof x.phase!=='string'||!Object.prototype.hasOwnProperty.call(phases,x.phase))throw Error('INVALID_RESPONSE');
 const phase=x.phase as keyof typeof phases;
 let event:LifecycleEvent|null=null;
 if(x.event!==null){
  if(!x.event||typeof x.event!=='object')throw Error('INVALID_RESPONSE');
  const e=x.event as Record<string,unknown>;
  if(!integer(e.revision,1000000)||!integer(e.programVersion,x.latestDraftVersion)||
    (e.state!=='APPROVED'&&e.state!=='PAUSED'&&e.state!=='ENDED'))throw Error('INVALID_RESPONSE');
  event={revision:e.revision,programVersion:e.programVersion,state:e.state};
 }
 if(!event?phase!=='DRAFT':event.state==='ENDED'?phase!=='ENDED':event.state==='PAUSED'?phase!=='PAUSED':!['SCHEDULED','IN_WINDOW','EXPIRED'].includes(phase))throw Error('INVALID_RESPONSE');
 return {programId:parseProgramId(id),latestDraftVersion:x.latestDraftVersion,event,phase,financiallyEnabled:false};
}
export default function ReferralLifecyclePanel({programId,version}:{programId:string;version:number}){
 const [status,setStatus]=useState<Status|null>(null);
 const [pending,setPending]=useState<LifecycleAction|null>(null);
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState('');
 const lock=useRef(false);
 function begin(){if(lock.current)return false;lock.current=true;setBusy(true);setMessage('');return true;}
 function end(){lock.current=false;setBusy(false);}
 async function refresh(){
  if(!begin())return;
  setPending(null);setStatus(null);
  try{
   const res=await fetch(endpoint+'?programId='+encodeURIComponent(programId),{cache:'no-store',credentials:'same-origin'});
   const body=await res.json();
   if(!res.ok){setMessage(body.code==='LIFECYCLE_DISABLED'?'الاعتماد الإداري غير مفعّل حاليًا.':'تعذر تحميل حالة البرنامج.');return;}
   const current=readStatus(body,programId);setStatus(current);
   if(current.latestDraftVersion!==version)setMessage('يوجد إصدار أحدث. حمّل المسودات وافتح أحدث إصدار أولًا.');
  }catch{setMessage('تعذر تحميل حالة البرنامج.');}
  finally{end();}
 }
 const eligible:LifecycleAction[]=[];
 if(status&&status.latestDraftVersion===version&&status.event?.state!=='ENDED'&&(status.event?.revision??0)<1000000){
  if(!status.event||status.event.programVersion<version)eligible.push('APPROVE');
  if(status.event?.state==='APPROVED')eligible.push('PAUSE');
  if(status.event?.state==='PAUSED')eligible.push('RESUME');
  if(status.event)eligible.push('END');
 }
 async function apply(){
  if(!pending||!status||!eligible.includes(pending)||!begin())return;
  const action=pending;
  const command={programId,expectedRevision:status.event?.revision??0,
    programVersion:action==='APPROVE'?version:status.event!.programVersion,action};
  setPending(null);setStatus(null);
  try{
   const res=await fetch(endpoint,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(command)});
   const body=await res.json();
   if(!res.ok){setMessage('لم يتم تأكيد الإجراء. حدّث الحالة قبل أي محاولة أخرى.');return;}
   const current=readStatus(body,programId);
   const expectedState=action==='PAUSE'?'PAUSED':action==='END'?'ENDED':'APPROVED';
   if(current.event?.revision!==command.expectedRevision+1||current.event.programVersion!==command.programVersion||current.event.state!==expectedState)throw Error('INVALID_RESPONSE');
   setStatus(current);setMessage('تم تسجيل الإجراء الإداري. التشغيل المالي غير مفعّل.');
  }catch{setMessage('نتيجة الإجراء غير مؤكدة. حدّث الحالة ولا تكرر الطلب قبل المراجعة.');}
  finally{end();}
 }
 return <section aria-label="دورة حياة البرنامج" className="space-y-3 rounded-xl border p-4">
  <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">دورة حياة البرنامج</h3>
   <Button type="button" variant="outline" disabled={busy} onClick={refresh}>تحديث حالة البرنامج</Button></div>
  <p className="text-sm text-muted-foreground">اعتماد إداري فقط. لا يظهر البرنامج للعملاء ولا يغير خصومات الكاشير أو يصرف مكافآت.</p>
  {status&&<div className="space-y-2 rounded-lg border p-3" data-testid="referral-lifecycle-state">
    <p>الحالة: <strong>{phases[status.phase]}</strong></p>
    <p>أحدث مسودة: {status.latestDraftVersion} — الإصدار المعتمد: {status.event?.programVersion??'لا يوجد'}</p>
    <p className="text-xs text-muted-foreground">التشغيل المالي: غير مفعّل</p>
    <div className="flex flex-wrap gap-2">{eligible.map(action=><Button key={action} type="button" variant="outline" disabled={busy||pending!==null} onClick={()=>setPending(action)}>{actions[action]}</Button>)}</div>
  </div>}
  {pending&&<div className="space-y-2 rounded-lg border p-3" role="group" aria-label="تأكيد الإجراء الإداري">
    <p>تأكيد: {actions[pending]} — الإصدار {pending==='APPROVE'?version:status?.event?.programVersion}.</p>
    {pending==='END'&&<p className="text-sm">الإنهاء نهائي لهذا البرنامج؛ لا يمكن استئنافه.</p>}
    <div className="flex gap-2"><Button type="button" disabled={busy} onClick={apply}>تأكيد الإجراء الإداري</Button><Button type="button" variant="outline" onClick={()=>setPending(null)}>إلغاء</Button></div>
  </div>}
  {message&&<p role="status" data-testid="referral-lifecycle-notice" className="text-sm">{message}</p>}
 </section>;
}
