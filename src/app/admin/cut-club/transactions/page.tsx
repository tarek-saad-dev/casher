import { Receipt, AlertCircle, ArrowRight } from 'lucide-react';

export default function TransactionsPage() {
  return (
    <main dir="rtl" className="mx-auto w-full max-w-4xl space-y-5 px-1 py-4 sm:px-4">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-primary-soft text-primary">
            <Receipt aria-hidden="true" className="size-6" />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-semibold text-muted-foreground">CUT CLUB / الإدارة</p>
            <h1 className="text-2xl font-bold text-foreground">سجل المعاملات</h1>
            <p className="mt-1 text-sm text-muted-foreground">متابعة حركات نقاط الولاء</p>
          </div>
        </div>
        <a href="/admin/cut-club" className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-border bg-card px-4 text-sm font-semibold text-foreground hover:bg-surface-muted focus-visible:ring-2 focus-visible:ring-ring">
          <ArrowRight aria-hidden="true" className="size-4" />
          العودة إلى CUT CLUB
        </a>
      </header>
      <section aria-labelledby="report-state" className="space-y-4 rounded-2xl border border-border bg-card p-5 sm:p-6">
        <div className="flex items-start gap-3">
          <AlertCircle aria-hidden="true" className="mt-0.5 size-6 shrink-0 text-warning" />
          <div className="min-w-0">
            <h2 id="report-state" className="text-lg font-bold text-foreground">سجل المعاملات الفعلي غير متاح حاليًا</h2>
            <p className="mt-2 text-sm leading-7 text-muted-foreground">لم يتم إتاحة مصدر معتمد للحركات في هذه الشاشة. عدم ظهور المعاملات هنا لا يعني عدم وجود حركات أو أن أرصدة العملاء صفر.</p>
          </div>
        </div>
        <div className="border-t border-border pt-4">
          <h3 className="text-sm font-semibold text-foreground">البيانات المنتظرة</h3>
          <ul className="mt-2 space-y-2 text-sm text-muted-foreground">
            <li className="flex items-center justify-between gap-3 rounded-lg bg-surface-muted px-3 py-2.5"><span>كسب واستبدال النقاط</span><span className="shrink-0 text-xs">غير متاح</span></li>
            <li className="flex items-center justify-between gap-3 rounded-lg bg-surface-muted px-3 py-2.5"><span>التعديلات والتسويات</span><span className="shrink-0 text-xs">غير متاح</span></li>
            <li className="flex items-center justify-between gap-3 rounded-lg bg-surface-muted px-3 py-2.5"><span>الرصيد قبل وبعد الحركة</span><span className="shrink-0 text-xs">غير متاح</span></li>
          </ul>
          <p className="mt-3 text-xs leading-6 text-muted-foreground">سيُتاح البحث والتصفية بعد ربط سجل المعاملات بمصدر موثّق ومعزول لكل شركة.</p>
        </div>
      </section>
    </main>
  );
}
