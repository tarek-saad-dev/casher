'use client';

import { useEffect, useMemo, useState } from 'react';
import { Gift, Plus, Trash2, Loader2, AlertCircle } from 'lucide-react';
import PageHeader from '@/components/cut-club/PageHeader';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { chancesOf, MAX_BOX_PRIZES } from '@/lib/cut-club/mysteryBox';

type Kind = 'FREE_SERVICE' | 'DISCOUNT_PERCENT' | null;
type Prize = { rewardId: number; rewardItemId: number; nameAr: string; kind: Kind; discountPercent: number | null;
  weight: number; chancePercent: number; stockQuantity: number; drawable: boolean; openings: number };
type Box = { id: number; nameAr: string; nameEn: string; descriptionAr: string; priceCoins: number; stockQuantity: number;
  isActive: boolean; expiresAfterDays: number | null; openings: number; prizes: Prize[] };
type Eligible = { itemId: number; nameAr: string; kind: 'FREE_SERVICE' | 'DISCOUNT_PERCENT'; discountPercent: number | null;
  priceCoins: number; priceGems: number; stockQuantity: number };
type Opening = { boxId: number; boxNameAr: string; prizeItemId: number; prizeNameAr: string; coinsCharged: number;
  voucherStatus: string; openedAtUtc: string };
type View = { ok: boolean; enabled: boolean; adminEnabled: boolean; schemaReady: boolean; boxes: Box[]; eligiblePrizes: Eligible[]; openings: Opening[]; error?: string };

type FormPrize = { rewardItemId: number; weight: number };
type Form = { id?: number; nameAr: string; nameEn: string; descriptionAr: string; priceCoins: number; stockQuantity: number;
  expiresAfterDays: number | null; isActive: boolean; prizes: FormPrize[] };

const emptyForm = (): Form => ({ nameAr: 'صندوق المفاجأة', nameEn: 'Mystery box', descriptionAr: 'افتح الصندوق بالكوينز وكل مرة بتكسب حاجة',
  priceCoins: 60, stockQuantity: 50, expiresAfterDays: 30, isActive: false, prizes: [] });
const statusAr: Record<string, string> = { ACTIVE: 'لسه ما اتستخدمش', USED: 'اتستخدم', EXPIRED: 'انتهى', CANCELLED: 'اتلغى' };
const fmt = (n: number) => new Intl.NumberFormat('ar-EG-u-nu-latn').format(n);

