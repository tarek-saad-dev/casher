'use client';

import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Link2, RefreshCw, ShieldCheck } from 'lucide-react';

type Pending = { accountId: string; phoneMasked: string; linkStatus: string; createdAt: string };
type Candidate = { clientId: number; name: string | null; visits: number | null; hasLoyalty: boolean; linkedElsewhere: boolean };
type Read<T> = { items: T[]; error: string | null };
const endpoint = '/api/admin/cut-club/member-link';
const validId = (id: unknown): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0 && id <= 2147483647;
function validPending(items: unknown): items is Pending[] {
  return Array.isArray(items) && items.every(x => x && typeof x.accountId === 'string' &&
    typeof x.phoneMasked === 'string' && ['REVIEW_REQUIRED', 'UNLINKED'].includes(x.linkStatus) &&
    typeof x.createdAt === 'string' && Number.isFinite(Date.parse(x.createdAt))) &&
    new Set(items.map(x => x.accountId)).size === items.length;
}
function validCandidates(items: unknown): items is Candidate[] {
  return Array.isArray(items) && items.every(x => x && validId(x.clientId) &&
    (x.name === null || typeof x.name === 'string') &&
    (x.visits === null || (Number.isFinite(x.visits) && x.visits >= 0)) &&
    typeof x.hasLoyalty === 'boolean' && typeof x.linkedElsewhere === 'boolean') &&
    new Set(items.map(x => x.clientId)).size === items.length;
}
const buttonClass = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-border bg-card px-4 py-2 text-sm font-semibold text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50';

