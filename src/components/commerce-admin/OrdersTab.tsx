'use client';

import { useCallback, useEffect, useState } from 'react';
import { Loader2, RefreshCw, Phone, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import type { FulfillmentType, OrderStatus } from '@/lib/commerce/model';
import {
  ACTION_AR, FULFILLMENT_AR, nextActions, fmtEgp, fmtQty, fmtTime, ORDER_STATUS_AR, ORDER_STATUS_TONE, PAYMENT_AR, STOCK_STATE_AR,
} from './labels';

type OrderRow = {
  CommerceOrderID: number; OrderNumber: string; Status: OrderStatus; CustomerName: string; CustomerPhone: string;
  FulfillmentType: FulfillmentType; FulfillmentBranchID: number | null; PaymentMethod: string; GrandTotal: number;
  ReservedUntil: string | null; CreatedAt: string; Units: number;
};
type Detail = {
  order: OrderRow & { BookingCode: string | null; BookingDate: string | null; Subtotal: number; DiscountTotal: number; ShippingFee: number;
    CustomerNote: string | null; AddressCity: string | null; AddressArea: string | null; AddressLine: string | null; PaymentStatus: string; SaleInvID: number | null };
  lines: Array<{ CommerceOrderLineID: number; NameAr: string; SizeLabelAr: string | null; Qty: number; UnitPrice: number; LineTotal: number; StockState: string | null }>;
  events: Array<{ FromStatus: string | null; ToStatus: OrderStatus; ActorType: string; Note: string | null; CreatedAt: string }>;
};

const FILTERS: Array<{ key: string; label: string; statuses: OrderStatus[] | null }> = [
  { key: 'open', label: 'محتاجة شغل', statuses: ['PLACED', 'CONFIRMED', 'PREPARING', 'READY_FOR_PICKUP', 'SHIPPED', 'OUT_FOR_DELIVERY', 'DELIVERY_FAILED'] },
  { key: 'new', label: 'جديدة', statuses: ['PLACED'] },
  { key: 'done', label: 'خلصت', statuses: ['PICKED_UP', 'DELIVERED'] },
  { key: 'closed', label: 'ملغية ومرتجعة', statuses: ['CANCELLED', 'RETURNED'] },
  { key: 'all', label: 'الكل', statuses: null },
];
const ACTOR_AR: Record<string, string> = { CUSTOMER: 'العميل', STAFF: 'الفريق', SYSTEM: 'تلقائي' };

export default function OrdersTab({ branchName }: { branchName: (id: number | null) => string }) {
  const [filter, setFilter] = useState('open');
  const [orders, setOrders] = useState<OrderRow[] | null>(null);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState<number | null>(null);

  const [tick, setTick] = useState(0);
  const load = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await fetch('/api/admin/commerce/orders', { cache: 'no-store' });
        const data = await res.json();
        if (!live) return;
        if (data.ok) { setOrders(data.orders); setError(''); } else setError(data.error || 'مقدرناش نقرا الطلبات');
      } catch { if (live) setError('مشكلة في الاتصال'); }
    })();
    return () => { live = false; };
  }, [tick]);

  const statuses = FILTERS.find((f) => f.key === filter)?.statuses ?? null;
  const shown = (orders ?? []).filter((o) => !statuses || statuses.includes(o.Status));
  const count = (f: (typeof FILTERS)[number]) => (orders ?? []).filter((o) => !f.statuses || f.statuses.includes(o.Status)).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {FILTERS.map((f) => (
          <button key={f.key} onClick={() => setFilter(f.key)}
            className={`rounded-full border px-3 py-1.5 text-sm font-medium ${filter === f.key ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-background text-foreground hover:bg-muted'}`}>
            {f.label} <span className="tabular-nums">({fmtQty(count(f))})</span>
          </button>
        ))}
        <Button variant="outline" size="sm" onClick={load} className="ms-auto"><RefreshCw className="h-4 w-4" /> تحديث</Button>
      </div>
      {error && <p className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-foreground">{error}</p>}
      {orders == null ? <Loader2 className="mx-auto h-6 w-6 animate-spin text-foreground" /> : shown.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border p-8 text-center text-foreground">مفيش طلبات هنا.</p>
      ) : (
        <div className="grid gap-3">
          {shown.map((o) => (
            <button key={o.CommerceOrderID} onClick={() => setOpenId(o.CommerceOrderID)}
              className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border border-border bg-card p-4 text-start hover:border-primary/50">
              <span className="font-bold tabular-nums text-foreground" dir="ltr">{o.OrderNumber}</span>
              <span className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${ORDER_STATUS_TONE[o.Status]}`}>{ORDER_STATUS_AR[o.Status]}</span>
              <span className="text-foreground">{o.CustomerName}</span>
              <span className="text-sm text-foreground/80">{FULFILLMENT_AR[o.FulfillmentType]} · {branchName(o.FulfillmentBranchID)}</span>
              <span className="ms-auto whitespace-nowrap font-semibold tabular-nums text-foreground">{fmtEgp(o.GrandTotal)} · {fmtQty(o.Units)} قطعة</span>
              <span className="w-full text-xs text-foreground/70">{fmtTime(o.CreatedAt)}{o.ReservedUntil ? ` · محجوز لحد ${fmtTime(o.ReservedUntil)}` : ''}</span>
            </button>
          ))}
        </div>
      )}
      {openId != null && <OrderDrawer id={openId} branchName={branchName} onClose={() => setOpenId(null)} onChanged={load} />}
    </div>
  );
}

function OrderDrawer({ id, branchName, onClose, onChanged }: { id: number; branchName: (id: number | null) => string; onClose: () => void; onChanged: () => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  const [tick, setTick] = useState(0);
  const load = useCallback(async () => setTick((t) => t + 1), []);
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await fetch(`/api/admin/commerce/orders/${id}`, { cache: 'no-store' });
        const data = await res.json();
        if (!live) return;
        if (data.ok) { setD(data); setError(''); } else setError(data.error || 'مقدرناش نقرا الطلب');
      } catch { if (live) setError('مشكلة في الاتصال'); }
    })();
    return () => { live = false; };
  }, [id, tick]);

  const move = async (to: OrderStatus) => {
    if ((to === 'CANCELLED' || to === 'RETURNED') && !window.confirm(`${ACTION_AR[to]}؟`)) return;
    setBusy(true); setError('');
    try {
      const res = await fetch(`/api/admin/commerce/orders/${id}/status`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ to, note: note.trim() || null }),
      });
      const data = await res.json();
      if (data.ok) { setNote(''); await load(); onChanged(); } else setError(data.error || 'مقدرناش نغيّر الحالة');
    } catch { setError('مشكلة في الاتصال'); } finally { setBusy(false); }
  };

  const o = d?.order;
  const actions = o ? nextActions(o) : [];
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50" onClick={onClose}>
      <div className="h-full w-full max-w-lg overflow-y-auto bg-background p-5 shadow-xl" onClick={(e) => e.stopPropagation()} dir="rtl">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-xl font-bold text-foreground">طلب <span dir="ltr" className="tabular-nums">{o?.OrderNumber ?? ''}</span></h2>
          <button onClick={onClose} aria-label="اقفل" className="rounded-full p-2 text-foreground hover:bg-muted"><X className="h-5 w-5" /></button>
        </div>
        {error && <p className="mb-3 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-foreground">{error}</p>}
        {!o ? <Loader2 className="mx-auto h-6 w-6 animate-spin text-foreground" /> : (
          <div className="space-y-5 text-foreground">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`rounded-full border px-2.5 py-1 text-sm font-semibold ${ORDER_STATUS_TONE[o.Status]}`}>{ORDER_STATUS_AR[o.Status]}</span>
              <span className="text-sm">{FULFILLMENT_AR[o.FulfillmentType]} · {branchName(o.FulfillmentBranchID)}</span>
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              <dt className="font-semibold">العميل</dt><dd>{o.CustomerName}</dd>
              <dt className="font-semibold">الموبايل</dt>
              <dd><a href={`tel:${o.CustomerPhone}`} dir="ltr" className="inline-flex items-center gap-1 font-medium text-primary underline-offset-2 hover:underline"><Phone className="h-3.5 w-3.5" />{o.CustomerPhone}</a></dd>
              <dt className="font-semibold">الدفع</dt><dd>{PAYMENT_AR[o.PaymentMethod] ?? o.PaymentMethod}{o.PaymentStatus === 'PAID' ? ' · اتدفع' : ' · لسه'}</dd>
              {o.BookingCode && (<><dt className="font-semibold">الحجز</dt><dd><span dir="ltr">{o.BookingCode}</span> · {o.BookingDate}</dd></>)}
              {o.AddressLine && (<><dt className="font-semibold">العنوان</dt><dd>{[o.AddressCity, o.AddressArea, o.AddressLine].filter(Boolean).join('، ')}</dd></>)}
              {o.CustomerNote && (<><dt className="font-semibold">ملاحظة</dt><dd>{o.CustomerNote}</dd></>)}
              {o.ReservedUntil && (<><dt className="font-semibold">الحجز للمخزون</dt><dd>لحد {fmtTime(o.ReservedUntil)}، بعدها يتلغى لو متأكدش</dd></>)}
            </dl>
            <div className="rounded-xl border border-border">
              {d.lines.map((l) => (
                <div key={l.CommerceOrderLineID} className="flex items-center gap-3 border-b border-border p-3 last:border-b-0">
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">{l.NameAr}{l.SizeLabelAr ? ` · ${l.SizeLabelAr}` : ''}</p>
                    <p className="text-xs text-foreground/75">{fmtQty(l.Qty)} × {fmtEgp(l.UnitPrice)}{l.StockState ? ` · ${STOCK_STATE_AR[l.StockState] ?? l.StockState}` : ''}</p>
                  </div>
                  <span className="whitespace-nowrap font-semibold tabular-nums">{fmtEgp(l.LineTotal)}</span>
                </div>
              ))}
              <div className="flex justify-between bg-muted/60 p-3 font-bold"><span>الإجمالي</span><span className="tabular-nums">{fmtEgp(o.GrandTotal)}</span></div>
            </div>
            {o.SaleInvID != null ? (
              <p className="rounded-lg border border-success/40 bg-success/10 p-3 text-sm">
                اتقفل بفاتورة رقم <span className="tabular-nums">{o.SaleInvID}</span> في شاشة البيع. لو العميل رجّعه، المرتجع بيتعمل من الفاتورة دي.
              </p>
            ) : o.PaymentMethod === 'PAY_AT_BRANCH' && (
              <p className="rounded-lg border border-warning/50 bg-warning/15 p-3 text-sm">
                لما العميل ييجي، افتح شاشة البيع في فرعه، هتلاقي «طلبات المتجر مستنية هنا». اضغط «حمّله في الفاتورة» واحفظ الفاتورة، والطلب يتقفل والفلوس تدخل الوردية.
              </p>
            )}
            {actions.length > 0 && (
              <div className="space-y-2">
                <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="ملاحظة للحالة (اختياري)" rows={2} className="text-foreground placeholder:text-foreground/60" />
                <div className="flex flex-wrap gap-2">
                  {actions.map((to) => (
                    <Button key={to} disabled={busy} onClick={() => move(to)}
                      variant={to === 'CANCELLED' || to === 'RETURNED' || to === 'DELIVERY_FAILED' ? 'outline' : 'default'}
                      className={to === 'CANCELLED' || to === 'RETURNED' ? 'border-destructive/50 text-foreground' : ''}>
                      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}{ACTION_AR[to] ?? to}
                    </Button>
                  ))}
                </div>
              </div>
            )}
            <div>
              <h3 className="mb-2 font-bold">اللي حصل</h3>
              <ol className="space-y-1.5 text-sm">
                {d.events.map((e, i) => (
                  <li key={i} className="flex gap-2"><span className="whitespace-nowrap text-foreground/70">{fmtTime(e.CreatedAt)}</span>
                    <span>{ORDER_STATUS_AR[e.ToStatus] ?? e.ToStatus} · {ACTOR_AR[e.ActorType] ?? e.ActorType}{e.Note ? ` · ${e.Note}` : ''}</span></li>
                ))}
              </ol>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
