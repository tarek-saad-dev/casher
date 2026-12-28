import { canTransition, ORDER_STATUSES, type FulfillmentType, type OrderStatus, type StockHoldBucket } from '@/lib/commerce/model';

export const fmtEgp = (n: number) => `${new Intl.NumberFormat('ar-EG-u-nu-latn').format(Math.round(Number(n) || 0))} ج`;
export const fmtQty = (n: number) => new Intl.NumberFormat('ar-EG-u-nu-latn').format(Number(n) || 0);
export const fmtTime = (s: string | null | undefined) => {
  if (!s) return '';
  const d = new Date(s.endsWith('Z') || s.includes('+') ? s : `${s}Z`);
  return new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: 'Africa/Cairo', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(d);
};

export const CATEGORY_AR: Record<string, string> = {
  styling: 'تصفيف', 'hair-care': 'عناية بالشعر', beard: 'الدقن', shaving: 'الحلاقة', body: 'الجسم', tools: 'أدوات', kits: 'مجموعات', gifts: 'هدايا',
};
export const FINISH_AR: Record<string, string> = { matte: 'مطفي', natural: 'طبيعي', shine: 'لامع' };
export const LISTING_STATUS_AR: Record<string, string> = { DRAFT: 'مسودة', PUBLISHED: 'معروض', HIDDEN: 'مخفي', ARCHIVED: 'متشال' };

export const ORDER_STATUS_AR: Record<OrderStatus, string> = {
  PENDING_PAYMENT: 'مستني الدفع', PLACED: 'طلب جديد', CONFIRMED: 'اتأكد', PREPARING: 'بيتجهز', READY_FOR_PICKUP: 'جاهز للاستلام',
  SHIPPED: 'اتشحن', OUT_FOR_DELIVERY: 'مع المندوب', DELIVERED: 'اتسلّم', PICKED_UP: 'العميل استلمه', DELIVERY_FAILED: 'التوصيل منجحش',
  CANCELLED: 'اتلغى', RETURNED: 'مرتجع',
};
export const ORDER_STATUS_TONE: Record<OrderStatus, string> = {
  PENDING_PAYMENT: 'bg-warning/15 text-foreground border-warning/40', PLACED: 'bg-warning/15 text-foreground border-warning/50',
  CONFIRMED: 'bg-primary/10 text-foreground border-primary/40', PREPARING: 'bg-primary/10 text-foreground border-primary/40',
  READY_FOR_PICKUP: 'bg-success/15 text-foreground border-success/40', SHIPPED: 'bg-primary/10 text-foreground border-primary/40',
  OUT_FOR_DELIVERY: 'bg-primary/10 text-foreground border-primary/40', DELIVERED: 'bg-success/15 text-foreground border-success/40',
  PICKED_UP: 'bg-success/15 text-foreground border-success/40', DELIVERY_FAILED: 'bg-destructive/10 text-foreground border-destructive/40',
  CANCELLED: 'bg-muted text-foreground border-border', RETURNED: 'bg-destructive/10 text-foreground border-destructive/40',
};
/** Button label for moving an order to a status. */
export const ACTION_AR: Partial<Record<OrderStatus, string>> = {
  CONFIRMED: 'أكّد الطلب', PREPARING: 'ابدأ التجهيز', READY_FOR_PICKUP: 'جاهز للاستلام', SHIPPED: 'اتشحن',
  OUT_FOR_DELIVERY: 'مع المندوب', DELIVERED: 'اتسلّم', PICKED_UP: 'العميل استلم', DELIVERY_FAILED: 'التوصيل منجحش',
  CANCELLED: 'إلغاء الطلب', RETURNED: 'سجّل مرتجع',
};
export const FULFILLMENT_AR: Record<FulfillmentType, string> = {
  DELIVERY: 'توصيل', PICKUP_BRANCH: 'استلام من الفرع', PICKUP_WITH_BOOKING: 'استلام مع الحجز',
};
export const PAYMENT_AR: Record<string, string> = {
  PAY_AT_BRANCH: 'الدفع في الفرع', CASH_ON_DELIVERY: 'كاش عند الاستلام', CARD: 'كارت', WALLET: 'محفظة',
};
export const BUCKET_AR: Record<StockHoldBucket, string> = {
  TESTER: 'تستر', INTERNAL_USE: 'استخدام الصالون', DAMAGED: 'تالف', EXPIRED: 'منتهي', QUARANTINE: 'مرتجع تحت الفحص',
};
export const STOCK_STATE_AR: Record<string, string> = { ACTIVE: 'محجوز', CONSUMED: 'خرج من الرف', RELEASED: 'رجع للبيع', EXPIRED: 'رجع للبيع' };

/** Next steps staff can take; a pay-at-branch pickup is finished from the POS invoice, not here. */
export function nextActions(o: { Status: OrderStatus; FulfillmentType: FulfillmentType; PaymentMethod: string; SaleInvID?: number | null }): OrderStatus[] {
  if (o.SaleInvID != null) return []; // closed by a POS invoice; a refund happens on that invoice
  return ORDER_STATUSES.filter((to) => canTransition(o.Status, to, o.FulfillmentType))
    .filter((to) => !(to === 'PICKED_UP' && o.PaymentMethod === 'PAY_AT_BRANCH'));
}

