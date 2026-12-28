'use client';

import { useState } from 'react';
import { ChevronDown, Receipt } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import type { SaleTotals } from '@/lib/types';

interface InvoiceSummaryProps {
  totals: SaleTotals;
  discountLocked?: boolean;
  discountLockKind?: 'december'|'referral'|'cutClub'|'school';
  discountPercent: number;
  discountValue: number;
  onDiscountPercentChange: (v: number) => void;
  onDiscountValueChange: (v: number) => void;
}

export default function InvoiceSummary({
  totals,
  discountPercent,
  discountLocked = false,
  discountLockKind='december',
  discountValue,
  onDiscountPercentChange,
  onDiscountValueChange,
}: InvoiceSummaryProps) {
  const lineDiscount = totals.lineDiscountValue ?? 0;
  const headerDiscount = totals.headerDiscountValue ?? discountValue;
  /* Declutter (Worker E): discount inputs are progressive disclosure —
     collapsed behind «إضافة خصم» until used; auto-open when a discount
     exists or is locked by the December offer. Values/submission unchanged. */
  const [discountOpen, setDiscountOpen] = useState(false);
  const showDiscountInputs =
    discountOpen || discountLocked || discountPercent > 0 || discountValue > 0;
  const hasAnyDiscount = lineDiscount > 0 || headerDiscount > 0;

  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <div className="flex items-center gap-2 mb-3">
        <Receipt className="w-4 h-4 text-muted-foreground" />
        <h3 className="text-sm font-semibold text-muted-foreground">ملخص الفاتورة</h3>
      </div>

      <div className="space-y-2 text-sm">
        {hasAnyDiscount && (
          <div className="flex justify-between">
            <span className="text-muted-foreground">المجموع</span>
            <span className="num font-medium">{totals.subTotal.toFixed(2)} ج.م</span>
          </div>
        )}

        {lineDiscount > 0 && (
          <div className="flex justify-between text-destructive">
            <span>إجمالي خصومات الخدمات</span>
            <span>- {lineDiscount.toFixed(2)} ج.م</span>
          </div>
        )}

        {/* Header / invoice discount controls */}
        {discountLocked&&<p className="text-xs font-medium">{discountLockKind==='school'?'شيل خصم المدرسة الأول لتعديل خصم الفاتورة.':discountLockKind==='cutClub'?'ألغِ قسيمة CUT CLUB لتعديل خصم الفاتورة.':discountLockKind==='referral'?'ألغِ خصم الإحالة لتعديل خصم الفاتورة.':'خصم ديسمبر معتمد من السيرفر — ألغِه من العرض لتعديله.'}</p>}
        {!showDiscountInputs && (
          <button
            type="button"
            onClick={() => setDiscountOpen(true)}
            aria-expanded={false}
            className="flex min-h-11 w-full items-center justify-between rounded-lg px-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground md:min-h-0 md:py-1"
          >
            <span>إضافة خصم على الفاتورة</span>
            <ChevronDown className="h-3.5 w-3.5" aria-hidden />
          </button>
        )}
        {showDiscountInputs && (
        <div className="flex items-center gap-2">
          <span className="text-muted-foreground text-xs shrink-0">خصم فاتورة %</span>
          <Input
            type="number" inputMode="decimal"
            disabled={discountLocked}
            min={0}
            max={100}
            step="1"
            value={discountPercent || ''}
            onChange={(e) => {
              const v = parseFloat(e.target.value) || 0;
              onDiscountPercentChange(Math.max(0, Math.min(100, v)));
            }}
            className="h-7 text-xs w-16 text-center"
            dir="ltr"
          />
          <span className="text-muted-foreground text-xs shrink-0">أو قيمة</span>
          <Input
            type="number" inputMode="decimal"
            disabled={discountLocked}
            min={0}
            step="1"
            value={discountValue || ''}
            onChange={(e) => {
              const v = parseFloat(e.target.value) || 0;
              onDiscountValueChange(Math.max(0, v));
            }}
            className="h-7 text-xs w-20 text-center"
            dir="ltr"
          />
        </div>
        )}

        {headerDiscount > 0 && (
          <div className="flex justify-between text-destructive">
            <span>خصم الفاتورة</span>
            <span>- {headerDiscount.toFixed(2)} ج.م</span>
          </div>
        )}

        <Separator />

        <div className="flex items-baseline justify-between rounded-lg bg-brand-soft px-3 py-2.5 text-base font-bold text-brand-deep">
          <span>الإجمالي</span>
          <span className="num text-xl text-foreground">{totals.grandTotal.toFixed(2)} <span className="text-sm font-semibold text-muted-foreground">ج.م</span></span>
        </div>

        {discountLocked&&discountLockKind==='december'&&<p className="text-xs text-muted-foreground">عمولة خدمات عرض ديسمبر: صفر</p>}
        {(!discountLocked||discountLockKind==='cutClub') && totals.totalBonus > 0 && (
          <div className="flex justify-between text-xs text-muted-foreground">
            <span>إجمالي البونص</span>
            <span>{totals.totalBonus.toFixed(2)}</span>
          </div>
        )}
      </div>
    </div>
  );
}
