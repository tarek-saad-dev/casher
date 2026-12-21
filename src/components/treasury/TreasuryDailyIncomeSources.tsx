import type { ReactNode } from 'react';
import type { DailyTreasuryData } from '@/lib/types/treasury';

const money = new Intl.NumberFormat('ar-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default function TreasuryDailyIncomeSources({ sources, total, children }: {
  sources: DailyTreasuryData['incomeSources'];
  total: number;
  children?: ReactNode;
}) {
  if (sources === undefined) return null;

  return (
    <details dir="rtl" className="rounded-xl border border-border bg-card p-4 text-foreground">
      <summary className="cursor-pointer text-sm font-semibold">تفصيل إجمالي الوارد</summary>
      {sources === null ? (
        <p role="status" className="mt-3 text-sm text-muted-foreground">
          تعذر مطابقة تفاصيل الوارد مع الإجمالي. حدّث البيانات وحاول مرة أخرى.
        </p>
      ) : (
        <>
          {sources.length === 0 && <p className="mt-3 text-sm text-muted-foreground">لا توجد حركات واردة في الفترة المحددة.</p>}
          <dl className="mt-3 divide-y divide-border text-sm">
            {sources.map(({ key, label, amount }) => (
              <div key={key} className="flex flex-wrap justify-between gap-2 py-2">
                <dt>{label}</dt><dd className="tabular-nums" dir="ltr">{money.format(amount)}</dd>
              </div>
            ))}
            <div className="flex flex-wrap justify-between gap-2 py-2 font-semibold">
              <dt>إجمالي الوارد (ج.م)</dt><dd className="tabular-nums" dir="ltr">{money.format(total)}</dd>
            </div>
          </dl>
          {children}
        </>
      )}
      <p className="mt-2 text-xs text-muted-foreground">
        ده تفصيل للمبالغ الداخلة للخزنة، مش صافي الخزنة ولا ربح الشركة. ترحيل المرتبات الدفتري بلا حركة خزنة مش داخل في الإجمالي.
      </p>
    </details>
  );
}
