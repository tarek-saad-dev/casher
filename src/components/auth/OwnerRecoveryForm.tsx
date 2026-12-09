'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowRight, CheckCircle2, Eye, EyeOff, Loader2, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

type Step = 'identify' | 'confirm' | 'done';
type Attempt = { login: string; phone: string; requestId: string };
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const networkError = 'تعذر الاتصال. حاول مرة تانية بنفس الطلب.';
const invalidCode = 'تعذر تأكيد الطلب. راجع الرمز أو ابدأ طلبًا جديدًا بعد انتهاء الصلاحية.';
function normalizePhone(raw: string) {
  if (!/^[+\d\s().-]+$/.test(raw) || raw.length > 32) return null;
  const digits = raw.replace(/\D/g, '');
  const normalized = /^01[0125]\d{8}$/.test(digits) ? '2' + digits : digits.startsWith('0020') ? digits.slice(2) : digits;
  return /^201[0125]\d{8}$/.test(normalized) ? normalized : null;
}

/** Unmounted from the live login. Browser QA mounts this component in a
 * runner-only page; public API stays disabled in production. All transient
 * state remains in this component, never storage, URLs or telemetry. */
export default function OwnerRecoveryForm() {
  const [step, setStep] = useState<Step>('identify');
  const [login, setLogin] = useState('');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [deadline, setDeadline] = useState(0);
  const [remaining, setRemaining] = useState(0);
  const attempt = useRef<Attempt | null>(null);
  const resetId = useRef<string | null>(null);
  const running = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => () => { running.current?.abort(); }, []);
  useEffect(() => {
    if (step !== 'identify') heading.current?.focus();
  }, [step]);
  useEffect(() => {
    if (step !== 'confirm') return;
    const tick = () => setRemaining(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [step, deadline]);

  function clearSensitive() {
    setCode(''); setPassword(''); setConfirmation(''); setVisible(false);
  }
  function restart() {
    if (running.current) return;
    attempt.current = null; resetId.current = null;
    clearSensitive(); setDeadline(0); setRemaining(0); setError(''); setStep('identify');
  }
  async function request(action: 'start' | 'complete', body: object, signal: AbortSignal) {
    const response = await fetch('/api/public/owner-recovery/' + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      cache: 'no-store', credentials: 'same-origin',
      body: JSON.stringify(body), signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    });
    if (!response.headers.get('content-type')?.includes('application/json')) throw Error('RECOVERY_RESPONSE');
    return { status: response.status, data: await response.json() as unknown };
  }
  async function start(e: React.FormEvent) {
    e.preventDefault();
    if (running.current) return;
    setError('');
    const normalized = normalizePhone(phone);
    if (!login.trim() || !normalized) { setError('اكتب اسم المستخدم ورقم الموبايل المصري الصحيح.'); return; }
    const controller = new AbortController();
    running.current = controller; setBusy(true);
    try {
      const previous = attempt.current;
      const value = previous && previous.login === login.trim() && previous.phone === normalized
        ? previous : { login: login.trim(), phone: normalized, requestId: crypto.randomUUID() };
      attempt.current = value;
      const { status, data } = await request('start', value, controller.signal);
      if (controller.signal.aborted) return;
      if (status === 404) { setError('الاسترجاع الذاتي غير متاح حاليًا. تواصل مع الدعم الرسمي.'); return; }
      if (status !== 202 || !data || typeof data !== 'object' || !('accepted' in data) || data.accepted !== true ||
        !('resetId' in data) || typeof data.resetId !== 'string' || !uuid.test(data.resetId)) {
        setError(networkError); return;
      }
      resetId.current = data.resetId;
      setDeadline(Date.now() + 300000); setRemaining(300);
      clearSensitive(); setStep('confirm');
    } catch { if (!controller.signal.aborted) setError(networkError); }
    finally { if (running.current === controller) { running.current = null; if (!controller.signal.aborted) setBusy(false); } }
  }
  async function complete(e: React.FormEvent) {
    e.preventDefault();
    if (running.current || !resetId.current || Date.now() >= deadline) return;
    setError('');
    if (!/^\d{6}$/.test(code)) { setError('اكتب رمز التحقق المكوّن من 6 أرقام.'); return; }
    if (password.length < 12 || password.length > 128 || password.trim() !== password || new TextEncoder().encode(password).length > 512) {
      setError('اختار كلمة مرور من 12 إلى 128 حرفًا بدون مسافات في البداية أو النهاية.'); return;
    }
    if (password !== confirmation) { setError('كلمتا المرور غير متطابقتين.'); return; }
    const controller = new AbortController();
    running.current = controller; setBusy(true);
    try {
      const { status, data } = await request('complete', { resetId: resetId.current, code, newPassword: password }, controller.signal);
      if (controller.signal.aborted) return;
      if (status === 200 && data && typeof data === 'object' && 'ok' in data && data.ok === true) {
        clearSensitive(); setLogin(''); setPhone(''); attempt.current = null; resetId.current = null; setStep('done');
      } else {
        clearSensitive(); setError(status === 404 ? 'الاسترجاع الذاتي غير متاح حاليًا. تواصل مع الدعم الرسمي.' : invalidCode);
      }
    } catch {
      if (!controller.signal.aborted) {
        clearSensitive();
        setError('تعذر تأكيد النتيجة. جرّب تسجيل الدخول بكلمة المرور الجديدة، أو ابدأ طلبًا جديدًا بعد انتهاء الصلاحية.');
      }
    } finally { if (running.current === controller) { running.current = null; if (!controller.signal.aborted) setBusy(false); } }
  }

  return (
    <main dir="rtl" className="w-full max-w-[440px] mx-auto px-4 py-5">
      <section aria-label="استرجاع حساب المالك" className="overflow-hidden rounded-2xl border border-border bg-card shadow-lg">
        <header className="bg-brand-deep px-5 py-6 text-center sm:px-8">
          <ShieldCheck className="mx-auto mb-3 size-10 text-brand-foreground" aria-hidden />
          <h1 ref={heading} tabIndex={-1} className="text-xl font-bold text-brand-foreground outline-none">
            {step === 'done' ? 'تم تغيير كلمة المرور' : step === 'confirm' ? 'أكد طلب الاسترجاع' : 'استرجع حسابك'}
          </h1>
          <p className="mt-2 text-sm text-brand-foreground/80">{step === 'done' ? 'تم إبطال الجلسات القديمة لحماية حسابك.' : 'استرجاع حساب صاحب النشاط'}</p>
        </header>
        <div className="space-y-4 p-5 sm:p-7">
          {step !== 'done' && <p className="text-xs font-semibold text-muted-foreground">الخطوة {step === 'identify' ? '١ من ٢' : '٢ من ٢'}</p>}
          {step === 'identify' && (
            <form onSubmit={start} className="space-y-4">
              <div className="space-y-2"><Label htmlFor="recovery-login">اسم المستخدم</Label>
                <Input id="recovery-login" dir="ltr" autoComplete="username" value={login} maxLength={128} disabled={busy} required onChange={e => setLogin(e.target.value)} /></div>
              <div className="space-y-2"><Label htmlFor="recovery-phone">رقم الموبايل الموثق</Label>
                <Input id="recovery-phone" dir="ltr" type="tel" autoComplete="tel" value={phone} maxLength={32} disabled={busy} required onChange={e => setPhone(e.target.value)} placeholder="010…" /></div>
              <p className="text-sm leading-relaxed text-muted-foreground">لو البيانات تخص حساب مالك مؤهل، هيصلك رمز تحقق على واتساب. لو أنت موظف، تواصل مع مدير النشاط.</p>
              {error && <p role="alert" className="rounded-lg bg-destructive-soft p-3 text-sm text-destructive">{error}</p>}
              <Button type="submit" size="xl" className="w-full" disabled={busy} aria-busy={busy || undefined}>
                {busy ? <><Loader2 className="size-4 animate-spin" aria-hidden /> جاري الطلب...</> : 'متابعة'}
              </Button>
            </form>
          )}
          {step === 'confirm' && (
            <form onSubmit={complete} className="space-y-4">
              <p role="status" className="text-sm leading-relaxed text-muted-foreground">لو البيانات صحيحة والحساب مؤهل، هيصلك رمز على واتساب. الرسالة دي مش تأكيد لوجود الحساب.</p>
              <div className="flex items-center justify-between gap-2 text-sm"><span>الوقت المتبقي (تقريبي)</span>
                <span dir="ltr" className="tabular-nums font-semibold">{Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')}</span></div>
              {remaining === 0 && <p role="status" className="text-sm text-muted-foreground">انتهت المهلة. ابدأ طلبًا جديدًا.</p>}
              <div className="space-y-2"><Label htmlFor="recovery-code">رمز التحقق</Label>
                <Input id="recovery-code" dir="ltr" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} disabled={busy || remaining === 0} required onChange={e => setCode(e.target.value.replace(/[^0-9]/g, '').slice(0,6))} /></div>
              <div className="space-y-2"><Label htmlFor="recovery-password">كلمة المرور الجديدة</Label>
                <div className="flex gap-2">
                  <Input id="recovery-password" dir="ltr" type={visible ? 'text' : 'password'} autoComplete="new-password" value={password} maxLength={128} disabled={busy || remaining === 0} required onChange={e => setPassword(e.target.value)} />
                  <Button type="button" variant="outline" aria-label="إظهار كلمة المرور" aria-pressed={visible} disabled={busy || remaining === 0} onClick={() => setVisible(v => !v)}>{visible ? <EyeOff aria-hidden /> : <Eye aria-hidden />}</Button>
                </div><p className="text-xs text-muted-foreground">على الأقل 12 حرفًا.</p></div>
              <div className="space-y-2"><Label htmlFor="recovery-confirmation">تأكيد كلمة المرور</Label>
                <Input id="recovery-confirmation" dir="ltr" type="password" autoComplete="new-password" value={confirmation} maxLength={128} disabled={busy || remaining === 0} required onChange={e => setConfirmation(e.target.value)} /></div>
              {error && <p role="alert" className="rounded-lg bg-destructive-soft p-3 text-sm text-destructive">{error}</p>}
              <Button type="submit" size="xl" className="w-full" disabled={busy || remaining === 0} aria-busy={busy || undefined}>
                {busy ? <><Loader2 className="size-4 animate-spin" aria-hidden /> جاري التأكيد...</> : 'تغيير كلمة المرور'}
              </Button>
              <Button type="button" variant="outline" className="w-full" disabled={busy || remaining > 0} onClick={restart}>بدء طلب جديد بعد انتهاء المهلة</Button>
            </form>
          )}
          {step === 'done' && <div className="space-y-3 text-center"><CheckCircle2 className="mx-auto size-12 text-primary" aria-hidden />
            <p role="status" className="text-sm leading-relaxed">تقدر تسجل دخولك دلوقتي بكلمة المرور الجديدة.</p></div>}
          <a href="/login" className="flex min-h-11 items-center justify-center gap-2 rounded-lg border border-border text-sm font-semibold text-primary">
            <ArrowRight className="size-4" aria-hidden /> {step === 'done' ? 'تسجيل الدخول' : 'الرجوع لتسجيل الدخول'}
          </a>
          <p className="text-xs text-muted-foreground text-center">لا تشارك رمز التحقق أو كلمة المرور مع أي شخص، حتى لو طلبها باسم الدعم.</p>
        </div>
      </section>
    </main>
  );
}
