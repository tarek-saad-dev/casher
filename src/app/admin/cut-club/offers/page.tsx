'use client';

import { useEffect, useMemo, useState } from 'react';
import { Percent, Plus, Loader2, AlertCircle } from 'lucide-react';
import PageHeader from '@/components/cut-club/PageHeader';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

type Kind = 'PERCENT' | 'FIXED_PRICE' | 'GIFT';
type Status = 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'ENDED';
type Offer = {
  id: number; titleAr: string; titleEn: string | null; kind: Kind; targetProId: number | null; targetNameAr: string | null;
  targetPrice: number | null; percentOff: number | null; fixedPrice: number | null; giftProId: number | null;
  giftNameAr: string | null; audience: 'ALL' | 'CUT_CLUB'; branchId: number | null; startsOn: string; endsOn: string;
  status: Status; uses: number; givenAmount: number;
  daysMask?: number | null; startMinute?: number | null; endMinute?: number | null;
};
type Service = { id: number; nameAr: string; price: number | null };
type Branch = { id: number; name: string };
type View = { ok: boolean; enabled: boolean; eventsEnabled?: boolean; offers: Offer[]; services: Service[]; branches: Branch[]; error?: string };
type Form = {
  id?: number; titleAr: string; titleEn: string; kind: Kind; targetProId: number | ''; percentOff: number | '';
  fixedPrice: number | ''; giftProId: number | ''; audience: 'ALL' | 'CUT_CLUB'; branchId: number | '';
  startsOn: string; endsOn: string; status: Status;
  allServices: boolean; days: number[]; startTime: string; endTime: string;
};

const DAY_AR = ['الأحد', 'الاتنين', 'التلات', 'الأربع', 'الخميس', 'الجمعة', 'السبت'];
const DAY_ORDER = [6, 0, 1, 2, 3, 4, 5];
const pad2 = (n: number) => String(n).padStart(2, '0');
const toClock = (m: number | null | undefined) => (m == null ? '' : m >= 1440 ? '24:00' : `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`);
function clockAr(m: number): string {
  if (m >= 1440 || m === 0) return '12 بالليل';
  const h = Math.floor(m / 60), mm = m % 60;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const part = h < 12 ? 'الصبح' : h < 17 ? 'الضهر' : 'بالليل';
  return `${h12}${mm ? ':' + pad2(mm) : ''} ${part}`;
}
const maskToDays = (mask: number | null | undefined) => (mask == null ? [] : [0, 1, 2, 3, 4, 5, 6].filter((d) => (mask & (1 << d)) !== 0));
/** "التلات والخميس من 12 الضهر لـ 4 الضهر", or '' for an all-day, every-day offer. */
function eventWhenAr(o: { daysMask?: number | null; startMinute?: number | null; endMinute?: number | null }): string {
  const days = maskToDays(o.daysMask);
  const dayText = days.length ? DAY_ORDER.filter((d) => days.includes(d)).map((d) => DAY_AR[d]).join(' و') : '';
  const timeText = o.startMinute != null && o.endMinute != null ? `من ${clockAr(o.startMinute)} لـ ${clockAr(o.endMinute)}` : '';
  return [dayText, timeText].filter(Boolean).join(' ');
}

const fmt = (n: number) => new Intl.NumberFormat('ar-EG-u-nu-latn').format(n);
const statusAr: Record<Status, string> = { DRAFT: 'مسودة', ACTIVE: 'شغال', PAUSED: 'متوقف', ENDED: 'خلص' };
const kindAr: Record<Kind, string> = { PERCENT: 'خصم نسبة', FIXED_PRICE: 'سعر خاص', GIFT: 'خدمة هدية' };

function monthRange(): { startsOn: string; endsOn: string } {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  const pad = (n: number) => String(n).padStart(2, '0');
  const last = new Date(y, m + 1, 0).getDate();
  return { startsOn: `${y}-${pad(m + 1)}-01`, endsOn: `${y}-${pad(m + 1)}-${pad(last)}` };
}

const emptyForm = (): Form => ({
  titleAr: 'عرض الشهر', titleEn: '', kind: 'PERCENT', targetProId: '', percentOff: 20, fixedPrice: '', giftProId: '',
  audience: 'ALL', branchId: '', ...monthRange(), status: 'DRAFT',
  allServices: false, days: [], startTime: '', endTime: '',
});

function describe(o: Offer): string {
  const target = o.targetProId == null ? 'كل الخدمات' : o.targetNameAr ?? `خدمة ${o.targetProId}`;
  if (o.kind === 'PERCENT') return `${fmt(o.percentOff ?? 0)}% على ${target}`;
  if (o.kind === 'FIXED_PRICE') return `${target} بـ ${fmt(o.fixedPrice ?? 0)} جنيه بدل ${fmt(o.targetPrice ?? 0)}`;
  return `${o.giftNameAr ?? 'خدمة'} هدية مع ${target}`;
}

