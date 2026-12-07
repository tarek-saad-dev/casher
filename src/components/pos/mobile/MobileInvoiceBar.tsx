'use client';

import { ShoppingCart } from 'lucide-react';
import { cn } from '@/lib/utils';

interface MobileInvoiceBarProps {
  itemCount: number;
  grandTotal: number;
  onOpen: () => void;
  className?: string;
}

export default function MobileInvoiceBar({
  itemCount,
  grandTotal,
  onOpen,
  className,
}: MobileInvoiceBarProps) {
  const totalLabel = grandTotal.toFixed(2);
  const serviceLabel = itemCount === 1 ? 'خدمة' : 'خدمات';
  const ctaLabel = itemCount > 0 ? 'عرض الفاتورة' : 'الفاتورة';

  return (
    <div
      className={cn(
        'relative z-30 shrink-0 border-t border-border bg-surface md:hidden',
        'pb-[env(safe-area-inset-bottom,0px)]',
        className,
      )}
      dir="rtl"
    >
      <button
        type="button"
        data-drvo-tour="pos-invoice"
        onClick={onOpen}
        aria-label={`${itemCount} ${serviceLabel} — ${totalLabel} ج.م — ${ctaLabel}`}
        className="flex min-h-[56px] w-full items-center gap-3 px-4 py-2.5 text-right transition-colors hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
      >
        <div className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary">
          <ShoppingCart className="h-5 w-5" />
          {itemCount > 0 && (
            <span className="absolute -left-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
              {itemCount}
            </span>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <p className="break-words text-sm font-semibold tabular-nums text-foreground">
            {itemCount} {serviceLabel} — {totalLabel} ج.م
          </p>
          <p className="text-xs text-muted-foreground">{itemCount > 0 ? 'راجع الخدمات وطرق الدفع' : 'لم تتم إضافة خدمات بعد'}</p>
        </div>

        <span className="shrink-0 rounded-xl bg-primary px-3 py-2 text-xs font-bold text-primary-foreground">
          {ctaLabel}
        </span>
      </button>
    </div>
  );
}
