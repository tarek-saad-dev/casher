'use client';

import { useEffect, useRef, useState } from 'react';
import { Search, LogOut, Unlink, AlertTriangle } from 'lucide-react';

type Account = { accountId: string; phoneMasked: string; linkStatus: string; legacyClientId: number | null; clientName: string | null;
  linkApprovedAt: string | null; linkApprovedBy: number | null; createdAt: string; liveSessions: number };
type Action = 'UNLINK' | 'REVOKE_SESSIONS';
const endpoint = '/api/admin/cut-club/member-account';
const statusLabel: Record<string, string> = { ACTIVE: 'مربوط بمحفظة', REVIEW_REQUIRED: 'يحتاج مراجعة ربط', UNLINKED: 'عضو غير مرتبط' };
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const date = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value));
function validAccount(value: unknown): value is Account {
  if (!value || typeof value !== 'object') return false;
  const a = value as Record<string, unknown>;
  return typeof a.accountId === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(a.accountId) &&
    typeof a.phoneMasked === 'string' && typeof a.linkStatus === 'string' && Object.hasOwn(statusLabel, a.linkStatus) &&
    (a.legacyClientId === null || (count(a.legacyClientId) && a.legacyClientId > 0)) &&
    (a.clientName === null || typeof a.clientName === 'string') &&
    (a.linkApprovedAt === null || date(a.linkApprovedAt)) &&
    (a.linkApprovedBy === null || count(a.linkApprovedBy)) && date(a.createdAt) && count(a.liveSessions);
}
const buttonClass = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-border bg-card px-4 py-2 text-sm font-semibold focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50';