export default function BookingOffersAdminPage() {
  const [view, setView] = useState<View | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [form, setForm] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true); setError('');
    try {
      const res = await fetch('/api/admin/offers/booking', { cache: 'no-store' });
      const data: View = await res.json();
      if (data.ok) setView(data); else setError(data.error || 'مقدرناش نقرا العروض');
    } catch { setError('مشكلة في الاتصال'); } finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);

  const serviceById = useMemo(() => new Map((view?.services ?? []).map((s) => [s.id, s])), [view]);
  const branchName = (id: number | null) => (id == null ? 'كل الفروع' : view?.branches.find((b) => b.id === id)?.name ?? `فرع ${id}`);

  const toBody = (f: Form) => ({
    titleAr: f.titleAr, titleEn: f.titleEn || null, kind: f.kind,
    targetProId: f.allServices && f.kind === 'PERCENT' ? null : Number(f.targetProId),
    allServices: f.allServices && f.kind === 'PERCENT',
    days: f.days, startTime: f.startTime || null, endTime: f.endTime || null,
    percentOff: f.kind === 'PERCENT' ? Number(f.percentOff) : null,
    fixedPrice: f.kind === 'FIXED_PRICE' ? Number(f.fixedPrice) : null,
    giftProId: f.kind === 'GIFT' ? Number(f.giftProId) : null,
    audience: f.audience, branchId: f.branchId === '' ? null : Number(f.branchId),
    startsOn: f.startsOn, endsOn: f.endsOn, status: f.status,
  });

  const send = async (body: unknown, id?: number) => {
    setSaving(true); setError('');
    try {
      const res = await fetch(id ? `/api/admin/offers/booking/${id}` : '/api/admin/offers/booking', {
        method: id ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const data = await res.json();
      if (data.ok) { setForm(null); await load(); return true; }
      setError(data.error || 'مقدرناش نحفظ العرض');
    } catch { setError('مشكلة في الاتصال'); } finally { setSaving(false); }
    return false;
  };

  const edit = (o: Offer) => setForm({
    id: o.id, titleAr: o.titleAr, titleEn: o.titleEn ?? '', kind: o.kind, targetProId: o.targetProId ?? '',
    percentOff: o.percentOff ?? '', fixedPrice: o.fixedPrice ?? '', giftProId: o.giftProId ?? '', audience: o.audience,
    branchId: o.branchId ?? '', startsOn: o.startsOn, endsOn: o.endsOn, status: o.status,
    allServices: o.targetProId == null, days: maskToDays(o.daysMask),
    startTime: toClock(o.startMinute), endTime: toClock(o.endMinute),
  });

  const setStatus = (o: Offer, status: Status) => send({
    titleAr: o.titleAr, titleEn: o.titleEn, kind: o.kind, targetProId: o.targetProId, allServices: o.targetProId == null,
    days: maskToDays(o.daysMask), startTime: toClock(o.startMinute) || null, endTime: toClock(o.endMinute) || null,
    percentOff: o.percentOff,
    fixedPrice: o.fixedPrice, giftProId: o.giftProId, audience: o.audience, branchId: o.branchId,
    startsOn: o.startsOn, endsOn: o.endsOn, status,
  }, o.id);

  const target = form && form.targetProId !== '' ? serviceById.get(Number(form.targetProId)) : undefined;
  const when = form ? eventWhenAr({
    daysMask: form.days.length && form.days.length < 7 ? form.days.reduce((m, d) => m | (1 << d), 0) : null,
    startMinute: form.startTime && form.endTime ? Number(form.startTime.slice(0, 2)) * 60 + Number(form.startTime.slice(3, 5)) : null,
    endMinute: form.startTime && form.endTime ? Number(form.endTime.slice(0, 2)) * 60 + Number(form.endTime.slice(3, 5)) : null,
  }) : '';
  const preview = form && form.allServices && form.kind === 'PERCENT' && form.percentOff !== '' ? (
    `كل الخدمات عليها ${fmt(Number(form.percentOff))}% خصم${when ? ' ' + when : ''}، والمواعيد دي هتبان عليها علامة الخصم في الحجز`
  ) : form && target ? (
    form.kind === 'PERCENT' && form.percentOff !== ''
      ? `العميل هيشوف ${fmt(target.price ?? 0)} مشطوبة وجنبها ${fmt(Math.round((target.price ?? 0) * (1 - Number(form.percentOff) / 100)))} جنيه`
      : form.kind === 'FIXED_PRICE' && form.fixedPrice !== ''
        ? `العميل هيشوف ${fmt(target.price ?? 0)} مشطوبة وجنبها ${fmt(Number(form.fixedPrice))} جنيه`
        : form.kind === 'GIFT' && form.giftProId !== ''
          ? `اللي يحجز ${target.nameAr} ياخد ${serviceById.get(Number(form.giftProId))?.nameAr ?? 'الهدية'} مجانًا`
          : ''
  ) : '';

  return (
    <div className="space-y-6" dir="rtl">
      <PageHeader icon={Percent} title="عروض الحجز والهدايا"
        description="العرض بيظهر في الحجز أونلاين بسعر مشطوب، والكاشير بيطبّقه لوحده لما الحجز يتفتح"
        gradient="from-brand-soft to-primary-soft"
        actions={!form ? <Button onClick={() => setForm(emptyForm())} data-testid="offer-new"><Plus className="w-4 h-4 ml-1" /> عرض جديد</Button> : undefined} />

      {error && <p className="text-danger flex items-center gap-2" role="alert"><AlertCircle className="w-4 h-4" />{error}</p>}
      {loading && <Loader2 className="w-6 h-6 animate-spin" aria-label="جاري التحميل" />}
      {view && !view.enabled && (
        <p className="text-muted-foreground" data-testid="offers-switch-off">العروض لسه مش ظاهرة للعملاء. تقدر تجهّزها من هنا، وبتظهر لما تتشغّل.</p>
      )}

      {form && view && (
        <div className="rounded-xl border border-border p-4 space-y-4" data-testid="offer-form">
          <div className="grid gap-3 sm:grid-cols-2">
            <div><Label>اسم العرض (بيظهر للعميل)</Label><Input value={form.titleAr} onChange={(e) => setForm({ ...form, titleAr: e.target.value })} /></div>
            <div><Label>الاسم بالإنجليزي (اختياري)</Label><Input value={form.titleEn} onChange={(e) => setForm({ ...form, titleEn: e.target.value })} /></div>
            <div><Label>نوع العرض</Label>
              <select className="w-full rounded-md border border-border bg-transparent p-2" value={form.kind}
                onChange={(e) => setForm({ ...form, kind: e.target.value as Kind })}>
                <option value="PERCENT">خصم نسبة على خدمة</option>
                <option value="FIXED_PRICE">سعر خاص لخدمة</option>
                <option value="GIFT">خدمة هدية مع خدمة</option>
              </select>
            </div>
            <div><Label>{form.kind === 'GIFT' ? 'لما العميل يحجز' : 'الخدمة'}</Label>
              <select className="w-full rounded-md border border-border bg-transparent p-2"
                value={form.allServices && form.kind === 'PERCENT' ? 'all' : form.targetProId}
                onChange={(e) => e.target.value === 'all'
                  ? setForm({ ...form, allServices: true, targetProId: '' })
                  : setForm({ ...form, allServices: false, targetProId: e.target.value === '' ? '' : Number(e.target.value) })}>
                <option value="">اختار خدمة</option>
                {view.eventsEnabled && form.kind === 'PERCENT' && <option value="all">كل الخدمات</option>}
                {view.services.map((s) => <option key={s.id} value={s.id}>{s.nameAr} ({fmt(s.price ?? 0)} جنيه)</option>)}
              </select>
            </div>
            {form.kind === 'PERCENT' && (
              <div><Label>نسبة الخصم %</Label><Input type="number" min={1} max={100} value={form.percentOff}
                onChange={(e) => setForm({ ...form, percentOff: e.target.value === '' ? '' : Number(e.target.value) })} /></div>
            )}
            {form.kind === 'FIXED_PRICE' && (
              <div><Label>السعر في العرض (جنيه)</Label><Input type="number" min={0} value={form.fixedPrice}
                onChange={(e) => setForm({ ...form, fixedPrice: e.target.value === '' ? '' : Number(e.target.value) })} /></div>
            )}
            {form.kind === 'GIFT' && (
              <div><Label>ياخد هدية</Label>
                <select className="w-full rounded-md border border-border bg-transparent p-2" value={form.giftProId}
                  onChange={(e) => setForm({ ...form, giftProId: e.target.value === '' ? '' : Number(e.target.value) })}>
                  <option value="">اختار خدمة الهدية</option>
                  {view.services.map((s) => <option key={s.id} value={s.id}>{s.nameAr}</option>)}
                </select>
              </div>
            )}
            <div><Label>مين ياخد العرض</Label>
              <select className="w-full rounded-md border border-border bg-transparent p-2" value={form.audience}
                onChange={(e) => setForm({ ...form, audience: e.target.value as 'ALL' | 'CUT_CLUB' })}>
                <option value="ALL">كل العملاء</option>
                <option value="CUT_CLUB">أعضاء CUT CLUB بس</option>
              </select>
            </div>
            <div><Label>الفرع</Label>
              <select className="w-full rounded-md border border-border bg-transparent p-2" value={form.branchId}
                onChange={(e) => setForm({ ...form, branchId: e.target.value === '' ? '' : Number(e.target.value) })}>
                <option value="">كل الفروع</option>
                {view.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
            <div><Label>من يوم</Label><Input type="date" value={form.startsOn} onChange={(e) => setForm({ ...form, startsOn: e.target.value })} /></div>
            <div><Label>لحد يوم</Label><Input type="date" value={form.endsOn} onChange={(e) => setForm({ ...form, endsOn: e.target.value })} /></div>
            <div><Label>الحالة</Label>
              <select className="w-full rounded-md border border-border bg-transparent p-2" value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value as Status })}>
                <option value="DRAFT">مسودة (مش ظاهر)</option>
                <option value="ACTIVE">شغال</option>
                <option value="PAUSED">متوقف</option>
                <option value="ENDED">خلص</option>
              </select>
            </div>
          </div>
          {view.eventsEnabled && (
            <div className="space-y-2 rounded-lg border border-dashed border-border p-3" data-testid="offer-event">
              <p className="text-sm font-bold">إيفنت (اختياري): أيام وساعات معينة بس</p>
              <div className="flex flex-wrap gap-2">
                {DAY_ORDER.map((d) => {
                  const on = form.days.includes(d);
                  return (
                    <button key={d} type="button" aria-pressed={on} data-testid={`offer-day-${d}`}
                      onClick={() => setForm({ ...form, days: on ? form.days.filter((x) => x !== d) : [...form.days, d] })}
                      className={`rounded-full border px-3 py-1 text-sm ${on ? 'border-primary bg-primary text-primary-foreground' : 'border-border'}`}>
                      {DAY_AR[d]}
                    </button>
                  );
                })}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div><Label>من الساعة</Label><Input type="time" value={form.startTime} onChange={(e) => setForm({ ...form, startTime: e.target.value })} /></div>
                <div><Label>لحد الساعة</Label><Input type="time" value={form.endTime} onChange={(e) => setForm({ ...form, endTime: e.target.value })} /></div>
              </div>
              <p className="text-xs text-muted-foreground">
                {when ? `العرض شغال ${when} بس، حسب ميعاد الحجز.` : 'من غير أيام ولا ساعات، العرض شغال طول اليوم كل يوم بين التاريخين.'}
              </p>
            </div>
          )}
          {preview && <p className="text-sm text-success" data-testid="offer-preview">{preview}</p>}
          <p className="text-xs text-muted-foreground">لو العميل عنده قسيمة CUT CLUB على نفس الخدمة، بياخد الأحسن ليه منهم، مش الاتنين.</p>
          <div className="flex gap-2">
            <Button onClick={() => send(toBody(form), form.id)} disabled={saving} data-testid="offer-save">{saving ? 'بيتحفظ...' : 'احفظ'}</Button>
            <Button variant="outline" onClick={() => setForm(null)}>إلغاء</Button>
          </div>
        </div>
      )}

      {view && view.offers.length === 0 && !form && (
        <p className="text-muted-foreground" data-testid="offers-empty">مفيش عروض لسه. اعمل أول عرض من «عرض جديد».</p>
      )}

      {view?.offers.map((o) => (
        <div key={o.id} className="rounded-xl border border-border p-4 space-y-2" data-testid="offer-card">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="font-bold">{o.titleAr} <span className="text-xs text-muted-foreground">({statusAr[o.status]} · {kindAr[o.kind]})</span></p>
              <p className="text-sm">{describe(o)}</p>
              <p className="text-xs text-muted-foreground">
                من {o.startsOn} لحد {o.endsOn}{eventWhenAr(o) ? ` · ${eventWhenAr(o)}` : ''} · {o.audience === 'CUT_CLUB' ? 'أعضاء CUT CLUB' : 'كل العملاء'} · {branchName(o.branchId)}
              </p>
              <p className="text-xs text-muted-foreground">اتستخدم {fmt(Number(o.uses))} مرة · خصومات وهدايا بقيمة {fmt(Math.round(Number(o.givenAmount)))} جنيه</p>
            </div>
            {!form && (
              <div className="flex shrink-0 flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={() => edit(o)}>تعديل</Button>
                {o.status !== 'ACTIVE' && o.status !== 'ENDED' && <Button size="sm" disabled={saving} onClick={() => setStatus(o, 'ACTIVE')}>شغّل</Button>}
                {o.status === 'ACTIVE' && <Button variant="outline" size="sm" disabled={saving} onClick={() => setStatus(o, 'PAUSED')}>وقّف</Button>}
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
