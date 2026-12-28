'use client';

import { useEffect, useState } from 'react';
import { ShoppingBag } from 'lucide-react';

export type PosStoreOrder = {
  orderId: number; orderNumber: string; status: string; customerName: string; customerPhone: string; clientId: number | null;
  fulfillmentType: string; grandTotal: number; bookingCode: string | null; bookingDate: string | null;
  lines: Array<{ proId: number; name: string; sizeLabel: string | null; qty: number; unitPrice: number; lineTotal: number }>;
};
type State = { ok: boolean; orders: PosStoreOrder[] };

const egp = (n: number) => `${new Intl.NumberFormat('ar-EG-u-nu-latn').format(Math.round(n))} ج`;
const STATUS_AR: Record<string, string> = { PLACED: 'جديد', CONFIRMED: 'اتأكد', PREPARING: 'بيتجهز', READY_FOR_PICKUP: 'جاهز' };

/**
 * CUT STORE orders waiting at this branch to be paid and picked up. One tap puts the order's
 * products on the invoice at the order's prices; saving the invoice closes the order. Shows
 * nothing when no order waits here.
 */
export default function StoreOrdersPanel(props: {
  loadedOrderId: number | null;
  onLoad: (order: PosStoreOrder) => void;
  onClear: () => void;
  refreshKey?: number;
}) {
  const { loadedOrderId, onLoad, onClear, refreshKey } = props;
  const [state, setState] = useState<State | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/pos/commerce-orders', { cache: 'no-store', signal: controller.signal })
      .then((r) => r.json())
      .then((d: State) => { if (d && d.ok) setState(d); })
      .catch(() => undefined);
    return () => controller.abort();
  }, [refreshKey]);

  const orders = state?.orders ?? [];
  const loaded = orders.find((o) => o.orderId === loadedOrderId);
  if (!orders.length && loadedOrderId == null) return null;

  if (loadedOrderId != null) {
    return (
      <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-success/40 bg-success/10 p-3 text-sm text-foreground" data-testid="store-order-loaded">
        <span className="flex items-center gap-1 font-bold"><ShoppingBag className="h-4 w-4" aria-hidden />
          طلب المتجر <span dir="ltr">{loaded?.orderNumber ?? ''}</span> في الفاتورة، بيتقفل لما تحفظ</span>
        <button type="button" className="text-xs font-medium underline" onClick={onClear}>شيله</button>
      </div>
    );
  }
  return (
    <div className="mt-2 rounded-lg border border-primary/30 bg-primary/10 p-3 text-foreground" data-testid="store-orders-panel">
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex min-h-11 w-full items-center justify-between gap-2 text-sm font-bold">
        <span className="flex items-center gap-1"><ShoppingBag className="h-4 w-4" aria-hidden />طلبات المتجر مستنية هنا</span>
        <span className="rounded-md bg-primary/20 px-2 py-0.5 text-xs tabular-nums">{orders.length}</span>
      </button>
      {open && (
        <div className="mt-2 space-y-2">
          {orders.map((o) => (
            <div key={o.orderId} className="space-y-1 rounded-md border border-border bg-background p-2 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold"><span dir="ltr">{o.orderNumber}</span> · {o.customerName}</span>
                <span className="whitespace-nowrap text-xs font-semibold">{STATUS_AR[o.status] ?? o.status}</span>
              </div>
              <p className="text-xs">{o.lines.map((l) => `${l.qty}× ${l.name}${l.sizeLabel ? ` ${l.sizeLabel}` : ''}`).join('، ')}</p>
              {o.bookingCode && <p className="text-xs">مع حجز <span dir="ltr">{o.bookingCode}</span> يوم {o.bookingDate}</p>}
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold tabular-nums">{egp(o.grandTotal)}</span>
                <button type="button" onClick={() => onLoad(o)}
                  className="min-h-11 rounded-md border border-primary/40 bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90">
                  حمّله في الفاتورة
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
