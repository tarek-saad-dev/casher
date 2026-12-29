'use client';

import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, GraduationCap, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { CartItem } from '@/lib/types';

type Kind = 'SCHOOL' | 'UNIVERSITY';
type Next = { level: number; members: number; percent: number; membersNeeded: number } | null;
type SchoolInfo = { id: number; name: string; kind: Kind; percent: number; open: boolean; activeMembers: number; next: Next };
type Standing = { status: 'NONE' | 'PENDING' | 'VERIFIED' | 'EXPIRED'; expiresOn: string | null; school: SchoolInfo | null; capEgp: number | null };
type Choice = { lineId: string; proId: number; listPrice: number; amount: number; percentApplied: number };
type Quote = { choice: Choice | null; reason: string | null; usedToday: boolean };

export type PosSchoolApplied = { useId: number; lineId: string; proId: number; listPrice: number; amount: number; percent: number; schoolName: string };

export type PosSchoolControlProps = {
  clientId: number | null;
  items: CartItem[];
  applied: PosSchoolApplied | null;
  /** Why the school discount can't go on this invoice right now (another discount is on it). */
  blockReason: string | null;
  onApplied: (a: PosSchoolApplied) => void;
  onClear: () => void;
};

const kindAr = (k: Kind) => (k === 'UNIVERSITY' ? 'جروب الجامعة' : 'المدرسة');
const memberWord = (k: Kind) => (k === 'UNIVERSITY' ? 'عضو' : 'طالب');
const fmt = (n: number) => new Intl.NumberFormat('ar-EG-u-nu-latn').format(n);
const reasonAr: Record<string, string> = {
  USED_TODAY: 'أخد خصم المدرسة النهارده خلاص.',
  NOT_OPEN: 'لسه العدد ما وصلش للي يفتح الخصم.',
  NO_ELIGIBLE_SERVICE: 'الخصم على الحلاقة أو الشعر والدقن بس.',
  NOT_VERIFIED: 'شوف الكارنيه الأول.',
  CARD_EXPIRED: 'تأكيد السنة اللي فاتت خلص. شوف الكارنيه الجديد.',
};

async function postJson(url: string, body: unknown) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) });
  const data = await r.json().catch(() => null);
  return { ok: r.ok && data?.ok === true, status: r.status, data };
}

