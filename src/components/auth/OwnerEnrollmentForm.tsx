'use client';

import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Eye, EyeOff, Loader2, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { normalizePhone } from '@/lib/auth/ownerPhoneInput';

type Step = 'identify' | 'confirm' | 'done' | 'session-ended';
const unavailable = 'التوثيق غير متاح حاليًا. تواصل مع الدعم الرسمي.';
/** Standalone component: only mounted in runner-local browser QA for now. */
export default function OwnerEnrollmentForm() {
  const [step,setStep]=useState<Step>('identify');
  const [phone,setPhone]=useState('');
  const [password,setPassword]=useState('');
  const [code,setCode]=useState('');
  const [visible,setVisible]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [deadline,setDeadline]=useState(0);
  const [remaining,setRemaining]=useState(0);
  const running=useRef<AbortController|null>(null);
  const heading=useRef<HTMLHeadingElement>(null);
  useEffect(()=>()=>running.current?.abort(),[]);
  useEffect(()=>{if(step!=='identify')heading.current?.focus();},[step]);
  useEffect(()=>{
    if(step!=='confirm')return;
    const tick=()=>setRemaining(Math.max(0,Math.ceil((deadline-Date.now())/1000)));
    tick();const timer=window.setInterval(tick,1000);
    return ()=>window.clearInterval(timer);
  },[step,deadline]);

  function clearSecrets(){setPassword('');setCode('');setVisible(false);}
  function restart(){
    if(running.current)return;
    clearSecrets();setError('');setDeadline(0);setRemaining(0);setStep('identify');
  }
  async function send(action:'start'|'verify',body:object,signal:AbortSignal){
    const response=await fetch('/api/auth/owner-enrollment/'+action,{
      method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',
      cache:'no-store',body:JSON.stringify(body),signal:AbortSignal.any([signal,AbortSignal.timeout(10000)]),
    });
    const data:unknown=response.headers.get('content-type')?.includes('application/json')?await response.json():null;
    return {status:response.status,data};
  }
  function sessionEnded(){clearSecrets();setPhone('');setError('');setStep('session-ended');}
  async function start(e:React.FormEvent){
    e.preventDefault();if(running.current)return;
    setError('');
    const normalized=normalizePhone(phone);
    if(!normalized||!password.trim()||password.length>1024||new TextEncoder().encode(password).length>4096){
      setError('اكتب رقم الموبايل المصري الصحيح وكلمة المرور الحالية.');return;
    }
    const controller=new AbortController();running.current=controller;setBusy(true);
    try{
      const {status,data}=await send('start',{phone:normalized,password},controller.signal);
      if(controller.signal.aborted)return;
      if(status===401){sessionEnded();return;}
      if(status===404){setError(unavailable);return;}
      if(status===429){setError('محاولات كثيرة. حاول مرة أخرى بعد قليل.');return;}
      if(status===403){setError('تعذر توثيق الرقم. تأكد من كلمة المرور وصلاحية حساب المالك. لو الرقم موثق بالفعل، تواصل مع الدعم.');return;}
      if(status!==200||!data||typeof data!=='object'||!('ok' in data)||data.ok!==true||
        !('expiresAtMs' in data)||typeof data.expiresAtMs!=='number'||!Number.isSafeInteger(data.expiresAtMs)){
        setError('تعذر تأكيد إرسال الرمز. حاول بنفس الرقم وكلمة المرور بعد قليل.');return;
      }
      // Server deadline is authoritative, not extended by retry. Cap local
      // display at five minutes; the server still rejects expired challenges.
      const expiry=Math.min(data.expiresAtMs,Date.now()+300000);
      if(expiry<=Date.now()){setError('انتهت صلاحية الطلب. حاول مرة أخرى.');return;}
      setDeadline(expiry);setRemaining(Math.ceil((expiry-Date.now())/1000));
      setStep('confirm');
    }catch{if(!controller.signal.aborted)setError('تعذر تأكيد إرسال الرمز. حاول بنفس الرقم وكلمة المرور بعد قليل.');}
    finally{if(running.current===controller){running.current=null;if(!controller.signal.aborted){clearSecrets();setBusy(false);}}}
  }
  async function verify(e:React.FormEvent){
    e.preventDefault();if(running.current||Date.now()>=deadline)return;
    setError('');
    if(!/^\d{6}$/.test(code)){setError('اكتب رمز التحقق المكوّن من 6 أرقام.');return;}
    const controller=new AbortController();running.current=controller;setBusy(true);
    try{
      const {status,data}=await send('verify',{code},controller.signal);
      if(controller.signal.aborted)return;
      if(status===401){sessionEnded();return;}
      if(status===200&&data&&typeof data==='object'&&'ok' in data&&data.ok===true&&'verified' in data&&data.verified===true){
        setPhone('');setStep('done');return;
      }
      if(status===429)setError('محاولات كثيرة. حاول مرة أخرى بعد قليل.');
      else if(status===404)setError(unavailable);
      else if(status===400)setError('الرمز غير صحيح أو انتهت صلاحيته.');
      else if(status===403)setError('تعذر تأكيد التوثيق. قد تكون الجلسة تغيرت أو الطلب انتهى. تواصل مع الدعم إذا استمرت المشكلة.');
      else setError('تعذر تأكيد نتيجة التوثيق. لا تعتبر الرقم موثقًا قبل التأكد من الدعم أو حالة الحساب.');
    }catch{if(!controller.signal.aborted)setError('تعذر تأكيد نتيجة التوثيق. لا تعتبر الرقم موثقًا قبل التأكد من الدعم أو حالة الحساب.');}
    finally{if(running.current===controller){running.current=null;if(!controller.signal.aborted){clearSecrets();setBusy(false);}}}
  }
  return (
    <main dir="rtl" className="w-full max-w-[440px] mx-auto px-4 py-5">
      <section aria-label="توثيق رقم المالك" className="overflow-hidden rounded-2xl border border-border bg-card shadow-lg">
        <header className="bg-brand-deep px-5 py-6 text-center sm:px-8">
          <ShieldCheck className="mx-auto mb-3 size-10 text-brand-foreground" aria-hidden />
          <h1 ref={heading} tabIndex={-1} className="text-xl font-bold text-brand-foreground outline-none">
            {step==='done'?'تم توثيق رقم الموبايل':step==='session-ended'?'انتهت الجلسة':step==='confirm'?'أكد رقم الموبايل':'أمّن حسابك'}
          </h1>
          <p className="mt-2 text-sm text-brand-foreground/80">توثيق وسيلة استرجاع حساب صاحب النشاط</p>
        </header>
        <div className="space-y-4 p-5 sm:p-7">
          {step==='identify'&&<form onSubmit={start} className="space-y-4">
            <p className="text-xs font-semibold text-muted-foreground">الخطوة ١ من ٢</p>
            <p className="text-sm leading-relaxed text-muted-foreground">وثّق رقم واتساب خاص بيك لاسترجاع حسابك لو نسيت كلمة المرور. لا تستخدم رقمًا مشتركًا مع الموظفين.</p>
            <div className="space-y-2"><Label htmlFor="enroll-phone">رقم الموبايل</Label>
              <Input id="enroll-phone" dir="ltr" type="tel" autoComplete="tel" required maxLength={32} disabled={busy} value={phone} onChange={e=>setPhone(e.target.value)} placeholder="010…" /></div>
            <div className="space-y-2"><Label htmlFor="enroll-password">كلمة المرور الحالية</Label>
              <div className="flex gap-2">
                <Input id="enroll-password" dir="ltr" type={visible?'text':'password'} autoComplete="current-password" maxLength={1024} disabled={busy} required value={password} onChange={e=>setPassword(e.target.value)} />
                <Button type="button" variant="outline" aria-label="إظهار كلمة المرور" aria-pressed={visible} disabled={busy} onClick={()=>setVisible(v=>!v)}>{visible?<EyeOff aria-hidden/>:<Eye aria-hidden/>}</Button>
              </div></div>
            {error&&<p role="alert" className="rounded-lg bg-destructive-soft p-3 text-sm text-destructive">{error}</p>}
            <Button type="submit" size="xl" className="w-full" disabled={busy} aria-busy={busy||undefined}>{busy?<><Loader2 className="size-4 animate-spin" aria-hidden/> جاري الطلب...</>:'إرسال رمز التحقق'}</Button>
          </form>}
          {step==='confirm'&&<form onSubmit={verify} className="space-y-4">
            <p className="text-xs font-semibold text-muted-foreground">الخطوة ٢ من ٢</p>
            <p className="text-sm leading-relaxed text-muted-foreground">اكتب رمز التحقق اللي وصلك على واتساب. مش محتاج تدخل كلمة المرور مرة تانية.</p>
            <div className="flex items-center justify-between gap-2 text-sm"><span>الوقت المتبقي</span><span dir="ltr" className="tabular-nums font-semibold">{Math.floor(remaining/60)}:{String(remaining%60).padStart(2,'0')}</span></div>
            {remaining===0&&<p role="status" className="text-sm text-muted-foreground">انتهت المهلة. ابدأ طلبًا جديدًا.</p>}
            <div className="space-y-2"><Label htmlFor="enroll-code">رمز التحقق</Label>
              <Input id="enroll-code" dir="ltr" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required value={code} disabled={busy||remaining===0} onChange={e=>setCode(e.target.value.replace(/[^0-9]/g,'').slice(0,6))}/></div>
            {error&&<p role="alert" className="rounded-lg bg-destructive-soft p-3 text-sm text-destructive">{error}</p>}
            <Button type="submit" size="xl" className="w-full" disabled={busy||remaining===0} aria-busy={busy||undefined}>{busy?<><Loader2 className="size-4 animate-spin" aria-hidden/> جاري التأكيد...</>:'توثيق الرقم'}</Button>
            <Button type="button" variant="outline" className="w-full" disabled={busy||remaining>0} onClick={restart}>بدء طلب جديد بعد انتهاء المهلة</Button>
          </form>}
          {step==='done'&&<div className="space-y-3 text-center"><CheckCircle2 className="mx-auto size-12 text-primary" aria-hidden/><p role="status" className="text-sm leading-relaxed">رقم الموبايل أصبح وسيلة استرجاع موثقة للحساب.</p></div>}
          {step==='session-ended'&&<div className="space-y-3"><p role="status" className="text-sm leading-relaxed">سجّل دخولك مرة تانية. لو كان فيه طلب معلق، انتظر انتهاء صلاحيته قبل البدء من جديد.</p><a href="/login" className="flex min-h-11 items-center justify-center rounded-lg border border-border text-sm font-semibold text-primary">تسجيل الدخول</a></div>}
          <p className="text-xs text-muted-foreground text-center">لا تشارك كلمة المرور أو رمز التحقق مع أي شخص.</p>
        </div>
      </section>
    </main>
  );
}
