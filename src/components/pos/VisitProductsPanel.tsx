'use client';

import { useEffect, useState } from 'react';
import { Sparkles, Check } from 'lucide-react';
import type { CatalogProduct } from '@/components/pos/luxury/ProductCatalog';

type Trial = { trialId: number; productId: number; titleAr: string; requestedAt: string };

/**
 * CUT STORE «آخر زيارة» at the cashier (owner 2026-12-29): pick the store products the barber used on
 * this customer and an optional tip. Saved with the invoice; the customer then sees them in CUT CLUB
 * with a buy button. Using a product here never touches stock. Also lists the products the customer
 * asked to try at this visit, with one tap to mark each tried. Shows nothing without a customer.
 */
export default function VisitProductsPanel(props: {
  clientId: number;
  products: CatalogProduct[];
  chosen: number[];
  tip: string;
  onChange: (chosen: number[], tip: string) => void;
  refreshKey?: number;
}) {
  const { clientId, products, chosen, tip, onChange, refreshKey } = props;
  const [open, setOpen] = useState(false);
  const [trials, setTrials] = useState<{ forClient: number; list: Trial[] } | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/pos/trial-requests?clientId=' + clientId, { cache: 'no-store', signal: controller.signal })
      .then((r) => r.json())
      .then((d: { ok?: boolean; trials?: Trial[] }) => { if (d?.ok && Array.isArray(d.trials)) setTrials({ forClient: clientId, list: d.trials }); })
      .catch(() => undefined);
    return () => controller.abort();
  }, [clientId, refreshKey]);

  const openTrials = trials?.forClient === clientId ? trials.list : [];
  const markTried = async (t: Trial) => {
    setBusy(t.trialId);
    try {
      const r = await fetch(`/api/pos/trial-requests/${t.trialId}/tried`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId }) });
      if (r.ok) setTrials((s) => (s ? { ...s, list: s.list.filter((x) => x.trialId !== t.trialId) } : s));
    } finally { setBusy(null); }
  };
  const toggle = (id: number) => onChange(chosen.includes(id) ? chosen.filter((x) => x !== id) : chosen.length >= 8 ? chosen : [...chosen, id], tip);
  const name = (p: CatalogProduct) => (p.ProNameAr || p.ProName || '').trim();

  if (!products.length && !openTrials.length) return null;
  return (
    <div className="mt-2 rounded-lg border border-primary/30 bg-primary/10 p-3 text-foreground" data-testid="visit-products-panel">
      {openTrials.length > 0 && (
        <div className="mb-2 space-y-1.5" data-testid="trial-requests">
          <p className="text-sm font-bold">عايز يجرّب في الزيارة دي</p>
          {openTrials.map((t) => (
            <div key={t.trialId} className="flex items-center justify-between gap-2 text-sm">
              <span>{t.titleAr}</span>
              <button type="button" disabled={busy === t.trialId} onClick={() => void markTried(t)}
                className="inline-flex min-h-9 items-center gap-1 rounded-md border border-primary/40 px-2.5 text-xs font-bold disabled:opacity-60">
                <Check className="h-3.5 w-3.5" aria-hidden />جرّبه
              </button>
            </div>
          ))}
        </div>
      )}
      {products.length > 0 && (
        <>
          <button type="button" onClick={() => setOpen((v) => !v)} className="flex min-h-11 w-full items-center justify-between gap-2 text-sm font-bold">
            <span className="flex items-center gap-1"><Sparkles className="h-4 w-4" aria-hidden />منتجات استخدمها الحلاق (اختياري)</span>
            {chosen.length > 0 && <span className="rounded-md bg-primary/20 px-2 py-0.5 text-xs tabular-nums">{chosen.length}</span>}
          </button>
          {open && (
            <div className="mt-2 space-y-2">
              <div className="flex flex-wrap gap-1.5">
                {products.map((p) => {
                  const on = chosen.includes(p.ProID);
                  return (
                    <button key={p.ProID} type="button" onClick={() => toggle(p.ProID)} aria-pressed={on}
                      className={`min-h-9 rounded-full border px-3 text-xs font-medium ${on ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-background text-foreground'}`}>
                      {name(p)}
                    </button>
                  );
                })}
              </div>
              <label className="block text-xs font-medium text-muted-foreground" htmlFor="visit-tip">نصيحة الحلاق للعميل (اختياري)</label>
              <textarea id="visit-tip" value={tip} maxLength={400} rows={2} onChange={(e) => onChange(chosen, e.target.value)}
                placeholder="مثلًا: حط كمية صغيرة على شعر ناشف"
                className="w-full rounded-md border border-border bg-background p-2 text-sm text-foreground placeholder:text-muted-foreground" />
              <p className="text-xs text-muted-foreground">بيظهروا للعميل في CUT CLUB بعد ما تحفظ الفاتورة، ومش بيخصموا من المخزون.</p>
            </div>
          )}
        </>
      )}
    </div>
  );
}
