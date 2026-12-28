'use client';

import { useEffect, useMemo, useState } from 'react';
import { Ticket, Plus, Loader2, AlertCircle, Trash2 } from 'lucide-react';
import PageHeader from '@/components/cut-club/PageHeader';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

type Status = 'ACTIVE' | 'PAUSED' | 'ARCHIVED';
type Item = { proId: number; name: string; qty: number; isBonus: boolean; listPrice: number };
type Product = {
  passProductId: number; nameAr: string; saleProId: number; saleProName: string; salePrice: number;
  validityDays: number; branchId: number | null; status: Status; notesAr: string | null; items: Item[];
  valueTotal: number; soldCount: number;
};
type Liability = { openValue: number; openVisits: number; openGifts: number; activeCards: number; endingSoon: number; soldTotal: number; usedValue: number };
type Service = { id: number; nameAr: string; price: number };
type Branch = { id: number; name: string };
type View = { ok: boolean; enabled: boolean; products: Product[]; liability: Liability; services: Service[]; branches: Branch[]; error?: string };
type FormItem = { proId: number | ''; qty: number; isBonus: boolean };
type Form = { nameAr: string; saleProId: number | ''; validityDays: number; branchId: number | ''; notesAr: string; items: FormItem[] };

const fmt = (n: number) => new Intl.NumberFormat('ar-EG-u-nu-latn').format(Math.round(n));
const statusAr: Record<Status, string> = { ACTIVE: 'بيتباع', PAUSED: 'متوقف', ARCHIVED: 'متشال' };
const emptyForm = (): Form => ({
  nameAr: 'PASS شعر ودقن ×4', saleProId: '', validityDays: 120, branchId: '', notesAr: '',
  items: [{ proId: '', qty: 4, isBonus: false }, { proId: '', qty: 4, isBonus: true }],
});

