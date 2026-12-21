'use client';

import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { TreasuryIncomeBreakdown } from '@/lib/treasury/incomeBreakdown';

const fmt = (n: number) =>
  new Intl.NumberFormat('ar-EG-u-nu-latn', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);

/** Restored «تفصيل إجمالي الوارد» — collapsible card, label right / amount left. */
export default function TreasuryInflowDetails({
  breakdown,
  totalInflow,
}: {
  breakdown: TreasuryIncomeBreakdown;
  totalInflow: number;
}) {
  const [open, setOpen] = useState(true);
  const breakdownTotal = breakdown.reduce((sum, source) => sum + source.amount, 0);
  const mismatch = Math.round(breakdownTotal * 100) !== Math.round(totalInflow * 100);

  return (
    <section className="rounded-xl sm:rounded-2xl border border-border bg-card shadow-xs" aria-label="تفصيل إجمالي الوارد">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex min-h-11 w-full items-center justify-between gap-3 px-3 py-3 sm:px-5 text-start"
      >
        <span className="text-base sm:text-lg font-bold text-foreground">تفصيل إجمالي الوارد</span>
        <ChevronDown
          className={`h-5 w-5 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-180' : ''}`}
          aria-hidden
        />
      </button>

      {open && (
        <div className="px-3 pb-4 sm:px-5 sm:pb-5">
          {breakdown.length === 0 ? (
            <p className="py-3 text-sm text-muted-foreground">لا يوجد وارد في الفترة المحددة</p>
          ) : (
            <ul className="divide-y divide-border/60">
              {breakdown.map((source) => (
                <li key={source.key} className="flex items-center justify-between gap-4 py-2.5">
                  <span className="min-w-0 text-sm text-foreground">{source.label}</span>
                  <span className="shrink-0 text-sm font-medium text-foreground tabular-nums" dir="ltr">
                    {fmt(source.amount)}
                  </span>
                </li>
              ))}
            </ul>
          )}

          <div className="mt-1 flex items-center justify-between gap-4 border-t border-border pt-3">
            <span className="text-sm sm:text-base font-bold text-foreground">إجمالي الوارد (ج.م)</span>
            <span className="shrink-0 text-base sm:text-lg font-bold text-success tabular-nums" dir="ltr">
              {fmt(totalInflow)}
            </span>
          </div>

          {mismatch && breakdown.length > 0 && (
            <p role="alert" className="mt-2 text-sm text-destructive">
              يوجد فرق بين مجموع التفاصيل وإجمالي الخزنة، راجع البيانات.
            </p>
          )}

          <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
            ده تفصيل للمبالغ الداخلة للخزنة، مش صافي الخزنة ولا ربح الشركة. ترحيل المرتبات الدفتري بلا حركة خزنة مش داخل في الإجمالي.
          </p>
        </div>
      )}
    </section>
  );
}
