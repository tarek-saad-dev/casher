'use client';

import { useState } from 'react';
import { ImageOff, Plus, Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CATEGORY_AR, fmtEgp, fmtQty, LISTING_STATUS_AR } from './labels';
import ListingEditor from './ListingEditor';
import type { AdminView, RetailProduct } from './types';

const STATUS_TONE: Record<string, string> = {
  PUBLISHED: 'bg-success/15 border-success/40', DRAFT: 'bg-warning/15 border-warning/50', HIDDEN: 'bg-muted border-border', ARCHIVED: 'bg-muted border-border',
};

export default function ProductsTab({ view, onChanged }: { view: AdminView; onChanged: () => Promise<void> }) {
  const [editing, setEditing] = useState<{ id: number | null; seed: RetailProduct | null } | null>(null);
  const [query, setQuery] = useState('');
  const byListing = new Map<number, RetailProduct[]>();
  for (const p of view.retailProducts) if (p.listedIn != null) byListing.set(p.listedIn, [...(byListing.get(p.listedIn) ?? []), p]);
  const totalAvail = (ps: RetailProduct[]) => ps.reduce((s, p) => s + p.branches.reduce((x, b) => x + b.available, 0), 0);
  const q = query.trim().toLowerCase();
  const unlisted = view.retailProducts.filter((p) => p.active && p.listedIn == null && (!q || p.name.toLowerCase().includes(q) || (p.brand ?? '').toLowerCase().includes(q)));

  if (editing) {
    return <ListingEditor view={view} id={editing.id} seed={editing.seed} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await onChanged(); }} />;
  }
  return (
    <div className="space-y-6 text-foreground">
      <section className="space-y-3">
        <h2 className="text-lg font-bold">في المتجر ({fmtQty(view.listings.length)})</h2>
        {view.listings.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border p-6 text-center">لسه مفيش منتج في المتجر. اختار منتج من اللي تحت واضغط «اعرضه».</p>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {view.listings.map((l) => {
              const pros = byListing.get(l.id) ?? [];
              return (
                <div key={l.id} className="flex items-center gap-3 rounded-xl border border-border bg-card p-3">
                  <Thumb url={pros.find((p) => p.imageUrl)?.imageUrl ?? null} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">{l.titleAr}</p>
                    <p className="text-xs text-foreground/80">{[l.brand, CATEGORY_AR[l.categoryKey]].filter(Boolean).join(' · ')} · {fmtQty(l.sizes)} حجم · متاح {fmtQty(totalAvail(pros))}</p>
                    {l.media === 0 && <p className="text-xs font-semibold text-destructive">مفيش صورة</p>}
                  </div>
                  <span className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${STATUS_TONE[l.status] ?? ''}`}>{LISTING_STATUS_AR[l.status] ?? l.status}</span>
                  <Button size="sm" variant="outline" onClick={() => setEditing({ id: l.id, seed: null })}><Pencil className="h-4 w-4" /> تعديل</Button>
                </div>
              );
            })}
          </div>
        )}
      </section>
      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-lg font-bold">منتجات الكاشير اللي مش في المتجر ({fmtQty(unlisted.length)})</h2>
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="دوّر على منتج" className="ms-auto max-w-xs text-foreground placeholder:text-foreground/60" />
        </div>
        <div className="grid gap-2 md:grid-cols-2">
          {unlisted.map((p) => (
            <div key={p.proId} className="flex items-center gap-3 rounded-xl border border-border bg-card p-3">
              <Thumb url={p.imageUrl} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">{p.name}</p>
                <p className="text-xs text-foreground/80">
                  {p.price > 0 ? fmtEgp(p.price) : 'مالوش سعر'} · {view.branches.map((b) => `${b.name} ${fmtQty(p.branches.find((x) => x.branchId === b.id)?.available ?? 0)}`).join(' · ')}
                </p>
              </div>
              <Button size="sm" onClick={() => setEditing({ id: null, seed: p })}><Plus className="h-4 w-4" /> اعرضه</Button>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

function Thumb({ url }: { url: string | null }) {
  return url ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={url} alt="" className="h-14 w-14 shrink-0 rounded-lg border border-border object-cover" />
  ) : (
    <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg border border-border bg-muted"><ImageOff className="h-5 w-5 text-foreground/60" /></div>
  );
}