export default function CutPassAdminPage() {
  const [view, setView] = useState<View | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [form, setForm] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true); setError('');
    try {
      const res = await fetch('/api/admin/cut-club/passes', { cache: 'no-store' });
      const data: View = await res.json();
      if (data.ok) setView(data); else setError(data.error || 'مقدرناش نقرا الكروت');
    } catch { setError('مشكلة في الاتصال'); } finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);

  const serviceById = useMemo(() => new Map((view?.services ?? []).map((s) => [s.id, s])), [view]);
  const branchName = (id: number | null) => (id == null ? 'كل الفروع' : view?.branches.find((b) => b.id === id)?.name ?? `فرع ${id}`);

  const price = form && form.saleProId !== '' ? serviceById.get(Number(form.saleProId))?.price ?? 0 : 0;
  const value = form ? form.items.reduce((s, it) => s + (it.proId === '' ? 0 : (serviceById.get(Number(it.proId))?.price ?? 0) * it.qty), 0) : 0;
  const mainValue = form ? form.items.filter((i) => !i.isBonus).reduce((s, it) => s + (it.proId === '' ? 0 : (serviceById.get(Number(it.proId))?.price ?? 0) * it.qty), 0) : 0;

  const save = async () => {
    if (!form) return;
    setSaving(true); setError('');
    try {
      const res = await fetch('/api/admin/cut-club/passes', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nameAr: form.nameAr, saleProId: Number(form.saleProId), validityDays: Number(form.validityDays),
          branchId: form.branchId === '' ? null : Number(form.branchId), notesAr: form.notesAr || null,
          items: form.items.filter((i) => i.proId !== '').map((i) => ({ proId: Number(i.proId), qty: Number(i.qty), isBonus: i.isBonus })),
        }),
      });
      const data = await res.json();
      if (data.ok) { setForm(null); await load(); } else setError(data.error || 'مقدرناش نحفظ الكارت');
    } catch { setError('مشكلة في الاتصال'); } finally { setSaving(false); }
  };

  const setStatus = async (p: Product, status: Status) => {
    setSaving(true); setError('');
    try {
      const res = await fetch(`/api/admin/cut-club/passes/${p.passProductId}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }),
      });
      const data = await res.json();
      if (data.ok) await load(); else setError(data.error || 'مقدرناش نحفظ الكارت');
    } catch { setError('مشكلة في الاتصال'); } finally { setSaving(false); }
  };

  const select = 'w-full rounded-md border border-border bg-background text-foreground p-2';

  return (
    <div className="space-y-6" dir="rtl">
      <PageHeader icon={Ticket} title="CUT PASS"
        description="كارت زيارات مدفوع مقدم: العميل يدفع الخدمات كاملة ويستخدمها وقت ما يحب، والهدية فوقهم"
        gradient="from-brand-soft to-primary-soft"
        actions={!form ? <Button onClick={() => setForm(emptyForm())} data-testid="pass-new"><Plus className="w-4 h-4 ml-1" /> كارت جديد</Button> : undefined} />

      {error && <p className="text-danger flex items-center gap-2" role="alert"><AlertCircle className="w-4 h-4" />{error}</p>}
      {loading && <Loader2 className="w-6 h-6 animate-spin" aria-label="جاري التحميل" />}
      {view && !view.enabled && (
        <p className="text-muted-foreground" data-testid="pass-switch-off">CUT PASS لسه مقفول في الكاشير. تقدر تجهّز الكروت من هنا، والكاشير يبدأ يبيعها لما يتشغّل.</p>
      )}

      {view && (
        <div className="grid gap-3 sm:grid-cols-3" data-testid="pass-liability">
          <div className="rounded-xl border border-border p-4">
            <p className="text-sm text-muted-foreground">زيارات مدفوعة ولسه ما اتستخدمتش</p>
            <p className="text-2xl font-bold text-foreground">{fmt(view.liability.openValue)} جنيه</p>
            <p className="text-xs text-muted-foreground">{fmt(view.liability.openVisits)} زيارة و{fmt(view.liability.openGifts)} هدية على {fmt(view.liability.activeCards)} كارت</p>
          </div>
          <div className="rounded-xl border border-border p-4">
            <p className="text-sm text-muted-foreground">اتباع كروت بقيمة</p>
            <p className="text-2xl font-bold text-foreground">{fmt(view.liability.soldTotal)} جنيه</p>
            <p className="text-xs text-muted-foreground">منهم {fmt(view.liability.usedValue)} جنيه زيارات اتستخدمت</p>
          </div>
          <div className="rounded-xl border border-border p-4">
            <p className="text-sm text-muted-foreground">كروت بتخلص في أسبوعين</p>
            <p className="text-2xl font-bold text-foreground">{fmt(view.liability.endingSoon)}</p>
          </div>
        </div>
      )}

      {form && view && (
        <div className="rounded-xl border border-border p-4 space-y-4" data-testid="pass-form">
          <div className="grid gap-3 sm:grid-cols-2">
            <div><Label>اسم الكارت</Label><Input value={form.nameAr} onChange={(e) => setForm({ ...form, nameAr: e.target.value })} /></div>
            <div><Label>خدمة الكارت في الكاشير (بسعر الكارت)</Label>
              <select className={select} value={form.saleProId}
                onChange={(e) => setForm({ ...form, saleProId: e.target.value === '' ? '' : Number(e.target.value) })}>
                <option value="">اختار الخدمة اللي الكاشير هيبيعها</option>
                {view.services.map((s) => <option key={s.id} value={s.id}>{s.nameAr} ({fmt(s.price)} جنيه)</option>)}
              </select>
            </div>
            <div><Label>صالح كام يوم من يوم الشراء</Label><Input type="number" min={1} max={730} value={form.validityDays}
              onChange={(e) => setForm({ ...form, validityDays: Number(e.target.value) || 0 })} /></div>
            <div><Label>الفرع</Label>
              <select className={select} value={form.branchId}
                onChange={(e) => setForm({ ...form, branchId: e.target.value === '' ? '' : Number(e.target.value) })}>
                <option value="">كل الفروع</option>
                {view.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
          </div>
          <div className="space-y-2">
            <Label>جوه الكارت</Label>
            {form.items.map((it, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2">
                <select className={select + ' sm:w-72'} value={it.proId}
                  onChange={(e) => setForm({ ...form, items: form.items.map((x, j) => j === i ? { ...x, proId: e.target.value === '' ? '' : Number(e.target.value) } : x) })}>
                  <option value="">اختار خدمة</option>
                  {view.services.map((s) => <option key={s.id} value={s.id}>{s.nameAr} ({fmt(s.price)} جنيه)</option>)}
                </select>
                <Input className="w-20" type="number" min={1} max={50} value={it.qty} aria-label="العدد"
                  onChange={(e) => setForm({ ...form, items: form.items.map((x, j) => j === i ? { ...x, qty: Number(e.target.value) || 1 } : x) })} />
                <label className="flex items-center gap-1 text-sm text-foreground">
                  <input type="checkbox" checked={it.isBonus}
                    onChange={(e) => setForm({ ...form, items: form.items.map((x, j) => j === i ? { ...x, isBonus: e.target.checked } : x) })} />
                  هدية
                </label>
                <Button variant="outline" size="sm" aria-label="شيل الخدمة" onClick={() => setForm({ ...form, items: form.items.filter((_, j) => j !== i) })}>
                  <Trash2 className="w-4 h-4" />
                </Button>
              </div>
            ))}
            {form.items.length < 10 && (
              <Button variant="outline" size="sm" onClick={() => setForm({ ...form, items: [...form.items, { proId: '', qty: 1, isBonus: false }] })}>
                <Plus className="w-4 h-4 ml-1" /> ضيف خدمة
              </Button>
            )}
          </div>
          {form.saleProId !== '' && value > 0 && (
            <p className="text-sm text-foreground" data-testid="pass-preview">
              العميل يدفع {fmt(price)} جنيه وياخد خدمات بقيمة {fmt(value)} جنيه
              {value > price ? `، يعني وفّر ${fmt(value - price)} جنيه` : ''}.
              {price < mainValue ? ` السعر أقل من الخدمات الأساسية (${fmt(mainValue)} جنيه)، فده خصم مش بس هدية.` : ''}
            </p>
          )}
          <p className="text-xs text-muted-foreground">الكارت بيتعمل متوقف. شغّله لما تحب الكاشير يبدأ يبيعه. الكوينز بتتحسب على فاتورة الشراء، وتارجت الحلاق يوم استخدام كل زيارة.</p>
          <div className="flex gap-2">
            <Button onClick={save} disabled={saving} data-testid="pass-save">{saving ? 'بيتحفظ...' : 'احفظ'}</Button>
            <Button variant="outline" onClick={() => setForm(null)}>إلغاء</Button>
          </div>
        </div>
      )}

      {view && view.products.length === 0 && !form && (
        <p className="text-muted-foreground" data-testid="pass-empty">مفيش كروت لسه. اعمل خدمة في الكاتالوج باسم الكارت وسعره، وبعدين «كارت جديد».</p>
      )}

      {view?.products.map((p) => (
        <div key={p.passProductId} className="rounded-xl border border-border p-4 space-y-2" data-testid="pass-card">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 space-y-1">
              <p className="font-bold text-foreground">{p.nameAr} <span className="text-xs text-muted-foreground">({statusAr[p.status]} · {branchName(p.branchId)})</span></p>
              <p className="text-sm text-foreground">
                {p.items.map((i) => `${fmt(i.qty)} ${i.name}${i.isBonus ? ' هدية' : ''}`).join(' + ')}
              </p>
              <p className="text-xs text-muted-foreground">
                بيتباع بـ {fmt(p.salePrice)} جنيه ({p.saleProName}) · قيمته {fmt(p.valueTotal)} جنيه · صالح {fmt(p.validityDays)} يوم · اتباع {fmt(p.soldCount)} مرة
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap gap-2">
              {p.status !== 'ACTIVE' && <Button size="sm" disabled={saving} onClick={() => setStatus(p, 'ACTIVE')}>شغّل البيع</Button>}
              {p.status === 'ACTIVE' && <Button variant="outline" size="sm" disabled={saving} onClick={() => setStatus(p, 'PAUSED')}>وقّف البيع</Button>}
              {p.status === 'PAUSED' && p.soldCount === 0 && <Button variant="outline" size="sm" disabled={saving} onClick={() => setStatus(p, 'ARCHIVED')}>شيله</Button>}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