export default function MysteryBoxAdminPage() {
  const [view, setView] = useState<View | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [form, setForm] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true); setError('');
    try {
      const res = await fetch('/api/admin/cut-club/mystery-box', { cache: 'no-store' });
      const data: View = await res.json();
      if (data.ok) setView(data); else setError(data.error || 'مقدرناش نقرا صناديق المفاجأة');
    } catch { setError('مشكلة في الاتصال'); } finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);

  const eligibleById = useMemo(() => new Map((view?.eligiblePrizes ?? []).map(e => [e.itemId, e])), [view]);
  // The chance shown while editing counts only prizes with stock, the same set the draw uses.
  const formChances = useMemo(() => form ? chancesOf(form.prizes.map(p => ({
    weight: (eligibleById.get(p.rewardItemId)?.stockQuantity ?? 0) > 0 ? p.weight : 0 }))) : [], [form, eligibleById]);

  const edit = (b: Box) => setForm({ id: b.id, nameAr: b.nameAr, nameEn: b.nameEn, descriptionAr: b.descriptionAr,
    priceCoins: b.priceCoins, stockQuantity: b.stockQuantity, expiresAfterDays: b.expiresAfterDays, isActive: b.isActive,
    prizes: b.prizes.filter(p => eligibleById.has(p.rewardItemId)).map(p => ({ rewardItemId: p.rewardItemId, weight: p.weight })) });

  const save = async () => {
    if (!form) return;
    setSaving(true); setError('');
    try {
      const { id, ...body } = form;
      const res = await fetch(id ? `/api/admin/cut-club/mystery-box/${id}` : '/api/admin/cut-club/mystery-box', {
        method: id ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await res.json();
      if (data.ok) { setForm(null); await load(); } else setError(data.error || 'مقدرناش نحفظ الصندوق');
    } catch { setError('مشكلة في الاتصال'); } finally { setSaving(false); }
  };

  const unused = (view?.eligiblePrizes ?? []).filter(e => !form?.prizes.some(p => p.rewardItemId === e.itemId));
  // The admin sets up boxes and prizes before customers can see them; customers see boxes only with the switch on.
  const canWrite = view?.adminEnabled === true && view.schemaReady;

  return (
    <div className="space-y-6" dir="rtl">
      <PageHeader icon={Gift} title="صندوق المفاجأة" description="الصندوق بيتفتح بالكوينز بس، وكل فتحة بتكسب جايزة من الجوايز اللي هنا"
        gradient="from-brand-soft to-primary-soft"
        actions={canWrite && !form ? (
          <Button onClick={() => setForm(emptyForm())} data-testid="box-new"><Plus className="w-4 h-4 ml-1" /> صندوق جديد</Button>
        ) : undefined} />

      {error && <p className="text-danger flex items-center gap-2" role="alert"><AlertCircle className="w-4 h-4" />{error}</p>}
      {loading && <Loader2 className="w-6 h-6 animate-spin" aria-label="جاري التحميل" />}
      {view && !view.schemaReady && <p className="text-warning" data-testid="box-schema-missing">جدول جوايز الصندوق لسه مش متركّب على قاعدة البيانات.</p>}
      {view && view.schemaReady && !view.enabled && (
        <p className="text-muted-foreground" data-testid="box-switch-off">صندوق المفاجأة لسه مش ظاهر للعملاء. تقدر تجهّز الصناديق والجوايز من هنا، وبيظهر لما يتشغّل.</p>
      )}
      {view && view.schemaReady && view.enabled && (
        <p className="text-success" data-testid="box-switch-on">صندوق المفاجأة ظاهر للعملاء. الصندوق المخفي من هنا مبيظهرش.</p>
      )}

      {form && (
        <div className="rounded-xl border border-border p-4 space-y-4" data-testid="box-form">
          <div className="grid gap-3 sm:grid-cols-2">
            <div><Label>اسم الصندوق</Label><Input value={form.nameAr} onChange={e => setForm({ ...form, nameAr: e.target.value })} /></div>
            <div><Label>الاسم بالإنجليزي</Label><Input value={form.nameEn} onChange={e => setForm({ ...form, nameEn: e.target.value })} /></div>
            <div className="sm:col-span-2"><Label>الوصف</Label><Input value={form.descriptionAr} onChange={e => setForm({ ...form, descriptionAr: e.target.value })} /></div>
            <div><Label>السعر (كوينز)</Label><Input type="number" min={1} value={form.priceCoins} data-testid="box-price"
              onChange={e => setForm({ ...form, priceCoins: Number(e.target.value) })} /></div>
            <div><Label>عدد الصناديق المتاحة</Label><Input type="number" min={0} value={form.stockQuantity}
              onChange={e => setForm({ ...form, stockQuantity: Number(e.target.value) })} /></div>
            <div><Label>صلاحية الجايزة بالأيام (لو الجايزة نفسها ملهاش)</Label><Input type="number" min={1} value={form.expiresAfterDays ?? ''}
              onChange={e => setForm({ ...form, expiresAfterDays: e.target.value === '' ? null : Number(e.target.value) })} /></div>
            <div className="flex items-center gap-2 pt-6"><Switch checked={form.isActive} onCheckedChange={v => setForm({ ...form, isActive: v })} />
              <span>{form.isActive ? 'ظاهر للعملاء' : 'مخفي'}</span></div>
          </div>

          <div className="space-y-2">
            <p className="font-semibold">الجوايز ({form.prizes.length} من {MAX_BOX_PRIZES})</p>
            <p className="text-xs text-muted-foreground">الوزن رقم صحيح، والفرصة = وزن الجايزة على مجموع أوزان الجوايز اللي ليها عدد. الجايزة اللي خلص عددها مبتطلعش لحد ما تزوّد عددها من <a className="underline" href="/admin/cut-club/store">المتجر</a>.</p>
            {form.prizes.map((p, i) => {
              const e = eligibleById.get(p.rewardItemId);
              return (
                <div key={p.rewardItemId} className="flex items-center gap-2" data-testid="box-form-prize">
                  <span className="flex-1">{e?.nameAr ?? `مكافأة ${p.rewardItemId}`} <span className="text-xs text-muted-foreground">(فاضل {fmt(e?.stockQuantity ?? 0)})</span></span>
                  <Input type="number" min={1} className="w-24" value={p.weight} aria-label="الوزن"
                    onChange={ev => setForm({ ...form, prizes: form.prizes.map((x, j) => j === i ? { ...x, weight: Number(ev.target.value) } : x) })} />
                  <span className="w-16 text-left" data-testid="box-form-chance">{formChances[i] ?? 0}%</span>
                  <Button variant="ghost" size="icon" aria-label="شيل الجايزة"
                    onClick={() => setForm({ ...form, prizes: form.prizes.filter((_, j) => j !== i) })}><Trash2 className="w-4 h-4" /></Button>
                </div>
              );
            })}
            {unused.length > 0 && form.prizes.length < MAX_BOX_PRIZES && (
              <select className="w-full rounded-md border border-border bg-transparent p-2" value="" data-testid="box-add-prize"
                onChange={e => { const id = Number(e.target.value); if (id) setForm({ ...form, prizes: [...form.prizes, { rewardItemId: id, weight: 10 }] }); }}>
                <option value="">+ ضيف جايزة</option>
                {unused.map(e => <option key={e.itemId} value={e.itemId}>{e.nameAr} (فاضل {e.stockQuantity})</option>)}
              </select>
            )}
            {(view?.eligiblePrizes.length ?? 0) === 0 && (
              <p className="text-xs text-warning">مفيش مكافآت تنفع جايزة لسه. اعمل مكافأة (خدمة مجانية أو خصم على خدمة) بعدد محدد من المتجر، وممكن تسيب سعرها صفر لو هي جايزة صندوق بس.</p>
            )}
          </div>
          <div className="flex gap-2">
            <Button onClick={save} disabled={saving} data-testid="box-save">{saving ? 'بيتحفظ...' : 'احفظ'}</Button>
            <Button variant="outline" onClick={() => setForm(null)}>إلغاء</Button>
          </div>
        </div>
      )}

      {view?.boxes.map(b => (
        <div key={b.id} className="rounded-xl border border-border p-4 space-y-3" data-testid="box-card">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="font-bold">{b.nameAr} {!b.isActive && <span className="text-xs text-muted-foreground">(مخفي)</span>}</p>
              <p className="text-sm text-muted-foreground">{fmt(b.priceCoins)} كوينز · فاضل {fmt(b.stockQuantity)} صندوق · اتفتح {fmt(b.openings)} مرة</p>
            </div>
            {canWrite && !form && <Button variant="outline" onClick={() => edit(b)}>تعديل</Button>}
          </div>
          <table className="w-full text-sm">
            <thead><tr className="text-muted-foreground"><th className="text-right">الجايزة</th><th>الوزن</th><th>الفرصة دلوقتي</th><th>فاضل</th><th>طلعت</th></tr></thead>
            <tbody>
              {b.prizes.map(p => (
                <tr key={p.rewardId} data-testid="box-prize-row">
                  <td>{p.nameAr}{!p.drawable && <span className="text-xs text-warning"> (مش بتطلع دلوقتي)</span>}</td>
                  <td className="text-center">{p.weight}</td><td className="text-center">{p.chancePercent}%</td>
                  <td className="text-center">{fmt(p.stockQuantity)}</td><td className="text-center">{fmt(p.openings)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {b.prizes.every(p => !p.drawable) && <p className="text-xs text-warning">الصندوق ده مش هيظهر للعملاء لحد ما يبقى فيه جايزة ليها عدد.</p>}
        </div>
      ))}

      {view && view.openings.length > 0 && (
        <div className="rounded-xl border border-border p-4" data-testid="box-openings">
          <p className="font-semibold mb-2">آخر الفتحات</p>
          <table className="w-full text-sm">
            <thead><tr className="text-muted-foreground"><th className="text-right">الوقت</th><th className="text-right">الصندوق</th><th className="text-right">الجايزة</th><th>الكوينز</th><th>الكوبون</th></tr></thead>
            <tbody>
              {view.openings.map((o, i) => (
                <tr key={i}>
                  <td>{new Date(o.openedAtUtc).toLocaleString('ar-EG-u-nu-latn', { timeZone: 'Africa/Cairo' })}</td>
                  <td>{o.boxNameAr}</td><td>{o.prizeNameAr}</td><td className="text-center">{fmt(o.coinsCharged)}</td>
                  <td className="text-center">{statusAr[o.voucherStatus] ?? o.voucherStatus}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
