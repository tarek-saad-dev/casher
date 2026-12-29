'use client';

import { useEffect, useState } from 'react';
import { Loader2, Plus, X } from 'lucide-react';
import type { AdminView } from './types';

type Pick = { productId: number; noteAr: string | null };
type Barber = { empId: number; name: string; picks: Pick[] };

/**
 * «ترشيحات الحلاقين»: each barber's recommended store products with a short note. Published pages
 * show on the store under the barber's name; a draft or hidden page stays saved but is not shown.
 */
export default function PicksTab({ view }: { view: AdminView }) {
  const [data, setData] = useState<{ ready: boolean; barbers: Barber[] } | null>(null);
  const [empId, setEmpId] = useState<number | null>(null);
  const [draft, setDraft] = useState<Pick[]>([]);
  const [msg, setMsg] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const d = await (await fetch('/api/admin/commerce/barber-picks', { cache: 'no-store' })).json();
        if (live && d.ok) setData({ ready: Boolean(d.ready), barbers: d.barbers });
        else if (live) setMsg(d.error || 'مقدرناش نقرا الترشيحات');
      } catch { if (live) setMsg('مشكلة في الاتصال'); }
    })();
    return () => { live = false; };
  }, []);

  if (!data) return msg ? <p className="text-sm text-foreground">{msg}</p> : <Loader2 className="mx-auto h-6 w-6 animate-spin text-foreground" />;
  if (!data.ready) return <p className="rounded-lg border border-warning/50 bg-warning/15 p-3 text-sm text-foreground">الترشيحات لسه بتتجهز في قاعدة البيانات.</p>;
  const title = (id: number) => view.listings.find((l) => l.id === id)?.titleAr ?? `منتج ${id}`;
  const statusOf = (id: number) => view.listings.find((l) => l.id === id)?.status;
  const pickBarber = (b: Barber) => { setEmpId(b.empId); setDraft(b.picks); setMsg(''); };
  const save = async () => {
    if (empId == null) return;
    setSaving(true); setMsg('');
    try {
      const res = await fetch('/api/admin/commerce/barber-picks', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ empId, picks: draft }) });
      const d = await res.json();
      if (d.ok) {
        setData((s) => (s ? { ...s, barbers: s.barbers.map((b) => (b.empId === empId ? { ...b, picks: draft } : b)) } : s));
        setMsg('اتحفظت');
      } else setMsg(d.error || 'مقدرناش نحفظ');
    } catch { setMsg('مشكلة في الاتصال'); } finally { setSaving(false); }
  };
  const available = view.listings.filter((l) => !draft.some((d) => d.productId === l.id) && l.status !== 'ARCHIVED');

  return (
    <div className="grid gap-4 md:grid-cols-[220px_1fr]">
      <ul className="space-y-1">
        {data.barbers.map((b) => (
          <li key={b.empId}>
            <button type="button" onClick={() => pickBarber(b)}
              className={`flex min-h-11 w-full items-center justify-between rounded-lg border px-3 text-sm ${empId === b.empId ? 'border-primary bg-primary/10 font-bold' : 'border-border'} text-foreground`}>
              <span>{b.name}</span><span className="text-xs text-muted-foreground tabular-nums">{b.picks.length}</span>
            </button>
          </li>
        ))}
        {!data.barbers.length && <li className="text-sm text-muted-foreground">مفيش حلاقين نشطين.</li>}
      </ul>
      {empId == null ? <p className="text-sm text-muted-foreground">اختار حلاق عشان تحط ترشيحاته.</p> : (
        <div className="space-y-3">
          {draft.map((p, i) => (
            <div key={p.productId} className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-2 text-foreground">
              <span className="min-w-40 flex-1 text-sm font-medium">{title(p.productId)}{statusOf(p.productId) !== 'PUBLISHED' && <span className="text-xs text-muted-foreground"> (مش منشور)</span>}</span>
              <input value={p.noteAr ?? ''} maxLength={300} placeholder="ليه بيرشحه (اختياري)" aria-label="ملاحظة الحلاق"
                onChange={(e) => setDraft(draft.map((x, j) => (j === i ? { ...x, noteAr: e.target.value || null } : x)))}
                className="min-h-9 flex-[2] rounded-md border border-border bg-background px-2 text-sm text-foreground placeholder:text-muted-foreground" />
              <button type="button" aria-label="شيل" onClick={() => setDraft(draft.filter((_, j) => j !== i))} className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-border"><X className="h-4 w-4" /></button>
            </div>
          ))}
          {draft.length < 12 && available.length > 0 && (
            <label className="flex items-center gap-2 text-sm text-foreground">
              <Plus className="h-4 w-4" aria-hidden />
              <select className="min-h-9 flex-1 rounded-md border border-border bg-background px-2 text-sm text-foreground" value=""
                onChange={(e) => { const id = Number(e.target.value); if (id) setDraft([...draft, { productId: id, noteAr: null }]); }}>
                <option value="">ضيف منتج</option>
                {available.map((l) => <option key={l.id} value={l.id}>{l.titleAr}</option>)}
              </select>
            </label>
          )}
          <div className="flex items-center gap-3">
            <button type="button" onClick={() => void save()} disabled={saving} className="min-h-10 rounded-lg bg-primary px-4 text-sm font-bold text-primary-foreground disabled:opacity-60">حفظ الترشيحات</button>
            {msg && <span className="text-sm text-foreground">{msg}</span>}
          </div>
        </div>
      )}
    </div>
  );
}