export default function CutClubMemberReviewPage() {
  const [queueAttempt, setQueueAttempt] = useState(0);
  const [queue, setQueue] = useState<Read<Pending> | null>(null);
  const [selected, setSelected] = useState('');
  const [candidateAttempt, setCandidateAttempt] = useState(0);
  const [candidateRead, setCandidateRead] = useState<(Read<Candidate> & { accountId: string }) | null>(null);
  const [clientId, setClientId] = useState('');
  const [manualEntry, setManualEntry] = useState(false);
  const [approved, setApproved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const lock = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const clearSelection = () => {
    setSelected(''); setCandidateRead(null); setClientId(''); setApproved(false); setManualEntry(false);
  };
  const refreshQueue = () => {
    if (lock.current) return;
    clearSelection(); setQueue(null); setError(''); setMessage(''); setQueueAttempt(n => n + 1);
  };
  const pickAccount = (accountId: string) => {
    if (lock.current) return;
    setSelected(accountId); setCandidateRead(null); setClientId(''); setApproved(false);
    setManualEntry(false); setError(''); setMessage('');
  };
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(endpoint, { cache: 'no-store', credentials: 'same-origin', signal: controller.signal });
        const data = await res.json();
        if (!res.ok || data?.ok !== true || !validPending(data.items)) throw Error('invalid queue');
        if (!controller.signal.aborted) setQueue({ items: data.items, error: null });
      } catch {
        if (!controller.signal.aborted) setQueue({ items: [], error: 'تعذر تحميل قائمة العضويات. تحقق من صلاحيات الإدارة وأعد المحاولة.' });
      }
    })();
    return () => controller.abort();
  }, [queueAttempt]);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(endpoint + '/candidates?accountId=' + encodeURIComponent(selected), {
          cache: 'no-store', credentials: 'same-origin', signal: controller.signal,
        });
        const data = await res.json();
        if (!res.ok || data?.ok !== true || !validCandidates(data.items)) throw Error('invalid candidates');
        if (!controller.signal.aborted) setCandidateRead({ accountId: selected, items: data.items, error: null });
      } catch {
        if (!controller.signal.aborted) setCandidateRead({ accountId: selected, items: [], error: 'تعذر التحقق من سجلات العملاء. أعد البحث قبل اعتماد أي ربط.' });
      }
    })();
    return () => controller.abort();
  }, [selected, candidateAttempt]);

  const account = queue?.items.find(item => item.accountId === selected);
  const current = candidateRead?.accountId === selected ? candidateRead : null;
  const candidates = current?.items ?? [];
  const id = Number(clientId);
  const known = candidates.find(c => c.clientId === id);
  const validSelection = !!account && !!current && !current.error && validId(id) &&
    !known?.linkedElsewhere && (manualEntry || !!known);
  const canSubmit = validSelection && approved && !saving;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit || lock.current) return;
    lock.current = true;
    setSaving(true); setMessage(''); setError('');
    try {
      const res = await fetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({accountId:selected,clientId:id,proofType:'IN_PERSON_ID',confirmedInPerson:true})
      });
      const data = await res.json();
      if (!res.ok || data?.ok !== true || data.linkStatus !== 'ACTIVE') throw Error(data?.code || 'DENIED');
      if (!alive.current) return;
      setMessage('تم اعتماد الربط بعد التحقق من العميل.');
    } catch (err) {
      if (!alive.current) return;
      setError(err instanceof Error && err.message === 'CLIENT_ALREADY_LINKED'
        ? 'سجل العميل مرتبط بالفعل بعضوية أخرى. أعد المراجعة.'
        : 'لم يتم تأكيد نتيجة الربط. راجع القائمة والهوية مرة أخرى قبل أي محاولة جديدة.');
    } finally {
      if (alive.current) {
        clearSelection(); setQueue(null); setQueueAttempt(n => n + 1); setSaving(false);
      }
      lock.current = false;
    }
  };

  return (
    <main dir="rtl" lang="ar" className="mx-auto w-full max-w-5xl space-y-5 px-1 py-4 text-foreground sm:px-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold text-muted-foreground">CUT CLUB / الإدارة</p>
          <h1 className="mt-1 text-2xl font-bold">مراجعة ربط عضوية العملاء</h1>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">راجع هوية العميل داخل الفرع قبل ربط محفظته التاريخية. التحقق بالهاتف وحده لا يكفي.</p>
        </div>
        <button type="button" onClick={refreshQueue} disabled={!queue || saving} className={buttonClass}>
          <RefreshCw aria-hidden="true" className="size-4" /> تحديث القائمة
        </button>
      </header>
      {message && <p role="status" className="flex items-center gap-2 rounded-xl border border-success/30 bg-success-soft p-3 text-sm font-semibold text-success"><ShieldCheck aria-hidden="true" className="size-5 shrink-0" />{message}</p>}
      {error && <p role="alert" className="rounded-xl border border-destructive/30 bg-destructive-soft p-3 text-sm text-destructive">{error}</p>}
      <section aria-labelledby="pending-members" className="space-y-3 rounded-2xl border border-border bg-card p-4">
        <h2 id="pending-members" className="text-lg font-bold">1. اختيار حساب للمراجعة</h2>
        {!queue ? <p role="status" className="text-sm text-muted-foreground">جاري تحميل حسابات المراجعة…</p>
          : queue.error ? <p role="alert" className="text-sm text-destructive">{queue.error}</p>
          : queue.items.length === 0 ? <p className="text-sm text-muted-foreground">لا توجد حسابات معلّقة في القائمة الحالية.</p>
          : <fieldset disabled={saving} className="space-y-2">
            <legend className="mb-2 text-xs text-muted-foreground">الحسابات المعروضة: {queue.items.length} (أحدث 100 كحد أقصى)</legend>
            {queue.items.map(item => <label key={item.accountId} className={'flex min-h-12 flex-wrap items-center gap-3 rounded-xl border p-3 text-sm ' + (selected === item.accountId ? 'border-primary bg-primary-soft' : 'border-border bg-card')}>
              <input type="radio" name="account" aria-label={'مراجعة ' + item.phoneMasked} checked={selected === item.accountId} onChange={() => pickAccount(item.accountId)} className="size-5 shrink-0 accent-primary" />
              <span dir="ltr" className="font-semibold tabular-nums">{item.phoneMasked}</span>
              <span className="text-muted-foreground">{item.linkStatus === 'REVIEW_REQUIRED' ? 'يحتاج ربط سجل قديم' : 'عضو غير مرتبط'}</span>
              <span className="text-xs text-muted-foreground sm:ms-auto">{new Date(item.createdAt).toLocaleDateString('ar-EG')}</span>
            </label>)}
          </fieldset>}
      </section>

      {account && <form onSubmit={submit} className="space-y-4 rounded-2xl border border-border bg-card p-4 sm:p-5">
        <h2 className="text-lg font-bold">2. مراجعة سجل العميل</h2>
        <p className="text-sm text-muted-foreground">الحساب المختار: <span dir="ltr" className="font-semibold tabular-nums">{account.phoneMasked}</span></p>
        {!current ? <p role="status" className="text-sm text-muted-foreground">جاري البحث عن سجلات العملاء بنفس الرقم…</p>
          : current.error ? <div role="alert" className="space-y-2 text-sm text-destructive">
            <p>{current.error}</p>
            <button type="button" disabled={saving} className={buttonClass} onClick={() => {
              setCandidateRead(null); setClientId(''); setApproved(false); setManualEntry(false); setCandidateAttempt(n => n + 1);
            }}>إعادة البحث</button>
          </div>
          : <>
            {candidates.length === 0 ? <p className="text-sm text-muted-foreground">لم يُعثر على سجل مطابق في نتائج البحث. تحقق من السجل بنفسك قبل أي ربط.</p>
              : <fieldset disabled={saving || manualEntry} className="space-y-2">
                <legend className="mb-2 text-sm font-semibold">سجلات مطابقة للرقم الموثق (حتى 20 نتيجة)</legend>
                {candidates.length > 1 && <p className="rounded-lg bg-warning-soft p-3 text-sm text-warning">يوجد أكثر من سجل مطابق. لا تختار أي سجل تلقائيًا؛ تحقق من هوية صاحب السجل.</p>}
                {candidates.map(c => <label key={c.clientId} className={'flex min-h-12 flex-wrap items-center gap-3 rounded-xl border p-3 text-sm ' + (c.linkedElsewhere ? 'border-border opacity-60' : clientId === String(c.clientId) ? 'border-primary bg-primary-soft' : 'border-border')}>
                  <input type="radio" name="candidate" disabled={c.linkedElsewhere} checked={!manualEntry && clientId === String(c.clientId)} onChange={() => { setClientId(String(c.clientId)); setApproved(false); }} className="size-5 shrink-0 accent-primary" />
                  <span className="font-semibold">{c.name || 'بدون اسم'}</span>
                  <span className="text-muted-foreground">#{c.clientId}</span>
                  <span className="text-muted-foreground">{c.visits !== null ? c.visits + ' زيارة' : c.hasLoyalty ? 'سجل ولاء' : 'بدون سجل ولاء'}</span>
                  {c.linkedElsewhere && <span className="text-destructive">مرتبط بعضوية أخرى</span>}
                </label>)}
              </fieldset>}
            <button type="button" disabled={saving} className={buttonClass} onClick={() => { setManualEntry(v => !v); setClientId(''); setApproved(false); }}>{manualEntry ? 'العودة للاختيار من النتائج' : 'إدخال رقم سجل العميل يدويًا'}</button>
            {manualEntry && <label className="block text-sm font-semibold">ClientID من Casher
              <input type="number" min="1" max="2147483647" step="1" required disabled={saving} value={clientId}
                onChange={e => { setClientId(e.target.value); setApproved(false); }}
                className="mt-2 block min-h-11 w-full rounded-lg border border-border bg-background px-3" />
              <span className="mt-1 block text-xs font-normal text-muted-foreground">تأكد من رقم السجل خارج هذه القائمة. السيرفر يتحقق من تطابق الرقم وملكية السجل.</span>
            </label>}
            {known?.linkedElsewhere && <p role="alert" className="text-sm text-destructive">هذا السجل مرتبط بعضوية أخرى.</p>}
            <div className="space-y-3 rounded-xl border border-warning/30 bg-warning-soft p-3">
              <h3 className="flex items-center gap-2 font-semibold"><AlertTriangle aria-hidden="true" className="size-5 text-warning" />3. تأكيد الهوية قبل الربط</h3>
              {validSelection && <p className="text-sm">سيتم ربط الحساب المختار بالسجل #{id}{known?.name ? ' — ' + known.name : ''}.</p>}
              <label className="flex min-h-11 items-start gap-3 text-sm leading-6">
                <input type="checkbox" disabled={!validSelection || saving} checked={approved} onChange={e => setApproved(e.target.checked)} className="mt-1 size-5 shrink-0 accent-primary" />
                أؤكد أن العميل حضر شخصيًا، وراجعت دليل هويته وسجل Casher قبل ربط المحفظة التاريخية.
              </label>
              <button type="submit" disabled={!canSubmit} className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 text-sm font-bold text-primary-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 sm:w-auto">
                <Link2 aria-hidden="true" className="size-4" />{saving ? 'جاري اعتماد الربط…' : 'اعتماد ربط المحفظة'}
              </button>
            </div>
          </>}
      </form>}
    </main>
  );
}
