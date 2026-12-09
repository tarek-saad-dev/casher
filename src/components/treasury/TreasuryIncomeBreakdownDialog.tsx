'use client';

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { TreasuryIncomeBreakdown } from '@/lib/treasury/incomeBreakdown';

const fmt = (value: number) => new Intl.NumberFormat('ar-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value) + ' ج.م';

export default function TreasuryIncomeBreakdownDialog({ open, onOpenChange, sources, total }: { open: boolean; onOpenChange: (open: boolean) => void; sources: TreasuryIncomeBreakdown; total: number }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent dir="rtl" className="sm:max-w-2xl">
        <DialogHeader className="pe-8">
          <DialogTitle>تفاصيل إجمالي الإيرادات</DialogTitle>
          <DialogDescription>كل مصدر باسمه ومبلغه، حسب الفلاتر المطبقة على ملخص الخزنة.</DialogDescription>
        </DialogHeader>
        <div className="rounded-xl bg-success-soft p-4">
          <p className="text-xs text-muted-foreground">إجمالي الوارد</p>
          <p className="text-xl font-bold text-success tabular-nums">{fmt(total)}</p>
        </div>
        <div className="divide-y divide-border">
          {sources.length === 0 && (
            <p className="py-4 text-center text-sm text-muted-foreground">لا توجد حركات واردة في الفترة المحددة.</p>
          )}
          {sources.map(source => (
            <details key={source.key} open className="py-3">
              <summary className="cursor-pointer rounded-sm text-sm focus-visible:outline focus-visible:outline-2">
                <span className="inline-flex w-[calc(100%-1.25rem)] flex-wrap items-baseline justify-between gap-2 align-top">
                  <span className="font-semibold">{source.label}</span>
                  <span className="font-bold tabular-nums">{fmt(source.amount)}</span>
                </span>
              </summary>
              <dl className="ms-3 mt-2 space-y-1 border-s border-border ps-3">
                {source.items.map(item => (
                  <div key={item.key} className="flex flex-wrap items-baseline justify-between gap-2 py-1 text-xs">
                    <dt className="text-muted-foreground">{item.label}</dt>
                    <dd className="tabular-nums">{fmt(item.amount)}</dd>
                  </div>
                ))}
              </dl>
            </details>
          ))}
        </div>
        <div className="flex flex-wrap justify-between gap-2 border-t border-border pt-3 font-semibold">
          <span>مجموع التفاصيل</span>
          <span className="tabular-nums">{fmt(sources.reduce((sum, source) => sum + source.amount, 0))}</span>
        </div>
        {Math.round(sources.reduce((sum, source) => sum + source.amount, 0) * 100) !== Math.round(total * 100) && (
          <p role="alert" className="text-sm text-destructive">يوجد فرق بين مجموع التفاصيل وإجمالي الخزنة، راجع البيانات.</p>
        )}
        <p className="text-xs text-muted-foreground leading-relaxed">توزع خصومات الفاتورة والتحصيل الجزئي على بنودها بنسبة قيمتها بعد خصم البند. الحركات الدفترية بلا قيد خزنة ليست جزءاً من إجمالي الوارد.</p>
      </DialogContent>
    </Dialog>
  );
}