export default function CutClubMemberSupportPage() {
  const [phone, setPhone] = useState('');
  const [result, setResult] = useState<{ phone: string; account: Account | null } | null>(null);
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [refreshError, setRefreshError] = useState('');
  const lock = useRef(false);
  const alive = useRef(true);
  const lookup = useRef<AbortController | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; lookup.current?.abort(); };
  }, []);
  const current = result?.phone === phone.trim() ? result : null;
  const account = current?.account ?? null;
  const reasonValid = reason.trim().length >= 5 && reason.trim().length <= 300;

  async function readAccount(searched: string) {
    lookup.current?.abort();
    const controller = new AbortController();
    lookup.current = controller;
    const r = await fetch(endpoint + '?phone=' + encodeURIComponent(searched), {
      cache: 'no-store', credentials: 'same-origin', signal: controller.signal,
    });
    const d = await r.json();
    if (!r.ok || d?.ok !== true || (d.account !== null && !validAccount(d.account))) throw Error(d?.code || 'DENIED');
    if (alive.current && !controller.signal.aborted) setResult({ phone: searched, account: d.account });
  }

  const search = async (e: React.FormEvent) => {
    e.preventDefault();
    if (lock.current || !phone.trim()) return;
    lock.current = true;
    setBusy(true); setResult(null); setPending(null); setReason(''); setError(''); setMessage(''); setRefreshError('');
    try {
      await readAccount(phone.trim());
    } catch (err) {
      if (alive.current) setError(err instanceof Error && err.message === 'INVALID_PHONE' ? 'رقم الموبايل غير صحيح.' : 'تعذر التحقق من العضوية. أعد البحث وتأكد من صلاحيات الإدارة.');
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const eligible = (action: Action) => !!account && reasonValid && !busy &&
    (action === 'UNLINK' ? account.linkStatus === 'ACTIVE' : account.liveSessions > 0);

  const act = async () => {
    if (!pending || !account || !current || !eligible(pending) || lock.current) return;
    const action = pending;
    const searched = current.phone;
    lock.current = true;
    setBusy(true); setPending(null); setError(''); setMessage(''); setRefreshError('');
    try {
      const r = await fetch(endpoint, { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({accountId:account.accountId,action,reason:reason.trim()}) });
      const d = await r.json();
      if (!r.ok || d?.ok !== true || d.action !== action || !count(d.revokedSessions) ||
        (action === 'UNLINK' ? d.linkStatus !== 'REVIEW_REQUIRED' : d.linkStatus !== account.linkStatus)) throw Error('UNCONFIRMED');
      if (!alive.current) return;
      setMessage(action === 'UNLINK'
        ? `تم فك الربط وإلغاء ${d.revokedSessions} جلسة. الحساب رجع لحالة المراجعة.`
        : `تم إلغاء ${d.revokedSessions} جلسة. العميل يحتاج لتسجيل الدخول من جديد.`);
      setReason(''); setResult(null);
      try { await readAccount(searched); }
      catch { if (alive.current) setRefreshError('تم تأكيد الإجراء، لكن تعذر تحديث بيانات العضوية. أعد البحث قبل أي إجراء آخر.'); }
    } catch {
      if (alive.current) {
        setResult(null); setReason('');
        setError('نتيجة الإجراء غير مؤكدة. أعد البحث عن العضوية وراجع حالتها قبل تكرار الطلب.');
      }
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  };

  return (
    <main dir="rtl" lang="ar" className="mx-auto w-full max-w-3xl space-y-5 px-1 py-4 text-foreground sm:px-4">
      <header>
        <p className="text-xs font-semibold text-muted-foreground">CUT CLUB / الإدارة</p>
        <h1 className="mt-1 text-2xl font-bold">دعم عضويات العملاء</h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">ابحث بالرقم الموثق لتراجع العضوية أو تدير جلسات العميل. إجراءات الدعم لا تغيّر النقاط أو القسائم.</p>
      </header>
      <form onSubmit={search} className="flex flex-wrap items-end gap-2 rounded-2xl border border-border bg-card p-4">
        <label className="min-w-0 flex-1 text-sm font-semibold">رقم الموبايل الموثق
          <input dir="ltr" inputMode="tel" value={phone} disabled={busy} required placeholder="01xxxxxxxxx"
            onChange={e => {
              setPhone(e.target.value); setResult(null); setPending(null); setReason(''); setError(''); setMessage(''); setRefreshError('');
            }} className="mt-2 block min-h-11 w-full rounded-lg border border-border bg-background px-3" />
        </label>
        <button type="submit" disabled={busy || !phone.trim()} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-bold text-primary-foreground disabled:opacity-50">
          <Search aria-hidden="true" className="size-4" /> بحث
        </button>
      </form>
      {message && <p role="status" className="rounded-xl border border-success/30 bg-success-soft p-3 text-sm font-semibold text-success">{message}</p>}
      {refreshError && <p role="alert" className="rounded-xl border border-warning/30 bg-warning-soft p-3 text-sm">{refreshError}</p>}
      {error && <p role="alert" className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive-soft p-3 text-sm text-destructive"><AlertTriangle aria-hidden="true" className="size-5 shrink-0" />{error}</p>}
      {busy && <p role="status" className="text-sm text-muted-foreground">جاري التحقق من الطلب…</p>}
      {current && !account && <p className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">لا توجد عضوية CUT CLUB مسجلة بهذا الرقم.</p>}
      {account && <section aria-labelledby="member-account" className="space-y-4 rounded-2xl border border-border bg-card p-4 sm:p-5">
        <h2 id="member-account" className="text-lg font-bold">العضوية المحددة</h2>
        <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3 text-sm">
          <dt className="text-muted-foreground">الرقم</dt><dd dir="ltr" className="text-right font-semibold">{account.phoneMasked}</dd>
          <dt className="text-muted-foreground">الحالة</dt><dd className="font-semibold">{statusLabel[account.linkStatus]}</dd>
          <dt className="text-muted-foreground">سجل Casher</dt><dd className="break-words">{account.legacyClientId ? `${account.clientName || 'بدون اسم'} #${account.legacyClientId}` : '—'}</dd>
          <dt className="text-muted-foreground">اعتماد الربط</dt><dd className="break-words">{account.linkApprovedAt ? `${new Date(account.linkApprovedAt).toLocaleString('ar-EG')} — موظف #${account.linkApprovedBy}` : '—'}</dd>
          <dt className="text-muted-foreground">جلسات مفتوحة</dt><dd className="font-semibold tabular-nums">{account.liveSessions}</dd>
        </dl>
        <label className="block text-sm font-semibold">سبب الإجراء (إلزامي)
          <input value={reason} disabled={busy || !!pending} maxLength={300} onChange={e => setReason(e.target.value)}
            className="mt-2 block min-h-11 w-full rounded-lg border border-border bg-background px-3" placeholder="مثال: العميل فقد موبايله" />
          <span className="mt-1 block text-xs font-normal text-muted-foreground">اكتب السبب من 5 إلى 300 حرف.</span>
        </label>
        {!pending && <div className="flex flex-wrap gap-2">
          <button type="button" disabled={!eligible('REVOKE_SESSIONS')} onClick={() => setPending('REVOKE_SESSIONS')} className={buttonClass}>
            <LogOut aria-hidden="true" className="size-4" /> خروج من كل الأجهزة
          </button>
          {account.linkStatus === 'ACTIVE' && <button type="button" disabled={!eligible('UNLINK')} onClick={() => setPending('UNLINK')}
            className={buttonClass + ' text-destructive'}><Unlink aria-hidden="true" className="size-4" /> فك ربط المحفظة</button>}
        </div>}
        {pending && <section aria-label="تأكيد إجراء الدعم" className="space-y-3 rounded-xl border border-warning/30 bg-warning-soft p-3 text-sm">
          <h3 className="font-semibold">{pending === 'UNLINK' ? 'تأكيد فك ربط المحفظة' : 'تأكيد خروج العميل من كل الأجهزة'}</h3>
          <p>العضوية: <bdi>{account.phoneMasked}</bdi> — {account.clientName || 'بدون اسم'}</p>
          <p>السبب: {reason.trim()}</p>
          <p>{pending === 'UNLINK' ? 'سيعود الحساب للمراجعة وتُلغى جلساته. سيحتاج العميل لاعتماد الهوية من جديد.' : 'ستُلغى الجلسات الحالية ويحتاج العميل لتسجيل الدخول من جديد.'} لا تتغير أرصدته.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={!eligible(pending)} onClick={() => void act()} className="min-h-11 rounded-lg bg-destructive px-4 font-semibold text-destructive-foreground disabled:opacity-50">تأكيد الإجراء</button>
            <button type="button" disabled={busy} onClick={() => setPending(null)} className={buttonClass}>إلغاء</button>
          </div>
        </section>}
        {account.linkStatus !== 'ACTIVE' && <p className="text-sm text-muted-foreground">لربط الحساب بسجل عميل استخدم <a className="font-semibold text-primary underline" href="/admin/cut-club/member-review">مراجعة ربط العضويات</a>.</p>}
      </section>}
    </main>
  );
}
