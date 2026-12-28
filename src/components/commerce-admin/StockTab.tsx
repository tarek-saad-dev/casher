'use client';

import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { STOCK_HOLD_BUCKETS, type StockHoldBucket } from '@/lib/commerce/model';
import { BUCKET_AR, fmtQty } from './labels';
import type { AdminView } from './types';

/** Units kept off online sale per branch: testers, salon use, damaged, expired and returns under inspection. */
export default function StockTab({ view, onChanged }: { view: AdminView; onChanged: () => Promise<void> }) {
  const [branchId, setBranchId] = useState(view.branches[0]?.id ?? view.branchIds[0]);
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState('');

  const save = async (proId: number, bucket: StockHoldBucket, raw: string, current: number) => {
    const qty = raw.trim() === '' ? 0 : Number(raw);
    if (!Number.isInteger(qty) || qty < 0) { setError('الكمية رقم صحيح من 0'); return; }
    if (qty === current) return;
    const key = `${proId}:${bucket}`;
    setSaving(key); setError('');
    try {
      const res = await fetch('/api/admin/commerce/stock-holds', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ branchId, proId, bucket, qty }),
      });
      const data = await res.json();
      if (data.ok) await onChanged(); else setError(data.error || 'مقدرناش نحفظ');
    } catch { setError('مشكلة في الاتصال'); } finally { setSaving(null); }
  };

  const q = query.trim().toLowerCase();
  const rows = view.retailProducts.filter((p) => p.active && (!q || p.name.toLowerCase().includes(q) || (p.brand ?? '').toLowerCase().includes(q)));
  return (
    <div className="space-y-4">
      <p className="text-sm text-foreground">
        اكتب هنا القطع اللي في الرف بس مش للبيع أونلاين. ده مبيغيّرش عدد المخزون في الكاشير، بيقلّل المتاح للمتجر بس.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {view.branches.map((b) => (
          <button key={b.id} onClick={() => setBranchId(b.id)}
            className={`rounded-full border px-3 py-1.5 text-sm font-medium ${branchId === b.id ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-background text-foreground hover:bg-muted'}`}>{b.name}</button>
        ))}
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="دوّر على منتج" className="ms-auto max-w-xs text-foreground placeholder:text-foreground/60" />
      </div>
      {error && <p className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-foreground">{error}</p>}
      <div className="overflow-x-auto rounded-xl border border-border">
        <table className="w-full min-w-[760px] text-sm text-foreground">
          <thead className="bg-muted text-start">
            <tr>
              <th className="p-3 text-start font-bold">المنتج</th>
              <th className="p-3 font-bold">في الرف</th>
              {STOCK_HOLD_BUCKETS.map((b) => <th key={b} className="p-3 font-bold">{BUCKET_AR[b]}</th>)}
              <th className="p-3 font-bold">متاح أونلاين</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => {
              const s = p.branches.find((x) => x.branchId === branchId);
              return (
                <tr key={p.proId} className="border-t border-border">
                  <td className="p-3"><p className="font-semibold">{p.name}</p>{p.brand && <p className="text-xs text-foreground/75">{p.brand}</p>}</td>
                  <td className={`p-3 text-center tabular-nums ${s && s.onHand < 0 ? 'font-bold text-destructive' : ''}`}>{fmtQty(s?.onHand ?? 0)}</td>
                  {STOCK_HOLD_BUCKETS.map((b) => {
                    const cur = Number(s?.holds?.[b] ?? 0);
                    return (
                      <td key={b} className="p-2 text-center">
                        {saving === `${p.proId}:${b}` ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : (
                          <Input key={`${branchId}:${cur}`} defaultValue={cur ? String(cur) : ''} inputMode="numeric" aria-label={`${BUCKET_AR[b]} ${p.name}`}
                            className="mx-auto h-9 w-16 text-center tabular-nums text-foreground placeholder:text-foreground/50" placeholder="0"
                            onBlur={(e) => save(p.proId, b, e.currentTarget.value, cur)}
                            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
                        )}
                      </td>
                    );
                  })}
                  <td className="p-3 text-center font-bold tabular-nums">{fmtQty(s?.available ?? 0)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
