'use client';

import { Receipt } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import type { SaleTotals } from '@/lib/types';

interface InvoiceSummaryProps {
  totals: SaleTotals;
  discountLocked?: boolean;
  discountPercent: number;
  discountValue: number;
  onDiscountPercentChange: (v: number) => void;
  onDiscountValueChange: (v: number) => void;
}

export default function InvoiceSummary({
  totals,
  discountPercent,
  discountLocked = false,
  discountValue,
  onDiscountPercentChange,
  onDiscountValueChange,
}: InvoiceSummaryProps) {
  const lineDiscount = totals.lineDiscountValue ?? 0;
  const headerDiscount = totals.headerDiscountValue ?? discountValue;

  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <div className="flex items-center gap-2 mb-3">
        <Receipt className="w-4 h-4 text-muted-foreground" />
        <h3 className="text-sm font-semibold text-muted-foreground">ملخص الفاتورة</h3>
      </div>

      <div className="space-y-2 text-sm">
        <div className="flex justify-between">
          <span className="text-muted-foreground">المجموع</span>
          <span className="num font-medium">{totals.subTotal.toFixed(2)} ج.م</span>
        </div>

        {lineDiscount > 0 && (
          <div className="flex justify-between text-destructive">
            <span>إجمالي خصومات الخدمات</span>
            <span>- {lineDiscount.toFixed(2)} ج.م</span>
          </div>
        )}

        {/* Header / invoice discount controls */}
        {discountLocked && <p role="status" className="rounded-lg border border-border bg-surface-muted p-3 text-xs font-medium text-foreground">خصم ديسمبر معتمد من السيرفر — ألغِه من العرض لتعديله.</p>}
        <div className="grid grid-cols-2 gap-2">
          <label className="min-w-0 space-y-1">
          <span className="block text-muted-foreground text-xs">خصم الفاتورة (%)</span>
          <Input
            type="number"
            disabled={discountLocked}
            min={0}
            max={100}
            step="1"
            value={discountPercent || ''}
            onChange={(e) => {
              const v = parseFloat(e.target.value) || 0;
              onDiscountPercentChange(Math.max(0, Math.min(100, v)));
            }}
            className="min-h-11 w-full text-sm text-center tabular-nums"
            dir="ltr"
          />
          </label>
          <label className="min-w-0 space-y-1">
          <span className="block text-muted-foreground text-xs">أو قيمة الخصم (ج.م)</span>
          <Input
            type="number"
            disabled={discountLocked}
            min={0}
            step="1"
            value={discountValue || ''}
            onChange={(e) => {
              const v = parseFloat(e.target.value) || 0;
              onDiscountValueChange(Math.max(0, v));
            }}
            className="min-h-11 w-full text-sm text-center tabular-nums"
            dir="ltr"
          />
          </label>
        </div>

        {headerDiscount > 0 && (
          <div className="flex justify-between text-destructive">
            <span>خصم الفاتورة</span>
            <span>- {headerDiscount.toFixed(2)} ج.م</span>
          </div>
        )}

        <Separator />

        <div className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg border border-border bg-surface-muted px-3 py-3 text-base font-bold text-foreground">
          <span>إجمالي الفاتورة</span>
          <span className="num text-xl tabular-nums text-primary">{totals.grandTotal.toFixed(2)} <span className="text-sm font-semibold text-muted-foreground">ج.م</span></span>
        </div>

        {discountLocked&&<p className="text-xs text-muted-foreground">عمولة خدمات عرض ديسمبر: صفر</p>}
        {!discountLocked && totals.totalBonus > 0 && (
          <div className="flex justify-between text-xs text-muted-foreground">
            <span>إجمالي البونص</span>
            <span>{totals.totalBonus.toFixed(2)}</span>
          </div>
        )}
      </div>
    </div>
  );
}