/** The customer's school or university: card check, level, and today's school discount. Hidden when switched off. */
export default function PosSchoolDiscount(p: PosSchoolControlProps & { saving: boolean }) {
  const [standing, setStanding] = useState<{ clientId: number; s: Standing } | null>(null);
  const [hidden, setHidden] = useState(false);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [card, setCard] = useState('');
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<{ id: number; name: string; kind: Kind; activeMembers: number; percent: number }[]>([]);
  const [pickId, setPickId] = useState<number | null>(null);
  const reloadRef = useRef(0);
  const [reload, setReload] = useState(0);

  const clientId = p.clientId;
  useEffect(() => {
    if (!clientId) return;
    const c = new AbortController();
    fetch(`/api/pos/cut-club/school?clientId=${clientId}`, { cache: 'no-store', credentials: 'same-origin', signal: c.signal })
      .then(async (r) => {
        if (r.status === 404 || r.status === 403 || r.status === 503) { setHidden(true); return; }
        const d = await r.json().catch(() => null);
        if (d?.ok && d.clientId === clientId) { setHidden(false); setStanding({ clientId, s: { status: d.status, expiresOn: d.expiresOn, school: d.school, capEgp: d.capEgp } }); }
      })
      .catch(() => undefined);
    return () => c.abort();
  }, [clientId, reload]);

  const s = standing && standing.clientId === clientId ? standing.s : null;
  const linesKey = JSON.stringify(p.items.map((i) => [i.id, i.ProID, i.SPrice, i.Qty, i.Dis, i.DisVal]));
  useEffect(() => {
    if (!clientId || !s || s.status !== 'VERIFIED' || p.applied) { setQuote(null); return; }
    const lines = p.items.filter((i) => !i.packageMeta && i.SPrice > 0 && i.Dis === 0 && i.DisVal === 0)
      .map((i) => ({ lineId: i.id, proId: i.ProID, listPrice: i.SPrice, qty: i.Qty }));
    if (lines.length === 0) { setQuote(null); return; }
    const seq = ++reloadRef.current;
    const t = setTimeout(() => {
      void postJson('/api/pos/cut-club/school', { clientId, lines }).then((r) => {
        if (seq !== reloadRef.current) return;
        setQuote(r.ok ? { choice: r.data.choice, reason: r.data.reason, usedToday: r.data.usedToday } : null);
      });
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientId, s?.status, linesKey, !!p.applied]);

  useEffect(() => {
    if (!verifyOpen || s?.school || q.trim().length < 2) { setFound([]); return; }
    const c = new AbortController();
    const t = setTimeout(() => {
      fetch(`/api/pos/cut-club/school?q=${encodeURIComponent(q.trim())}`, { cache: 'no-store', credentials: 'same-origin', signal: c.signal })
        .then((r) => r.json()).then((d) => { if (d?.ok) setFound(d.schools ?? []); }).catch(() => undefined);
    }, 250);
    return () => { clearTimeout(t); c.abort(); };
  }, [q, verifyOpen, s?.school]);

  if (!clientId || hidden || !s) return null;

  const verify = async () => {
    setBusy(true); setError('');
    const r = await postJson('/api/pos/cut-club/school/verify', { clientId, cardNumber: card, schoolId: s.school?.id ?? pickId ?? undefined });
    setBusy(false);
    if (!r.ok) { setError(r.data?.error || 'مقدرناش نأكد الكارنيه.'); return; }
    setCard(''); setVerifyOpen(false); setPickId(null); setQ('');
    setReload((v) => v + 1);
  };
  const apply = async () => {
    if (!quote?.choice || !s.school) return;
    setBusy(true); setError('');
    const lines = p.items.filter((i) => !i.packageMeta && i.SPrice > 0 && i.Dis === 0 && i.DisVal === 0)
      .map((i) => ({ lineId: i.id, proId: i.ProID, listPrice: i.SPrice, qty: i.Qty }));
    const r = await postJson('/api/pos/cut-club/school/claim', { clientId, lines });
    setBusy(false);
    if (!r.ok || !r.data?.choice) { setError(r.data?.error || 'مقدرناش نطبّق خصم المدرسة.'); return; }
    const c = r.data.choice as Choice;
    p.onApplied({ useId: Number(r.data.useId), lineId: c.lineId, proId: c.proId, listPrice: c.listPrice, amount: c.amount, percent: c.percentApplied, schoolName: s.school.name });
  };

  const sch = s.school;
  return (
    <section dir="rtl" aria-label="خصم المدرسة أو الجامعة" data-testid="pos-school"
      className={`rounded-xl border-2 p-3 space-y-2 ${p.applied ? 'border-success/60 bg-success-soft' : 'border-border bg-card'}`}>
      <p className="flex items-center gap-2 text-sm font-semibold">
        {p.applied ? <CheckCircle2 className="h-4 w-4 text-success" aria-hidden="true" /> : <GraduationCap className="h-4 w-4 text-muted-foreground" aria-hidden="true" />}
        {sch ? `${kindAr(sch.kind)}: ${sch.name}` : 'طالب؟ خصم المدرسة أو الجامعة'}
      </p>

      {p.applied && <>
        <p className="text-sm text-success font-bold" data-testid="pos-school-applied">خصم {kindAr(sch?.kind ?? 'SCHOOL')} {fmt(p.applied.amount)} ج مطبّق على الخدمة.</p>
        <p className="text-[11px] text-muted-foreground">العميل هياخد كوينزه عادي على اللي دفعه. خصم المدرسة مرة واحدة في اليوم.</p>
        <Button type="button" variant="outline" className="w-full bg-background" disabled={p.saving} onClick={p.onClear}>شيل خصم المدرسة</Button>
      </>}

      {!p.applied && sch && <>
        <p className="text-xs" data-testid="pos-school-level">
          {sch.open ? <>الخصم دلوقتي <span className="font-bold tabular-nums">{fmt(sch.percent)}%</span>، و{fmt(sch.activeMembers)} {memberWord(sch.kind)} نشط.</>
            : <>{fmt(sch.activeMembers)} {memberWord(sch.kind)} نشط، والخصم بيفتح لما يبقوا {fmt(sch.next?.members ?? 5)}.</>}
          {sch.open && sch.next && <> فاضل {fmt(sch.next.membersNeeded)} على {fmt(sch.next.percent)}%.</>}
        </p>
        {s.status === 'VERIFIED' && <p className="text-[11px] text-muted-foreground">الكارنيه متأكد لحد {s.expiresOn}.</p>}
        {s.status === 'PENDING' && <p className="text-xs text-warning">{sch.kind === 'UNIVERSITY'
          ? 'الطالب دخل الجروب من الموقع، ومستني تشوف كارنيه الجامعة. كل عضو تأكده بيزوّد الجروب 1%.'
          : 'الطالب ضاف مدرسته من الموقع ومستني تشوف الكارنيه.'}</p>}
        {s.status === 'EXPIRED' && <p className="text-xs text-warning">تأكيد السنة اللي فاتت خلص. شوف الكارنيه الجديد.</p>}
      </>}

      {!p.applied && s.status === 'VERIFIED' && quote && (
        quote.choice
          ? (p.blockReason
            ? <p className="text-xs text-muted-foreground">{p.blockReason}</p>
            : <Button type="button" className="w-full" disabled={p.saving || busy} onClick={() => void apply()} data-testid="pos-school-apply">
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : `طبّق خصم ${kindAr(sch?.kind ?? 'SCHOOL')}: ${fmt(quote.choice.amount)} ج`}
              </Button>)
          : <p className="text-xs text-muted-foreground" data-testid="pos-school-reason">{reasonAr[quote.reason ?? ''] ?? ''}</p>
      )}

      {!p.applied && s.status !== 'VERIFIED' && (verifyOpen ? (
        <div className="space-y-2" data-testid="pos-school-verify">
          {!sch && <>
            <input className="w-full rounded-md border border-border bg-background p-2 text-sm" placeholder="اسم المدرسة أو الجامعة" value={q} onChange={(e) => setQ(e.target.value)} />
            {found.length > 0 && <ul className="space-y-1">{found.map((f) => (
              <li key={f.id}><button type="button" onClick={() => setPickId(f.id)}
                className={`w-full rounded-md border p-2 text-right text-xs ${pickId === f.id ? 'border-primary bg-primary-soft' : 'border-border'}`}>
                {f.name} · {f.kind === 'UNIVERSITY' ? 'جامعة' : 'مدرسة'} · {fmt(f.activeMembers)} نشط</button></li>
            ))}</ul>}
            {q.trim().length >= 2 && found.length === 0 && <p className="text-[11px] text-muted-foreground">مش لاقيين المدرسة. خلي الطالب يضيفها من حسابه في CUT CLUB. طالب جامعة؟ يأسس جروب أو يدخل جروب صاحبه من الموقع.</p>}
          </>}
          <input className="w-full rounded-md border border-border bg-background p-2 text-sm" dir="ltr" inputMode="text" autoComplete="off" maxLength={40}
            placeholder="رقم الكارنيه" value={card} onChange={(e) => setCard(e.target.value)} />
          <p className="text-[11px] text-muted-foreground">اتأكد إن الاسم والصورة هما العميل، وإن الكارنيه بتاع السنة دي.</p>
          <div className="flex gap-2">
            <Button type="button" className="flex-1" disabled={busy || p.saving || card.trim().length < 3 || (!sch && !pickId)} onClick={() => void verify()} data-testid="pos-school-verify-save">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : 'شفت الكارنيه'}
            </Button>
            <Button type="button" variant="ghost" onClick={() => { setVerifyOpen(false); setError(''); }}>إلغاء</Button>
          </div>
        </div>
      ) : (
        <Button type="button" variant="outline" className="w-full" disabled={p.saving} onClick={() => setVerifyOpen(true)} data-testid="pos-school-verify-open">
          {s.status === 'NONE' ? 'طالب؟ شوف الكارنيه' : 'شوف الكارنيه'}
        </Button>
      ))}

      {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
    </section>
  );
}
