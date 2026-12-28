'use client';

import { useEffect, useState } from 'react';
import { ArrowRight, Loader2, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { CATEGORY_KEYS } from '@/lib/commerce/model';
import { CATEGORY_AR, FINISH_AR, fmtEgp, fmtQty, LISTING_STATUS_AR } from './labels';
import type { AdminView, RetailProduct } from './types';

type Size = { proId: number; sizeLabelAr: string; sizeMl: string; compareAtPrice: string; isDefault: boolean; maxPerOrder: string };
type Form = {
  slug: string; titleAr: string; titleEn: string; subtitleAr: string; brand: string; categoryKey: string; descriptionAr: string; howToUseAr: string;
  holdLevel: string; shineLevel: string; washEase: string; finishKey: string; hairTypes: string; suitsAr: string; notForAr: string;
  sortOrder: string; status: string; sizes: Size[]; media: string[];
};

export const slugFrom = (s: string, fallback: string) => {
  const v = s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  return v.length >= 2 ? v : fallback;
};
const blankSize = (p: RetailProduct, isDefault: boolean): Size => ({ proId: p.proId, sizeLabelAr: '', sizeMl: '', compareAtPrice: '', isDefault, maxPerOrder: '5' });
const s = (v: unknown) => (v == null ? '' : String(v));

function seedForm(p: RetailProduct): Form {
  return {
    slug: slugFrom(p.name, `product-${p.proId}`), titleAr: p.name, titleEn: /[a-z]/i.test(p.name) ? p.name : '', subtitleAr: '', brand: p.brand ?? '',
    categoryKey: 'styling', descriptionAr: '', howToUseAr: '', holdLevel: '', shineLevel: '', washEase: '', finishKey: '', hairTypes: '',
    suitsAr: '', notForAr: '', sortOrder: '0', status: 'DRAFT', sizes: [blankSize(p, true)], media: p.imageUrl?.startsWith('https://') ? [p.imageUrl] : [],
  };
}

export default function ListingEditor({ view, id, seed, onClose, onSaved }: {
  view: AdminView; id: number | null; seed: RetailProduct | null; onClose: () => void; onSaved: () => Promise<void>;
}) {
  const [form, setForm] = useState<Form | null>(seed ? seedForm(seed) : null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const pros = new Map(view.retailProducts.map((p) => [p.proId, p]));

  useEffect(() => {
    if (id == null) return;
    (async () => {
      try {
        const res = await fetch(`/api/admin/commerce/products/${id}`, { cache: 'no-store' });
        const d = await res.json();
        if (!d.ok) { setError(d.error || 'مقدرناش نقرا المنتج'); return; }
        const l = d.listing;
        setForm({
          slug: s(l.Slug), titleAr: s(l.TitleAr), titleEn: s(l.TitleEn), subtitleAr: s(l.SubtitleAr), brand: s(l.Brand), categoryKey: s(l.CategoryKey) || 'styling',
          descriptionAr: s(l.DescriptionAr), howToUseAr: s(l.HowToUseAr), holdLevel: s(l.HoldLevel), shineLevel: s(l.ShineLevel), washEase: s(l.WashEase),
          finishKey: s(l.FinishKey), hairTypes: s(l.HairTypes), suitsAr: s(l.SuitsAr), notForAr: s(l.NotForAr), sortOrder: s(l.SortOrder) || '0', status: s(l.Status),
          sizes: (d.variants as Array<Record<string, unknown>>).filter((v) => v.IsSellableOnline).map((v) => ({
            proId: Number(v.ProID), sizeLabelAr: s(v.SizeLabelAr), sizeMl: s(v.SizeMl), compareAtPrice: s(v.CompareAtPrice), isDefault: Boolean(v.IsDefault), maxPerOrder: s(v.MaxPerOrder) || '5',
          })),
          media: (d.media as Array<Record<string, unknown>>).map((m) => s(m.Url)),
        });
      } catch { setError('مشكلة في الاتصال'); }
    })();
  }, [id]);

  if (!form) return <div className="p-8 text-center">{error ? <p className="text-foreground">{error}</p> : <Loader2 className="mx-auto h-6 w-6 animate-spin text-foreground" />}</div>;
  const set = (patch: Partial<Form>) => setForm({ ...form, ...patch });
  const setSize = (i: number, patch: Partial<Size>) => set({ sizes: form.sizes.map((x, j) => (j === i ? { ...x, ...patch } : patch.isDefault ? { ...x, isDefault: false } : x)) });
  const used = new Set(form.sizes.map((x) => x.proId));
  const candidates = view.retailProducts.filter((p) => p.active && !used.has(p.proId) && (p.listedIn == null || p.listedIn === id));

  const save = async () => {
    setSaving(true); setError('');
    try {
      const body = {
        ...form, sortOrder: Number(form.sortOrder) || 0,
        holdLevel: form.holdLevel === '' ? null : Number(form.holdLevel), shineLevel: form.shineLevel === '' ? null : Number(form.shineLevel),
        washEase: form.washEase === '' ? null : Number(form.washEase), finishKey: form.finishKey || null,
        variants: form.sizes.map((x, i) => ({
          proId: x.proId, sizeLabelAr: x.sizeLabelAr || null, sizeMl: x.sizeMl === '' ? null : Number(x.sizeMl),
          compareAtPrice: x.compareAtPrice === '' ? null : Number(x.compareAtPrice), isDefault: x.isDefault, isSellableOnline: true,
          maxPerOrder: Number(x.maxPerOrder) || 5, sortOrder: i,
        })),
        media: form.media.filter((u) => u.trim()).map((url) => ({ kind: 'IMAGE', url: url.trim(), altAr: form.titleAr, altEn: form.titleEn || null })),
      };
      const res = await fetch(id == null ? '/api/admin/commerce/products' : `/api/admin/commerce/products/${id}`, {
        method: id == null ? 'POST' : 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const d = await res.json();
      if (d.ok) await onSaved(); else setError(d.error || 'مقدرناش نحفظ');
    } catch { setError('مشكلة في الاتصال'); } finally { setSaving(false); }
  };

  const field = 'text-foreground placeholder:text-foreground/60';
  return (
    <div className="space-y-5 text-foreground">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={onClose}><ArrowRight className="h-4 w-4" /> رجوع</Button>
        <h2 className="text-lg font-bold">{id == null ? 'منتج جديد في المتجر' : `تعديل ${form.titleAr}`}</h2>
      </div>

      <section className="grid gap-4 rounded-xl border border-border bg-card p-4 md:grid-cols-2">
        <Text label="الاسم بالعربي" value={form.titleAr} onChange={(v) => set({ titleAr: v })} className={field} />
        <Text label="الاسم بالإنجليزي" value={form.titleEn} onChange={(v) => set({ titleEn: v })} className={field} dir="ltr" />
        <Text label="رابط الصفحة (حروف إنجليزي صغيرة وشرطة)" value={form.slug} onChange={(v) => set({ slug: v.toLowerCase() })} className={field} dir="ltr"
          hint={`cutsaloon.com/store/${form.slug}`} />
        <Text label="الماركة" value={form.brand} onChange={(v) => set({ brand: v })} className={field} />
        <Pick label="القسم" value={form.categoryKey} onChange={(v) => set({ categoryKey: v })} options={CATEGORY_KEYS.map((k) => [k, CATEGORY_AR[k]])} />
        <Pick label="الحالة" value={form.status} onChange={(v) => set({ status: v })} options={Object.entries(LISTING_STATUS_AR)} />
        <div className="md:col-span-2"><Text label="سطر قصير تحت الاسم" value={form.subtitleAr} onChange={(v) => set({ subtitleAr: v })} className={field} /></div>
        <div className="md:col-span-2"><Long label="الوصف" value={form.descriptionAr} onChange={(v) => set({ descriptionAr: v })} /></div>
        <div className="md:col-span-2"><Long label="طريقة الاستخدام" value={form.howToUseAr} onChange={(v) => set({ howToUseAr: v })} /></div>
      </section>

      <section className="grid gap-4 rounded-xl border border-border bg-card p-4 md:grid-cols-3">
        <h3 className="font-bold md:col-span-3">يناسب مين (بيظهر في البحث والفلاتر)</h3>
        <Pick label="التثبيت" value={form.holdLevel} onChange={(v) => set({ holdLevel: v })} options={levelOptions} />
        <Pick label="اللمعة" value={form.shineLevel} onChange={(v) => set({ shineLevel: v })} options={levelOptions} />
        <Pick label="سهولة الغسيل" value={form.washEase} onChange={(v) => set({ washEase: v })} options={levelOptions} />
        <Pick label="الشكل النهائي" value={form.finishKey} onChange={(v) => set({ finishKey: v })} options={[['', 'مش محدد'], ...Object.entries(FINISH_AR)]} />
        <Text label="أنواع الشعر (بفاصلة)" value={form.hairTypes} onChange={(v) => set({ hairTypes: v })} className={field} hint="مثلاً: ناعم، كيرلي، خفيف" />
        <Text label="الترتيب في المتجر" value={form.sortOrder} onChange={(v) => set({ sortOrder: v })} className={field} inputMode="numeric" />
        <div className="md:col-span-3"><Text label="يناسب" value={form.suitsAr} onChange={(v) => set({ suitsAr: v })} className={field} /></div>
        <div className="md:col-span-3"><Text label="مش مناسب لـ" value={form.notForAr} onChange={(v) => set({ notForAr: v })} className={field} /></div>
      </section>

      <section className="space-y-3 rounded-xl border border-border bg-card p-4">
        <h3 className="font-bold">الأحجام (كل حجم منتج في الكاشير بسعره ومخزونه)</h3>
        {form.sizes.map((x, i) => {
          const p = pros.get(x.proId);
          return (
            <div key={x.proId} className="grid items-end gap-3 rounded-lg border border-border p-3 md:grid-cols-[2fr_1fr_1fr_1fr_1fr_auto]">
              <div>
                <p className="font-semibold">{p?.name ?? `منتج ${x.proId}`}</p>
                <p className="text-xs text-foreground/80">سعر الكاشير {p && p.price > 0 ? fmtEgp(p.price) : 'مش متحدد'} · متاح {fmtQty(p?.branches.reduce((t, b) => t + b.available, 0) ?? 0)}</p>
                <label className="mt-1 flex items-center gap-2 text-sm"><input type="radio" checked={x.isDefault} onChange={() => setSize(i, { isDefault: true })} /> الحجم اللي يظهر الأول</label>
              </div>
              <Text label="اسم الحجم" value={x.sizeLabelAr} onChange={(v) => setSize(i, { sizeLabelAr: v })} className={field} hint="مثلاً 100 مل" />
              <Text label="مل" value={x.sizeMl} onChange={(v) => setSize(i, { sizeMl: v })} className={field} inputMode="decimal" />
              <Text label="السعر قبل الخصم" value={x.compareAtPrice} onChange={(v) => setSize(i, { compareAtPrice: v })} className={field} inputMode="decimal" />
              <Text label="أقصى عدد في الطلب" value={x.maxPerOrder} onChange={(v) => setSize(i, { maxPerOrder: v })} className={field} inputMode="numeric" />
              <Button variant="outline" size="icon" aria-label="شيل الحجم" disabled={form.sizes.length === 1}
                onClick={() => set({ sizes: form.sizes.filter((_, j) => j !== i) })}><Trash2 className="h-4 w-4" /></Button>
            </div>
          );
        })}
        {candidates.length > 0 && (
          <select className="h-10 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground md:w-auto" value=""
            onChange={(e) => { const p = pros.get(Number(e.target.value)); if (p) set({ sizes: [...form.sizes, blankSize(p, false)] }); }}>
            <option value="">+ ضيف حجم تاني من منتجات الكاشير</option>
            {candidates.map((p) => <option key={p.proId} value={p.proId}>{p.name}{p.price > 0 ? ` · ${fmtEgp(p.price)}` : ''}</option>)}
          </select>
        )}
        <p className="text-sm text-foreground/85">السعر في المتجر هو سعر الكاشير. عشان تغيّره، غيّره من صفحة المنتجات.</p>
      </section>

      <section className="space-y-3 rounded-xl border border-border bg-card p-4">
        <h3 className="font-bold">الصور (روابط https)</h3>
        {form.media.map((u, i) => (
          <div key={i} className="flex items-center gap-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {u.startsWith('https://') ? <img src={u} alt="" className="h-12 w-12 rounded border border-border object-cover" /> : <div className="h-12 w-12 rounded border border-border bg-muted" />}
            <Input value={u} dir="ltr" onChange={(e) => set({ media: form.media.map((x, j) => (j === i ? e.target.value : x)) })} className={field} />
            <Button variant="outline" size="icon" aria-label="شيل الصورة" onClick={() => set({ media: form.media.filter((_, j) => j !== i) })}><Trash2 className="h-4 w-4" /></Button>
          </div>
        ))}
        <Button variant="outline" size="sm" onClick={() => set({ media: [...form.media, ''] })}><Plus className="h-4 w-4" /> ضيف صورة</Button>
      </section>

      {error && <p className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-foreground">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button onClick={save} disabled={saving}>{saving && <Loader2 className="h-4 w-4 animate-spin" />} احفظ</Button>
        <Button variant="outline" onClick={onClose} disabled={saving}>إلغاء</Button>
        {form.status === 'PUBLISHED' && <p className="self-center text-sm">المنتج هيظهر للعملاء لما المتجر يتفتح.</p>}
      </div>
    </div>
  );
}

const levelOptions: Array<[string, string]> = [['', 'مش محدد'], ...[0, 1, 2, 3, 4, 5].map((n) => [String(n), `${n} من 5`] as [string, string])];

function Text({ label, value, onChange, className, dir, hint, inputMode }: {
  label: string; value: string; onChange: (v: string) => void; className?: string; dir?: 'ltr' | 'rtl'; hint?: string; inputMode?: 'numeric' | 'decimal';
}) {
  return (
    <div className="space-y-1">
      <Label className="font-semibold text-foreground">{label}</Label>
      <Input value={value} onChange={(e) => onChange(e.target.value)} className={className} dir={dir} inputMode={inputMode} />
      {hint && <p className="text-xs text-foreground/75" dir={dir}>{hint}</p>}
    </div>
  );
}
function Long({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="space-y-1">
      <Label className="font-semibold text-foreground">{label}</Label>
      <Textarea value={value} onChange={(e) => onChange(e.target.value)} rows={4} className="text-foreground" />
    </div>
  );
}
function Pick({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: Array<[string, string]> | readonly (readonly [string, string])[] }) {
  return (
    <div className="space-y-1">
      <Label className="font-semibold text-foreground">{label}</Label>
      <select value={value} onChange={(e) => onChange(e.target.value)} className="h-10 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground">
        {options.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select>
    </div>
  );
}
